export const STANDING_KEY_DELIMITER = '|';
export const STANDING_KEY_CENTS_WIDTH = 12;
export const MAX_STANDING_KEY_CENTS = 999_999_999_999;
export const STANDING_KEY_RANGE_END_SUFFIX = '|~';

const VALID_STANDING_TEST_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const STANDING_KEY_DIGITS_REGEX = /^[0-9]{12}$/;

export interface AttemptScoreProjection {
  studentId: string;
  obtainedMarks: number;
  isDemo?: boolean;
}

export type StandingUnavailableReason = 'temporarily_unavailable';

export interface OfficialTestStanding {
  testId: string;
  available: boolean;
  rank: number | null;
  totalParticipants: number | null;
  percentile: number | null;
  obtainedMarks: number;
  maxMarks: number;
  provisional: true;
  computedAt: string;
  reason?: StandingUnavailableReason;
}

export function roundStandingMarks(value: number): number {
  return Math.round(value * 100) / 100;
}

export function roundPercentile(value: number): number {
  return Math.round(value * 10) / 10;
}

export function isValidStandingTestId(testId: unknown): testId is string {
  return typeof testId === 'string' && VALID_STANDING_TEST_ID_REGEX.test(testId);
}

/**
 * Converts a finite non-negative score into rounded integer cents (hundredths of a mark).
 * Returns null for negative, non-finite, or out-of-range values.
 */
export function marksToStandingCents(obtainedMarks: number): number | null {
  if (typeof obtainedMarks !== 'number' || !Number.isFinite(obtainedMarks) || obtainedMarks < 0) {
    return null;
  }
  const rounded = roundStandingMarks(obtainedMarks);
  const cents = Math.round(rounded * 100);
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_STANDING_KEY_CENTS) {
    return null;
  }
  return cents;
}

/**
 * Server-generated single-field lexicographically sortable standing key:
 * `<testId>|<12-digit zero-padded nonnegative integer cents>`
 *
 * Contains no UID, no PII, and no client-supplied data. Because valid `testId`
 * characters (`[a-zA-Z0-9_-]`) are all strictly below ASCII `'|'` (124), range
 * bounds `[<testId>|000000000000, <testId>|~)` strictly isolate a single test
 * with zero custom composite indexes.
 */
export function buildStandingKey(testId: string, obtainedMarks: number): string | null {
  if (!isValidStandingTestId(testId)) return null;
  const cents = marksToStandingCents(obtainedMarks);
  if (cents === null) return null;
  return `${testId}${STANDING_KEY_DELIMITER}${String(cents).padStart(STANDING_KEY_CENTS_WIDTH, '0')}`;
}

export function buildStandingKeyPrefixRange(
  testId: string
): { start: string; end: string } | null {
  if (!isValidStandingTestId(testId)) return null;
  return {
    start: `${testId}${STANDING_KEY_DELIMITER}${'0'.repeat(STANDING_KEY_CENTS_WIDTH)}`,
    end: `${testId}${STANDING_KEY_RANGE_END_SUFFIX}`
  };
}

export function buildStandingKeyStrictlyHigherRange(
  testId: string,
  obtainedMarks: number
): { after: string; end: string } | null {
  const key = buildStandingKey(testId, obtainedMarks);
  if (!key) return null;
  return {
    after: key,
    end: `${testId}${STANDING_KEY_RANGE_END_SUFFIX}`
  };
}

/**
 * Parses and strictly validates a stored standingKey for a specific testId.
 * Returns integer cents if valid, otherwise null.
 */
export function parseStandingKeyForTest(standingKey: unknown, testId: string): number | null {
  if (typeof standingKey !== 'string' || !isValidStandingTestId(testId)) {
    return null;
  }
  const prefix = `${testId}${STANDING_KEY_DELIMITER}`;
  if (!standingKey.startsWith(prefix)) return null;
  const suffix = standingKey.slice(prefix.length);
  if (!STANDING_KEY_DIGITS_REGEX.test(suffix)) return null;
  const cents = Number.parseInt(suffix, 10);
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_STANDING_KEY_CENTS) {
    return null;
  }
  return cents;
}

/**
 * Computes competition rank (1, 1, 3) and inclusive percentile from exact counts:
 * - rank = 1 + strictlyHigher
 * - percentile = 100 * (totalParticipants - strictlyHigher) / totalParticipants
 */
export function computeStandingFromCounts(params: {
  totalParticipants: number;
  strictlyHigher: number;
  callerObtainedMarks: number;
}): {
  rank: number;
  totalParticipants: number;
  percentile: number;
  obtainedMarks: number;
} {
  const callerScore = roundStandingMarks(Math.max(0, Number(params.callerObtainedMarks) || 0));
  const totalParticipants = Math.max(0, Math.floor(params.totalParticipants));
  const strictlyHigher = Math.max(0, Math.floor(params.strictlyHigher));
  const atOrBelow = Math.max(0, totalParticipants - strictlyHigher);
  const rank = 1 + strictlyHigher;
  const percentile =
    totalParticipants > 0 ? roundPercentile((100 * atOrBelow) / totalParticipants) : 0;

  return {
    rank,
    totalParticipants,
    percentile,
    obtainedMarks: callerScore
  };
}

/**
 * Deduplicates official (non-demo) attempt score rows by unique studentId.
 * Keeps the highest finite score if legacy duplicate records ever exist for the same student.
 * Never exposes or returns peer student identifiers outside the server.
 */
export function deduplicateOfficialAttemptScores(
  rows: ReadonlyArray<AttemptScoreProjection>
): Map<string, number> {
  const byStudent = new Map<string, number>();

  for (const row of rows) {
    if (!row || row.isDemo === true) continue;
    const studentId = typeof row.studentId === 'string' ? row.studentId.trim() : '';
    if (!studentId) continue;
    const rawScore = Number(row.obtainedMarks);
    if (!Number.isFinite(rawScore) || rawScore < 0) continue;
    const score = roundStandingMarks(rawScore);
    const existing = byStudent.get(studentId);
    if (existing === undefined || score > existing) {
      byStudent.set(studentId, score);
    }
  }

  return byStudent;
}

/**
 * Computes competition rank (1, 1, 3) and inclusive percentile:
 * - rank = 1 + count(participants with score > callerScore)
 * - percentile = 100 * count(participants with score <= callerScore) / totalParticipants
 */
export function computeStandingFromDedupedScores(params: {
  scoreByStudent: ReadonlyMap<string, number>;
  callerUid: string;
  callerObtainedMarks: number;
}): {
  rank: number;
  totalParticipants: number;
  percentile: number;
  obtainedMarks: number;
} {
  const callerScore = roundStandingMarks(Math.max(0, Number(params.callerObtainedMarks) || 0));
  const merged = new Map<string, number>(params.scoreByStudent);
  if (params.callerUid) {
    merged.set(params.callerUid, callerScore);
  }

  let strictlyHigher = 0;

  for (const score of merged.values()) {
    if (score > callerScore) {
      strictlyHigher += 1;
    }
  }

  return computeStandingFromCounts({
    totalParticipants: merged.size,
    strictlyHigher,
    callerObtainedMarks: callerScore
  });
}

export function formatStandingPercentile(percentile: number | null | undefined): string {
  if (typeof percentile !== 'number' || !Number.isFinite(percentile)) {
    return '—';
  }
  const safe = Math.min(100, Math.max(0, roundPercentile(percentile)));
  return `${safe}%`;
}

export interface OwnerScopedStandingCacheEntry {
  ownerKey: string | null;
  byTestId: Record<
    string,
    {
      status: 'loading' | 'ready' | 'error';
      standing?: OfficialTestStanding;
      errorMessage?: string;
      fetchedAtMs?: number;
    }
  >;
}

export function createEmptyStandingCache(ownerKey: string | null = null): OwnerScopedStandingCacheEntry {
  return {
    ownerKey,
    byTestId: {}
  };
}

/**
 * Synchronously resolves visible per-test standings only for the active owner key
 * and currently allowed submitted official testIds (prevents 1-frame cross-account leaks).
 */
export function resolveVisibleStandingsForOwner(
  cache: OwnerScopedStandingCacheEntry,
  expectedOwnerKey: string | null,
  allowedTestIds: ReadonlySet<string>
): OwnerScopedStandingCacheEntry['byTestId'] {
  if (!expectedOwnerKey || cache.ownerKey !== expectedOwnerKey || allowedTestIds.size === 0) {
    return {};
  }
  const visible: OwnerScopedStandingCacheEntry['byTestId'] = {};
  for (const [testId, entry] of Object.entries(cache.byTestId)) {
    if (allowedTestIds.has(testId)) {
      visible[testId] = entry;
    }
  }
  return visible;
}

export function shouldCommitStandingResponse(params: {
  requestEpoch: number;
  activeEpoch: number;
  requestOwnerKey: string | null;
  activeOwnerKey: string | null;
  testId: string;
  allowedTestIds: ReadonlySet<string>;
}): boolean {
  if (params.requestEpoch !== params.activeEpoch) return false;
  if (!params.requestOwnerKey || !params.activeOwnerKey) return false;
  if (params.requestOwnerKey !== params.activeOwnerKey) return false;
  return params.allowedTestIds.has(params.testId);
}
