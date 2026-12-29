import { buildDeterministicAttemptIdPure } from '../src/lib/testAnswerKeys.ts';
import {
  buildAnonymousTestStandingsPage,
  computeStandingFromCounts,
  computeStandingFromDedupedScores,
  deduplicateOfficialAttemptScores,
  marksToStandingCents,
  parseStandingKeyForTest,
  roundStandingMarks,
  type OfficialTestStanding,
  type OfficialTestStandingsPage
} from '../src/lib/testStanding.ts';
import type { AttemptStandingQueryRow, ExamStoreAdapter } from './examEngineService.ts';
import type { VerifiedCallerToken } from './firebaseAdmin.ts';
import { RoleServiceHttpError } from './roleService.ts';

const VALID_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const STANDING_CACHE_TTL_MS = 60_000;
export const STANDING_CACHE_MAX_ENTRIES = 100;
export const STANDING_HIGHER_CACHE_MAX_ENTRIES = 500;
export const LEGACY_PROJECTION_CACHE_TTL_MS = 10 * 60_000;
export const LEGACY_PROJECTION_CACHE_MAX_ENTRIES = 50;
export const LEGACY_PROJECTION_CACHE_MAX_STUDENTS = 20_000;
export const LEGACY_SCAN_PAGE_SIZE = 500;
export const MAX_LEGACY_SCAN_PAGES = 400;
export const STANDING_MAX_CONSISTENCY_RETRIES = 2;

export const STANDING_RATE_LIMIT_WINDOW_MS = 60_000;
export const STANDING_RATE_LIMIT_MAX_REQUESTS = 20;
export const STANDING_RATE_LIMIT_MAX_USERS = 500;

interface CachedTestCounts {
  testTotal: number;
  keyedTotal: number;
  computedAtMs: number;
}

interface CachedStrictlyHigher {
  count: number;
  computedAtMs: number;
}

interface CachedLegacyProjection {
  /** Compact projection of unkeyed (legacy) non-demo official attempts ONLY. */
  legacyScoreByStudent: Map<string, number>;
  unkeyedDocCount: number;
  computedAtMs: number;
}

interface LegacyScanResult {
  unkeyedDocCount: number;
  legacyScoreByStudent: Map<string, number>;
  requiresFullScan: boolean;
  fullDedupedScoreByStudent?: Map<string, number>;
}

interface CachedFallbackCohort {
  scoreByStudent: Map<string, number>;
  computedAtMs: number;
}

export interface TestStandingServiceOptions {
  now?: () => number;
  cacheTtlMs?: number;
  legacyCacheTtlMs?: number;
  legacyPageSize?: number;
  rateLimitMaxRequests?: number;
  rateLimitWindowMs?: number;
}

export interface TestStandingService {
  executeGetTestStanding(params: {
    callerToken: VerifiedCallerToken;
    examStore: ExamStoreAdapter | null | undefined;
    testId: string;
    scopeKey: string;
  }): Promise<{
    success: true;
    standing: OfficialTestStanding;
  }>;
  executeGetTestStandingsPage(params: {
    callerToken: VerifiedCallerToken;
    examStore: ExamStoreAdapter | null | undefined;
    testId: string;
    scopeKey: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    success: true;
    standings: OfficialTestStandingsPage;
  }>;
  resetForTesting(): void;
}

function assertValidTestId(testId: unknown): string {
  if (typeof testId !== 'string' || !VALID_DOC_ID_REGEX.test(testId)) {
    throw new RoleServiceHttpError(400, 'Invalid assessment identifier.');
  }
  return testId;
}

function requireStandingStore(examStore: ExamStoreAdapter | null | undefined): ExamStoreAdapter {
  if (!examStore) {
    throw new RoleServiceHttpError(
      503,
      'Official standing service is temporarily unavailable. Please try again later.'
    );
  }
  return examStore;
}

function pruneTtlMap<V extends { computedAtMs: number }>(
  map: Map<string, V>,
  nowMs: number,
  ttlMs: number,
  maxEntries: number
): void {
  for (const [key, entry] of map.entries()) {
    if (nowMs - entry.computedAtMs >= ttlMs) {
      map.delete(key);
    }
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

function hasValidMatchingStandingKey(row: AttemptStandingQueryRow, testId: string): boolean {
  const keyCents = parseStandingKeyForTest(row.standingKey, testId);
  if (keyCents === null) return false;
  const markCents = marksToStandingCents(Number(row.obtainedMarks));
  return markCents !== null && keyCents === markCents;
}

function isConsistentNonNegativeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function createTestStandingService(options: TestStandingServiceOptions = {}): TestStandingService {
  const nowFn = options.now ?? (() => Date.now());
  const cacheTtlMs = options.cacheTtlMs ?? STANDING_CACHE_TTL_MS;
  const legacyCacheTtlMs = options.legacyCacheTtlMs ?? LEGACY_PROJECTION_CACHE_TTL_MS;
  const legacyPageSize = Math.max(1, Math.min(500, Math.floor(options.legacyPageSize ?? LEGACY_SCAN_PAGE_SIZE)));
  const rateLimitMaxRequests = options.rateLimitMaxRequests ?? STANDING_RATE_LIMIT_MAX_REQUESTS;
  const rateLimitWindowMs = options.rateLimitWindowMs ?? STANDING_RATE_LIMIT_WINDOW_MS;

  const testCountCache = new Map<string, CachedTestCounts>();
  const inFlightCounts = new Map<string, Promise<CachedTestCounts>>();

  const strictlyHigherCache = new Map<string, CachedStrictlyHigher>();
  const inFlightHigher = new Map<string, Promise<CachedStrictlyHigher>>();

  const legacyProjectionCache = new Map<string, CachedLegacyProjection>();
  const inFlightLegacyScans = new Map<string, Promise<LegacyScanResult>>();

  const fallbackCohortCache = new Map<string, CachedFallbackCohort>();
  const rateBuckets = new Map<string, number[]>();

  function getCachedLegacyStudentsTotal(): number {
    let total = 0;
    for (const entry of legacyProjectionCache.values()) {
      total += entry.legacyScoreByStudent.size;
    }
    return total;
  }

  function pruneLegacyCache(nowMs: number, incomingStudents: number): void {
    for (const [key, entry] of legacyProjectionCache.entries()) {
      if (nowMs - entry.computedAtMs >= legacyCacheTtlMs) {
        legacyProjectionCache.delete(key);
      }
    }
    while (legacyProjectionCache.size >= LEGACY_PROJECTION_CACHE_MAX_ENTRIES) {
      const oldestKey = legacyProjectionCache.keys().next().value;
      if (!oldestKey) break;
      legacyProjectionCache.delete(oldestKey);
    }
    while (
      legacyProjectionCache.size > 0 &&
      getCachedLegacyStudentsTotal() + incomingStudents > LEGACY_PROJECTION_CACHE_MAX_STUDENTS
    ) {
      const oldestKey = legacyProjectionCache.keys().next().value;
      if (!oldestKey) break;
      legacyProjectionCache.delete(oldestKey);
    }
  }

  function clearTestCountCaches(scope: string, testId: string): void {
    const countKey = `${scope}|${testId}`;
    testCountCache.delete(countKey);
    const higherPrefix = `${countKey}|`;
    for (const key of strictlyHigherCache.keys()) {
      if (key.startsWith(higherPrefix)) {
        strictlyHigherCache.delete(key);
      }
    }
  }

  function enforceRateLimit(uid: string, nowMs: number): void {
    const windowStart = nowMs - rateLimitWindowMs;
    const prev = rateBuckets.get(uid) ?? [];
    const active = prev.filter(ts => ts > windowStart);
    if (active.length >= rateLimitMaxRequests) {
      rateBuckets.set(uid, active);
      throw new RoleServiceHttpError(
        429,
        'Too many standing requests. Please wait a minute and retry.'
      );
    }
    active.push(nowMs);
    if (!rateBuckets.has(uid) && rateBuckets.size >= STANDING_RATE_LIMIT_MAX_USERS) {
      const oldestUid = rateBuckets.keys().next().value;
      if (oldestUid) rateBuckets.delete(oldestUid);
    }
    rateBuckets.set(uid, active);
  }

  async function fetchTestCounts(params: {
    store: ExamStoreAdapter;
    scope: string;
    testId: string;
    nowMs: number;
    bypassCache: boolean;
  }): Promise<CachedTestCounts> {
    const cacheKey = `${params.scope}|${params.testId}`;
    if (!params.bypassCache) {
      const cached = testCountCache.get(cacheKey);
      if (cached && params.nowMs - cached.computedAtMs < cacheTtlMs) {
        return cached;
      }
      if (cached) {
        testCountCache.delete(cacheKey);
      }
      const existingFlight = inFlightCounts.get(cacheKey);
      if (existingFlight) {
        return existingFlight;
      }
    }

    const promise = (async () => {
      const raw = await params.store.countAttemptsForTest!(params.testId);
      if (!isConsistentNonNegativeCount(raw.testTotal) || !isConsistentNonNegativeCount(raw.keyedTotal)) {
        throw new RoleServiceHttpError(
          503,
          'Live standing counts are temporarily unavailable. Please retry shortly.'
        );
      }
      const entry: CachedTestCounts = {
        testTotal: raw.testTotal,
        keyedTotal: raw.keyedTotal,
        computedAtMs: nowFn()
      };
      if (raw.testTotal >= raw.keyedTotal) {
        pruneTtlMap(testCountCache, entry.computedAtMs, cacheTtlMs, STANDING_CACHE_MAX_ENTRIES);
        testCountCache.set(cacheKey, entry);
      }
      return entry;
    })();

    if (!params.bypassCache) {
      inFlightCounts.set(cacheKey, promise);
    }
    try {
      return await promise;
    } finally {
      if (inFlightCounts.get(cacheKey) === promise) {
        inFlightCounts.delete(cacheKey);
      }
    }
  }

  async function fetchStrictlyHigherCount(params: {
    store: ExamStoreAdapter;
    scope: string;
    testId: string;
    callerMarks: number;
    callerCents: number;
    nowMs: number;
    bypassCache: boolean;
  }): Promise<CachedStrictlyHigher> {
    const cacheKey = `${params.scope}|${params.testId}|${params.callerCents}`;
    if (!params.bypassCache) {
      const cached = strictlyHigherCache.get(cacheKey);
      if (cached && params.nowMs - cached.computedAtMs < cacheTtlMs) {
        return cached;
      }
      if (cached) {
        strictlyHigherCache.delete(cacheKey);
      }
      const existingFlight = inFlightHigher.get(cacheKey);
      if (existingFlight) {
        return existingFlight;
      }
    }

    const promise = (async () => {
      const count = await params.store.countAttemptsStrictlyHigherByStandingKey!(
        params.testId,
        params.callerMarks
      );
      if (!isConsistentNonNegativeCount(count)) {
        throw new RoleServiceHttpError(
          503,
          'Live standing counts are temporarily unavailable. Please retry shortly.'
        );
      }
      const entry: CachedStrictlyHigher = {
        count,
        computedAtMs: nowFn()
      };
      pruneTtlMap(
        strictlyHigherCache,
        entry.computedAtMs,
        cacheTtlMs,
        STANDING_HIGHER_CACHE_MAX_ENTRIES
      );
      strictlyHigherCache.set(cacheKey, entry);
      return entry;
    })();

    if (!params.bypassCache) {
      inFlightHigher.set(cacheKey, promise);
    }
    try {
      return await promise;
    } finally {
      if (inFlightHigher.get(cacheKey) === promise) {
        inFlightHigher.delete(cacheKey);
      }
    }
  }

  async function scanAllProjectionsForLegacy(
    store: ExamStoreAdapter,
    testId: string
  ): Promise<LegacyScanResult> {
    if (typeof store.listAttemptStandingProjectionPage !== 'function') {
      throw new RoleServiceHttpError(
        503,
        'Official standing service is temporarily unavailable. Please try again later.'
      );
    }

    const seenDocIds = new Set<string>();
    const keyedStudentIds = new Set<string>();
    const legacyScoreByStudent = new Map<string, number>();
    const allValidByStudent = new Map<string, number>();

    let unkeyedDocCount = 0;
    let requiresFullScan = false;
    let cursor: unknown = undefined;
    let hasMore = true;
    let pagesRead = 0;

    while (hasMore) {
      if (pagesRead >= MAX_LEGACY_SCAN_PAGES) {
        throw new RoleServiceHttpError(
          503,
          'Official standing scan exceeded safe pagination guard. Please try again later.'
        );
      }
      pagesRead += 1;

      const page = await store.listAttemptStandingProjectionPage({
        testId,
        pageSize: legacyPageSize,
        cursor
      });

      const rows = Array.isArray(page.rows) ? page.rows : [];
      for (const row of rows) {
        if (row.docId) {
          if (seenDocIds.has(row.docId)) {
            continue;
          }
          seenDocIds.add(row.docId);
        }

        const studentId = typeof row.studentId === 'string' ? row.studentId.trim() : '';
        const rawScore = Number(row.obtainedMarks);
        const validScore = Number.isFinite(rawScore) && rawScore >= 0 ? roundStandingMarks(rawScore) : null;
        const isDemo = row.isDemo === true;
        const validPrefixKey = parseStandingKeyForTest(row.standingKey, testId) !== null;
        const matchingKey = validPrefixKey && hasValidMatchingStandingKey(row, testId);

        if (validPrefixKey && (isDemo || !matchingKey || !studentId || validScore === null)) {
          requiresFullScan = true;
        }

        if (validPrefixKey) {
          if (studentId) {
            if (keyedStudentIds.has(studentId) || legacyScoreByStudent.has(studentId)) {
              requiresFullScan = true;
            }
            keyedStudentIds.add(studentId);
          }
        } else {
          unkeyedDocCount += 1;
          if (!isDemo && studentId && validScore !== null) {
            if (keyedStudentIds.has(studentId)) {
              requiresFullScan = true;
            }
            const prevLegacy = legacyScoreByStudent.get(studentId);
            if (prevLegacy === undefined || validScore > prevLegacy) {
              legacyScoreByStudent.set(studentId, validScore);
            }
          }
        }

        if (!isDemo && studentId && validScore !== null) {
          const prevAll = allValidByStudent.get(studentId);
          if (prevAll === undefined || validScore > prevAll) {
            allValidByStudent.set(studentId, validScore);
          }
        }
      }

      hasMore = Boolean(page.hasMore);
      if (hasMore) {
        if (page.nextCursor === null || page.nextCursor === undefined || page.nextCursor === cursor) {
          throw new RoleServiceHttpError(
            503,
            'Official standing pagination cursor stalled. Please try again later.'
          );
        }
        cursor = page.nextCursor;
      }
    }

    return {
      unkeyedDocCount,
      legacyScoreByStudent,
      requiresFullScan,
      fullDedupedScoreByStudent: requiresFullScan ? allValidByStudent : undefined
    };
  }

  async function resolveLegacyProjection(params: {
    store: ExamStoreAdapter;
    scope: string;
    testId: string;
    legacyCount: number;
    nowMs: number;
    bypassCache: boolean;
  }): Promise<{
    cached?: CachedLegacyProjection;
    scanResult?: LegacyScanResult;
  }> {
    const cacheKey = `${params.scope}|${params.testId}|${params.legacyCount}`;
    if (!params.bypassCache) {
      const cached = legacyProjectionCache.get(cacheKey);
      if (cached && params.nowMs - cached.computedAtMs < legacyCacheTtlMs) {
        return { cached };
      }
      if (cached) {
        legacyProjectionCache.delete(cacheKey);
      }
    }

    let flight = inFlightLegacyScans.get(cacheKey);
    if (!flight) {
      flight = scanAllProjectionsForLegacy(params.store, params.testId);
      inFlightLegacyScans.set(cacheKey, flight);
    }

    let scanResult: LegacyScanResult;
    try {
      scanResult = await flight;
    } finally {
      if (inFlightLegacyScans.get(cacheKey) === flight) {
        inFlightLegacyScans.delete(cacheKey);
      }
    }

    // Only cache compact legacy projections when exact, consistent, and anomaly-free.
    if (
      !scanResult.requiresFullScan &&
      scanResult.unkeyedDocCount === params.legacyCount &&
      scanResult.legacyScoreByStudent.size <= LEGACY_PROJECTION_CACHE_MAX_STUDENTS
    ) {
      const computedAtMs = nowFn();
      pruneLegacyCache(computedAtMs, scanResult.legacyScoreByStudent.size);
      const cached: CachedLegacyProjection = {
        legacyScoreByStudent: scanResult.legacyScoreByStudent,
        unkeyedDocCount: scanResult.unkeyedDocCount,
        computedAtMs
      };
      legacyProjectionCache.set(cacheKey, cached);
      return { cached, scanResult };
    }

    return { scanResult };
  }

  async function executeCountBasedStanding(params: {
    store: ExamStoreAdapter;
    scope: string;
    testId: string;
    uid: string;
    obtainedMarks: number;
    maxMarks: number;
    callerCents: number;
    callerHasStandingKey: boolean;
    nowMs: number;
  }): Promise<OfficialTestStanding> {
    let bypassCountCache = false;
    let bypassLegacyCache = false;

    for (let attempt = 0; attempt <= STANDING_MAX_CONSISTENCY_RETRIES; attempt += 1) {
      const counts = await fetchTestCounts({
        store: params.store,
        scope: params.scope,
        testId: params.testId,
        nowMs: params.nowMs,
        bypassCache: bypassCountCache
      });

      const legacyCount = counts.testTotal - counts.keyedTotal;
      if (counts.testTotal < 1 || legacyCount < 0) {
        clearTestCountCaches(params.scope, params.testId);
        bypassCountCache = true;
        continue;
      }

      // Fast path: 100% of attempts for this paper carry server-generated standingKey.
      if (legacyCount === 0) {
        if (!params.callerHasStandingKey || counts.keyedTotal < 1) {
          clearTestCountCaches(params.scope, params.testId);
          bypassCountCache = true;
          continue;
        }
        const higher = await fetchStrictlyHigherCount({
          store: params.store,
          scope: params.scope,
          testId: params.testId,
          callerMarks: params.obtainedMarks,
          callerCents: params.callerCents,
          nowMs: params.nowMs,
          bypassCache: bypassCountCache
        });
        if (higher.count < 0 || higher.count >= counts.keyedTotal) {
          clearTestCountCaches(params.scope, params.testId);
          bypassCountCache = true;
          continue;
        }
        const computed = computeStandingFromCounts({
          totalParticipants: counts.keyedTotal,
          strictlyHigher: higher.count,
          callerObtainedMarks: params.obtainedMarks
        });
        return {
          testId: params.testId,
          available: true,
          rank: computed.rank,
          totalParticipants: computed.totalParticipants,
          percentile: computed.percentile,
          obtainedMarks: computed.obtainedMarks,
          maxMarks: params.maxMarks,
          provisional: true,
          computedAt: new Date(Math.min(counts.computedAtMs, higher.computedAtMs)).toISOString()
        };
      }

      // Mixed / Legacy path: cache ONLY compact legacy projection keyed by scope|testId|legacyCount.
      const legacyResolution = await resolveLegacyProjection({
        store: params.store,
        scope: params.scope,
        testId: params.testId,
        legacyCount,
        nowMs: params.nowMs,
        bypassCache: bypassLegacyCache
      });

      if (legacyResolution.scanResult) {
        // Verify snapshot consistency between counts and the freshly scanned projection pages.
        if (legacyResolution.scanResult.unkeyedDocCount !== legacyCount) {
          clearTestCountCaches(params.scope, params.testId);
          bypassCountCache = true;
          bypassLegacyCache = true;
          continue;
        }
        // Anomaly detected (e.g. demo attempt with standingKey or duplicate student across keyed/legacy):
        // return exact deduped result from this full scan without polluting legacyProjectionCache.
        if (
          legacyResolution.scanResult.requiresFullScan &&
          legacyResolution.scanResult.fullDedupedScoreByStudent
        ) {
          const computed = computeStandingFromDedupedScores({
            scoreByStudent: legacyResolution.scanResult.fullDedupedScoreByStudent,
            callerUid: params.uid,
            callerObtainedMarks: params.obtainedMarks
          });
          return {
            testId: params.testId,
            available: true,
            rank: computed.rank,
            totalParticipants: computed.totalParticipants,
            percentile: computed.percentile,
            obtainedMarks: computed.obtainedMarks,
            maxMarks: params.maxMarks,
            provisional: true,
            computedAt: new Date(nowFn()).toISOString()
          };
        }
      }

      const cachedLegacy = legacyResolution.cached;
      if (!cachedLegacy) {
        clearTestCountCaches(params.scope, params.testId);
        bypassCountCache = true;
        bypassLegacyCache = true;
        continue;
      }

      // Caller has an unkeyed official attempt but cache lacks caller -> stale cache, refresh once.
      if (!params.callerHasStandingKey && !cachedLegacy.legacyScoreByStudent.has(params.uid)) {
        legacyProjectionCache.delete(`${params.scope}|${params.testId}|${legacyCount}`);
        clearTestCountCaches(params.scope, params.testId);
        bypassCountCache = true;
        bypassLegacyCache = true;
        continue;
      }

      const effectiveCallerScore = !params.callerHasStandingKey
        ? Math.max(
            params.obtainedMarks,
            cachedLegacy.legacyScoreByStudent.get(params.uid) ?? params.obtainedMarks
          )
        : params.obtainedMarks;
      const effectiveCallerCents = marksToStandingCents(effectiveCallerScore) ?? params.callerCents;

      const keyedHigher =
        counts.keyedTotal > 0
          ? await fetchStrictlyHigherCount({
              store: params.store,
              scope: params.scope,
              testId: params.testId,
              callerMarks: effectiveCallerScore,
              callerCents: effectiveCallerCents,
              nowMs: params.nowMs,
              bypassCache: bypassCountCache
            })
          : { count: 0, computedAtMs: counts.computedAtMs };

      if (keyedHigher.count < 0 || keyedHigher.count > counts.keyedTotal) {
        clearTestCountCaches(params.scope, params.testId);
        bypassCountCache = true;
        continue;
      }

      let legacyStrictlyHigher = 0;
      for (const score of cachedLegacy.legacyScoreByStudent.values()) {
        if (score > effectiveCallerScore) {
          legacyStrictlyHigher += 1;
        }
      }

      const totalParticipants = counts.keyedTotal + cachedLegacy.legacyScoreByStudent.size;
      const strictlyHigher = keyedHigher.count + legacyStrictlyHigher;

      if (totalParticipants < 1 || strictlyHigher >= totalParticipants) {
        legacyProjectionCache.delete(`${params.scope}|${params.testId}|${legacyCount}`);
        clearTestCountCaches(params.scope, params.testId);
        bypassCountCache = true;
        bypassLegacyCache = true;
        continue;
      }

      const computed = computeStandingFromCounts({
        totalParticipants,
        strictlyHigher,
        callerObtainedMarks: effectiveCallerScore
      });

      return {
        testId: params.testId,
        available: true,
        rank: computed.rank,
        totalParticipants: computed.totalParticipants,
        percentile: computed.percentile,
        obtainedMarks: computed.obtainedMarks,
        maxMarks: params.maxMarks,
        provisional: true,
        computedAt: new Date(
          Math.min(counts.computedAtMs, keyedHigher.computedAtMs, cachedLegacy.computedAtMs)
        ).toISOString()
      };
    }

    throw new RoleServiceHttpError(
      503,
      'Live standing is momentarily updating due to concurrent submissions. Please retry shortly.'
    );
  }

  async function executeFallbackProjectionStanding(params: {
    store: ExamStoreAdapter;
    scope: string;
    testId: string;
    uid: string;
    obtainedMarks: number;
    maxMarks: number;
    nowMs: number;
  }): Promise<OfficialTestStanding> {
    const cacheKey = `${params.scope}|${params.testId}`;
    let cohort = fallbackCohortCache.get(cacheKey);
    if (cohort && params.nowMs - cohort.computedAtMs >= cacheTtlMs) {
      fallbackCohortCache.delete(cacheKey);
      cohort = undefined;
    }

    if (!cohort) {
      let scoreByStudent: Map<string, number>;
      if (typeof params.store.listAttemptStandingProjectionPage === 'function') {
        const collected: AttemptStandingQueryRow[] = [];
        const seenDocIds = new Set<string>();
        let cursor: unknown = undefined;
        let hasMore = true;
        let pages = 0;
        while (hasMore) {
          if (pages >= MAX_LEGACY_SCAN_PAGES) {
            throw new RoleServiceHttpError(
              503,
              'Official standing scan exceeded safe pagination guard. Please try again later.'
            );
          }
          pages += 1;
          const page = await params.store.listAttemptStandingProjectionPage({
            testId: params.testId,
            pageSize: legacyPageSize,
            cursor
          });
          for (const row of page.rows) {
            if (row.docId) {
              if (seenDocIds.has(row.docId)) continue;
              seenDocIds.add(row.docId);
            }
            collected.push(row);
          }
          hasMore = Boolean(page.hasMore);
          if (hasMore) {
            if (page.nextCursor === null || page.nextCursor === undefined || page.nextCursor === cursor) {
              throw new RoleServiceHttpError(
                503,
                'Official standing pagination cursor stalled. Please try again later.'
              );
            }
            cursor = page.nextCursor;
          }
        }
        scoreByStudent = deduplicateOfficialAttemptScores(collected);
      } else if (typeof params.store.listAttemptScoresForTest === 'function') {
        const rawRows = await params.store.listAttemptScoresForTest(
          params.testId,
          Number.MAX_SAFE_INTEGER
        );
        scoreByStudent = deduplicateOfficialAttemptScores(rawRows);
      } else {
        throw new RoleServiceHttpError(
          503,
          'Official standing service is temporarily unavailable. Please try again later.'
        );
      }

      pruneTtlMap(fallbackCohortCache, params.nowMs, cacheTtlMs, LEGACY_PROJECTION_CACHE_MAX_ENTRIES);
      cohort = {
        scoreByStudent,
        computedAtMs: params.nowMs
      };
      fallbackCohortCache.set(cacheKey, cohort);
    }

    const computed = computeStandingFromDedupedScores({
      scoreByStudent: cohort.scoreByStudent,
      callerUid: params.uid,
      callerObtainedMarks: params.obtainedMarks
    });

    return {
      testId: params.testId,
      available: true,
      rank: computed.rank,
      totalParticipants: computed.totalParticipants,
      percentile: computed.percentile,
      obtainedMarks: computed.obtainedMarks,
      maxMarks: params.maxMarks,
      provisional: true,
      computedAt: new Date(cohort.computedAtMs).toISOString()
    };
  }

  async function loadVerifiedAttemptForStanding(params: {
    store: ExamStoreAdapter;
    testId: string;
    uid: string;
  }) {
    const attemptId = buildDeterministicAttemptIdPure(params.testId, params.uid);
    return params.store.runTransaction(async tx => {
      const [userDoc, existingAttemptById, existingAttemptQuery] = await Promise.all([
        tx.getUser(params.uid),
        tx.getAttemptById(attemptId),
        tx.findExistingAttemptForStudent(params.testId, params.uid)
      ]);

      if (userDoc?.accountStatus === 'Suspended') {
        throw new RoleServiceHttpError(403, 'Account is suspended.');
      }

      const attempt = existingAttemptById || existingAttemptQuery;
      if (!attempt || attempt.studentId !== params.uid || attempt.isDemo === true) {
        throw new RoleServiceHttpError(
          403,
          'Per-test standings are available only for your submitted official assessments.'
        );
      }

      const obtainedMarks = Number(attempt.obtainedMarks);
      if (!Number.isFinite(obtainedMarks) || obtainedMarks < 0) {
        throw new RoleServiceHttpError(422, 'Attempt score record is incomplete or invalid.');
      }

      const roundedMarks = roundStandingMarks(obtainedMarks);
      const callerCents = marksToStandingCents(roundedMarks);
      if (callerCents === null) {
        throw new RoleServiceHttpError(422, 'Attempt score record is out of supported range.');
      }

      const keyCents = parseStandingKeyForTest(attempt.standingKey, params.testId);
      const callerHasStandingKey = keyCents !== null && keyCents === callerCents;

      return {
        obtainedMarks: roundedMarks,
        maxMarks: roundStandingMarks(Math.max(0, Number(attempt.maxMarks) || 0)),
        callerCents,
        callerHasStandingKey
      };
    });
  }

  async function loadDedupedScoresForTest(params: {
    store: ExamStoreAdapter;
    scope: string;
    testId: string;
    nowMs: number;
  }): Promise<CachedFallbackCohort> {
    const cacheKey = `${params.scope}|${params.testId}`;
    const existing = fallbackCohortCache.get(cacheKey);
    if (existing && params.nowMs - existing.computedAtMs < cacheTtlMs) {
      return existing;
    }

    const rawRows: AttemptStandingQueryRow[] = [];
    if (typeof params.store.listAttemptStandingProjectionPage === 'function') {
      let cursor: unknown = undefined;
      for (let page = 0; page < MAX_LEGACY_SCAN_PAGES; page++) {
        const res = await params.store.listAttemptStandingProjectionPage({
          testId: params.testId,
          pageSize: legacyPageSize,
          ...(cursor !== undefined ? { startAfterCursor: cursor } : {})
        });
        const pageRows = Array.isArray(res?.rows) ? res.rows : [];
        rawRows.push(...pageRows);
        if (!res?.hasMore || !res.nextCursor || pageRows.length === 0) break;
        cursor = res.nextCursor;
      }
    } else if (typeof params.store.listAttemptScoresForTest === 'function') {
      const rows = await params.store.listAttemptScoresForTest(params.testId);
      if (Array.isArray(rows)) rawRows.push(...rows);
    } else {
      throw new RoleServiceHttpError(
        503,
        'Official standing service is temporarily unavailable. Please try again later.'
      );
    }

    // Defense-in-depth: exclude demo rows and any row whose standingKey encodes a different testId.
    const sameTestRows = rawRows.filter(row => {
      if (!row || row.isDemo === true) return false;
      if (typeof row.standingKey === 'string' && row.standingKey.trim().length > 0) {
        return parseStandingKeyForTest(row.standingKey, params.testId) !== null;
      }
      return true;
    });

    const scoreByStudent = deduplicateOfficialAttemptScores(sameTestRows);
    pruneTtlMap(fallbackCohortCache, params.nowMs, cacheTtlMs, LEGACY_PROJECTION_CACHE_MAX_ENTRIES);
    const cohort: CachedFallbackCohort = {
      scoreByStudent,
      computedAtMs: params.nowMs
    };
    fallbackCohortCache.set(cacheKey, cohort);
    return cohort;
  }

  async function executeGetTestStanding(params: {
    callerToken: VerifiedCallerToken;
    examStore: ExamStoreAdapter | null | undefined;
    testId: string;
    scopeKey: string;
  }): Promise<{
    success: true;
    standing: OfficialTestStanding;
  }> {
    const store = requireStandingStore(params.examStore);
    const testId = assertValidTestId(params.testId);
    const uid = params.callerToken.uid;
    if (!uid) {
      throw new RoleServiceHttpError(401, 'Unauthorized: Missing verified user identifier.');
    }

    const nowMs = nowFn();
    enforceRateLimit(uid, nowMs);

    const verifiedAttempt = await loadVerifiedAttemptForStanding({ store, testId, uid });

    const scope = typeof params.scopeKey === 'string' && params.scopeKey.trim()
      ? params.scopeKey.trim()
      : 'default';

    const canUseCountPath =
      typeof store.countAttemptsForTest === 'function' &&
      typeof store.countAttemptsStrictlyHigherByStandingKey === 'function';

    const standing = canUseCountPath
      ? await executeCountBasedStanding({
          store,
          scope,
          testId,
          uid,
          obtainedMarks: verifiedAttempt.obtainedMarks,
          maxMarks: verifiedAttempt.maxMarks,
          callerCents: verifiedAttempt.callerCents,
          callerHasStandingKey: verifiedAttempt.callerHasStandingKey,
          nowMs
        })
      : await executeFallbackProjectionStanding({
          store,
          scope,
          testId,
          uid,
          obtainedMarks: verifiedAttempt.obtainedMarks,
          maxMarks: verifiedAttempt.maxMarks,
          nowMs
        });

    return {
      success: true,
      standing
    };
  }

  async function executeGetTestStandingsPage(params: {
    callerToken: VerifiedCallerToken;
    examStore: ExamStoreAdapter | null | undefined;
    testId: string;
    scopeKey: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    success: true;
    standings: OfficialTestStandingsPage;
  }> {
    const store = requireStandingStore(params.examStore);
    const testId = assertValidTestId(params.testId);
    const uid = params.callerToken.uid;
    if (!uid) {
      throw new RoleServiceHttpError(401, 'Unauthorized: Missing verified user identifier.');
    }

    const nowMs = nowFn();
    enforceRateLimit(uid, nowMs);

    // Enforce the exact same authenticated, non-suspended, submitted-official-attempt scope.
    const verifiedAttempt = await loadVerifiedAttemptForStanding({ store, testId, uid });

    const scope = typeof params.scopeKey === 'string' && params.scopeKey.trim()
      ? params.scopeKey.trim()
      : 'default';

    const cohort = await loadDedupedScoresForTest({ store, scope, testId, nowMs });

    const standings = buildAnonymousTestStandingsPage({
      testId,
      scoreByStudent: cohort.scoreByStudent,
      callerUid: uid,
      callerObtainedMarks: verifiedAttempt.obtainedMarks,
      maxMarks: verifiedAttempt.maxMarks,
      page: params.page,
      pageSize: params.pageSize,
      computedAtMs: cohort.computedAtMs
    });

    return {
      success: true,
      standings
    };
  }

  return {
    executeGetTestStanding,
    executeGetTestStandingsPage,
    resetForTesting() {
      testCountCache.clear();
      inFlightCounts.clear();
      strictlyHigherCache.clear();
      inFlightHigher.clear();
      legacyProjectionCache.clear();
      inFlightLegacyScans.clear();
      fallbackCohortCache.clear();
      rateBuckets.clear();
    }
  };
}

const defaultTestStandingService = createTestStandingService();

export const executeGetTestStanding = defaultTestStandingService.executeGetTestStanding;
export const executeGetTestStandingsPage = defaultTestStandingService.executeGetTestStandingsPage;
