export const MAX_STANDINGS_SCAN_DOCS = 500;

export interface AttemptScoreProjection {
  studentId: string;
  obtainedMarks: number;
  isDemo?: boolean;
}

export type StandingUnavailableReason = 'cohort_too_large';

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
  let atOrBelow = 0;

  for (const score of merged.values()) {
    if (score > callerScore) {
      strictlyHigher += 1;
    } else {
      atOrBelow += 1;
    }
  }

  const totalParticipants = merged.size;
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
