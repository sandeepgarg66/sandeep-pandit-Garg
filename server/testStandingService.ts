import { buildDeterministicAttemptIdPure } from '../src/lib/testAnswerKeys.ts';
import {
  MAX_STANDINGS_SCAN_DOCS,
  computeStandingFromDedupedScores,
  deduplicateOfficialAttemptScores,
  roundStandingMarks,
  type OfficialTestStanding
} from '../src/lib/testStanding.ts';
import type { ExamStoreAdapter } from './examEngineService.ts';
import type { VerifiedCallerToken } from './firebaseAdmin.ts';
import { RoleServiceHttpError } from './roleService.ts';

const VALID_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const STANDING_CACHE_TTL_MS = 60_000;
export const STANDING_CACHE_MAX_ENTRIES = 100;
export const STANDING_RATE_LIMIT_WINDOW_MS = 60_000;
export const STANDING_RATE_LIMIT_MAX_REQUESTS = 20;
export const STANDING_RATE_LIMIT_MAX_USERS = 500;

interface CachedCohortScores {
  scoreByStudent: Map<string, number>;
  cohortExceeded: boolean;
  computedAtMs: number;
}

export interface TestStandingServiceOptions {
  now?: () => number;
  cacheTtlMs?: number;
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

export function createTestStandingService(options: TestStandingServiceOptions = {}): TestStandingService {
  const nowFn = options.now ?? (() => Date.now());
  const cacheTtlMs = options.cacheTtlMs ?? STANDING_CACHE_TTL_MS;
  const rateLimitMaxRequests = options.rateLimitMaxRequests ?? STANDING_RATE_LIMIT_MAX_REQUESTS;
  const rateLimitWindowMs = options.rateLimitWindowMs ?? STANDING_RATE_LIMIT_WINDOW_MS;

  const cohortCache = new Map<string, CachedCohortScores>();
  const rateBuckets = new Map<string, number[]>();

  function pruneCache(nowMs: number): void {
    for (const [key, entry] of cohortCache.entries()) {
      if (nowMs - entry.computedAtMs >= cacheTtlMs) {
        cohortCache.delete(key);
      }
    }
    while (cohortCache.size >= STANDING_CACHE_MAX_ENTRIES) {
      const oldestKey = cohortCache.keys().next().value;
      if (!oldestKey) break;
      cohortCache.delete(oldestKey);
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

    const attemptId = buildDeterministicAttemptIdPure(testId, uid);
    const verifiedAttempt = await store.runTransaction(async tx => {
      const [userDoc, existingAttemptById, existingAttemptQuery] = await Promise.all([
        tx.getUser(uid),
        tx.getAttemptById(attemptId),
        tx.findExistingAttemptForStudent(testId, uid)
      ]);

      if (userDoc?.accountStatus === 'Suspended') {
        throw new RoleServiceHttpError(403, 'Account is suspended.');
      }

      const attempt = existingAttemptById || existingAttemptQuery;
      if (!attempt || attempt.studentId !== uid || attempt.isDemo === true) {
        throw new RoleServiceHttpError(
          403,
          'Per-test standings are available only for your submitted official assessments.'
        );
      }

      const obtainedMarks = Number(attempt.obtainedMarks);
      if (!Number.isFinite(obtainedMarks) || obtainedMarks < 0) {
        throw new RoleServiceHttpError(422, 'Attempt score record is incomplete or invalid.');
      }

      return {
        obtainedMarks: roundStandingMarks(obtainedMarks),
        maxMarks: roundStandingMarks(Math.max(0, Number(attempt.maxMarks) || 0))
      };
    });

    const scope = typeof params.scopeKey === 'string' && params.scopeKey.trim()
      ? params.scopeKey.trim()
      : 'default';
    const cacheKey = `${scope}|${testId}`;
    let cohort = cohortCache.get(cacheKey);
    if (cohort && nowMs - cohort.computedAtMs >= cacheTtlMs) {
      cohortCache.delete(cacheKey);
      cohort = undefined;
    }

    if (!cohort) {
      if (typeof store.listAttemptScoresForTest !== 'function') {
        throw new RoleServiceHttpError(
          503,
          'Official standing service is temporarily unavailable. Please try again later.'
        );
      }
      const rawRows = await store.listAttemptScoresForTest(testId, MAX_STANDINGS_SCAN_DOCS + 1);
      const cohortExceeded = rawRows.length > MAX_STANDINGS_SCAN_DOCS;
      const scoreByStudent = cohortExceeded
        ? new Map<string, number>()
        : deduplicateOfficialAttemptScores(rawRows);

      pruneCache(nowMs);
      cohort = {
        scoreByStudent,
        cohortExceeded,
        computedAtMs: nowMs
      };
      cohortCache.set(cacheKey, cohort);
    }

    if (cohort.cohortExceeded) {
      return {
        success: true,
        standing: {
          testId,
          available: false,
          rank: null,
          totalParticipants: null,
          percentile: null,
          obtainedMarks: verifiedAttempt.obtainedMarks,
          maxMarks: verifiedAttempt.maxMarks,
          provisional: true,
          computedAt: new Date(cohort.computedAtMs).toISOString(),
          reason: 'cohort_too_large'
        }
      };
    }

    const computed = computeStandingFromDedupedScores({
      scoreByStudent: cohort.scoreByStudent,
      callerUid: uid,
      callerObtainedMarks: verifiedAttempt.obtainedMarks
    });

    return {
      success: true,
      standing: {
        testId,
        available: true,
        rank: computed.rank,
        totalParticipants: computed.totalParticipants,
        percentile: computed.percentile,
        obtainedMarks: computed.obtainedMarks,
        maxMarks: verifiedAttempt.maxMarks,
        provisional: true,
        computedAt: new Date(cohort.computedAtMs).toISOString()
      }
    };
  }

  return {
    executeGetTestStanding,
    resetForTesting() {
      cohortCache.clear();
      rateBuckets.clear();
    }
  };
}

const defaultTestStandingService = createTestStandingService();

export const executeGetTestStanding = defaultTestStandingService.executeGetTestStanding;
