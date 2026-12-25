import type { LeaderboardEntry, LeaderboardEntryDoc, PlatformSettings } from '../types/quiz';

export type LeaderboardPeriod = 'daily' | 'weekly' | 'global';
export type PersonalGlobalRankStatus = 'idle' | 'loading' | 'ready' | 'error';

export const LEADERBOARD_PUBLIC_FETCH_LIMIT = 10;
export const LEADERBOARD_MAX_FETCH_LIMIT = 100;
export const LEADERBOARD_PERIOD_PAGE_SIZE = 20;
export const LEADERBOARD_PERIOD_MAX_PAGES = 15;
export const LEADERBOARD_PERIOD_POINTS_MAX_PAGES = 2;
export const LEADERBOARD_PERIOD_MAX_STALE_ROWS = 40;
export const LEADERBOARD_RECENT_FALLBACK_MAX_PAGES = 50;
export const LEADERBOARD_CACHE_TTL_MS = 5 * 60_000;
export const LEADERBOARD_CACHE_MAX_ENTRIES = 24;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_WEEK_MS = 7 * ONE_DAY_MS;

const LEADERBOARD_SECTIONS = new Set<string>([
  'home',
  'student-leaderboard',
  'student-dashboard',
  'admin-dashboard'
]);

/**
 * Only load public leaderboard documents when viewing a section that displays
 * leaderboard standings or global rank summary cards, conserving Spark daily reads.
 */
export function shouldLoadLeaderboardForSection(section: string): boolean {
  return LEADERBOARD_SECTIONS.has(section);
}

/**
 * Decides whether the cached personal global rank count query (`fetchPersonalGlobalRankForUser`)
 * should run for the current route and auth/profile state.
 * - Keeps `shouldLoadLeaderboardForSection('student-previous-rank') === false` so `/student/rank`
 *   never triggers a public leaderboard fetch.
 * - Allows cold deep-link visits to `student-previous-rank` to resolve the authenticated
 *   student's personal global rank even when `globalBoardStatus` is `idle`.
 * - Preserves existing behavior on all other routes (only outside Top 10 after Global is ready).
 */
export function shouldFetchPersonalGlobalRank(params: {
  section: string;
  authUid: string | null;
  profileUid: string | null;
  globalBoardStatus: 'idle' | 'loading' | 'ready' | 'error';
  isInGlobalTop10: boolean;
}): 'skip' | 'fetch' {
  if (!params.authUid || params.profileUid !== params.authUid) return 'skip';
  if (params.isInGlobalTop10) return 'skip';
  if (params.section === 'student-previous-rank') return 'fetch';
  if (!shouldLoadLeaderboardForSection(params.section)) return 'skip';
  if (params.globalBoardStatus !== 'ready') return 'skip';
  return 'fetch';
}

export function clampLeaderboardFetchLimit(limitCount?: number): number {
  if (typeof limitCount !== 'number' || !Number.isFinite(limitCount)) {
    return LEADERBOARD_PUBLIC_FETCH_LIMIT;
  }
  return Math.max(1, Math.min(LEADERBOARD_MAX_FETCH_LIMIT, Math.floor(limitCount)));
}

export function getLeaderboardOrderField(
  period: LeaderboardPeriod
): 'dailyPoints' | 'weeklyPoints' | 'lifetimePoints' {
  if (period === 'daily') return 'dailyPoints';
  if (period === 'weekly') return 'weeklyPoints';
  return 'lifetimePoints';
}

export function getLeaderboardTimestampField(
  period: Exclude<LeaderboardPeriod, 'global'>
): 'lastDailyUpdatedAt' | 'lastWeeklyUpdatedAt' {
  return period === 'daily' ? 'lastDailyUpdatedAt' : 'lastWeeklyUpdatedAt';
}

export function getLeaderboardPeriodResetKey(
  period: LeaderboardPeriod,
  settings?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt'>
): string {
  if (period === 'daily') {
    return typeof settings?.dailyResetAt === 'string' && settings.dailyResetAt.trim()
      ? settings.dailyResetAt.trim()
      : 'rolling-24h';
  }
  if (period === 'weekly') {
    return typeof settings?.weeklyResetAt === 'string' && settings.weeklyResetAt.trim()
      ? settings.weeklyResetAt.trim()
      : 'rolling-7d';
  }
  return 'lifetime';
}

export function computeLeaderboardPeriodCutoffs(
  settings?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt'>,
  nowMs: number = Date.now()
): { dailyCutoff: number; weeklyCutoff: number } {
  const parsedDailyReset = settings?.dailyResetAt ? Date.parse(settings.dailyResetAt) : 0;
  const parsedWeeklyReset = settings?.weeklyResetAt ? Date.parse(settings.weeklyResetAt) : 0;
  return {
    dailyCutoff: Math.max(
      nowMs - ONE_DAY_MS,
      Number.isFinite(parsedDailyReset) ? parsedDailyReset : 0
    ),
    weeklyCutoff: Math.max(
      nowMs - ONE_WEEK_MS,
      Number.isFinite(parsedWeeklyReset) ? parsedWeeklyReset : 0
    )
  };
}

export function isLeaderboardEntryGlobalEligible(params: {
  testsAttempted: number;
  lifetimePoints: number;
}): boolean {
  return params.testsAttempted > 0 || params.lifetimePoints > 0;
}

export function deriveLeaderboardBadge(rank: number): LeaderboardEntry['badge'] {
  if (rank === 1) return 'Hokage';
  if (rank <= 3) return 'ANBU';
  if (rank <= 6) return 'Jonin';
  if (rank <= 9) return 'Chunin';
  return 'Genin';
}

export function normalizeLeaderboardDocForPeriod(
  doc: LeaderboardEntryDoc,
  cutoffs: { dailyCutoff: number; weeklyCutoff: number }
): {
  studentId: string;
  name: string;
  avatar: string;
  lifetimePoints: number;
  dailyPoints: number;
  weeklyPoints: number;
  dailyEligible: boolean;
  weeklyEligible: boolean;
  globalEligible: boolean;
  accuracy: number;
  testsAttempted: number;
} {
  const totalAttempted = Number(doc.totalAttemptedQuestions) || 0;
  const totalCorrect = Number(doc.totalCorrect) || 0;
  const accuracy =
    totalAttempted > 0 ? Math.round((totalCorrect / totalAttempted) * 1000) / 10 : 0;
  const dailyUpdatedMs =
    typeof doc.lastDailyUpdatedAt === 'string' ? Date.parse(doc.lastDailyUpdatedAt) : NaN;
  const weeklyUpdatedMs =
    typeof doc.lastWeeklyUpdatedAt === 'string' ? Date.parse(doc.lastWeeklyUpdatedAt) : NaN;
  const lifetimePoints = Number(doc.lifetimePoints) || 0;
  const rawDailyPoints = Number(doc.dailyPoints) || 0;
  const rawWeeklyPoints = Number(doc.weeklyPoints) || 0;
  const dailyValid = Number.isFinite(dailyUpdatedMs) && dailyUpdatedMs >= cutoffs.dailyCutoff;
  const weeklyValid = Number.isFinite(weeklyUpdatedMs) && weeklyUpdatedMs >= cutoffs.weeklyCutoff;
  const testsAttempted = Number(doc.testsAttempted) || 0;
  const dailyPoints = dailyValid ? rawDailyPoints : 0;
  const weeklyPoints = weeklyValid ? rawWeeklyPoints : 0;

  return {
    studentId: doc.studentId || doc.id,
    name: doc.name || 'Candidate',
    avatar:
      doc.avatar ||
      `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(doc.name || doc.id)}`,
    lifetimePoints,
    dailyPoints,
    weeklyPoints,
    dailyEligible: dailyValid && rawDailyPoints > 0,
    weeklyEligible: weeklyValid && rawWeeklyPoints > 0,
    globalEligible: isLeaderboardEntryGlobalEligible({ testsAttempted, lifetimePoints }),
    accuracy,
    testsAttempted
  };
}

/**
 * Ranks eligible docs for a single period using consistent competition tie ranking
 * (`1, 1, 3` on equal points) matching `getCountFromServer(points > ownPoints) + 1`.
 */
export function buildRankedPeriodLeaderboard(params: {
  docs: LeaderboardEntryDoc[];
  period: LeaderboardPeriod;
  settings?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt'>;
  nowMs?: number;
  limitCount?: number;
}): {
  entries: LeaderboardEntry[];
  rankByStudentId: Record<string, number>;
} {
  const cutoffs = computeLeaderboardPeriodCutoffs(params.settings, params.nowMs ?? Date.now());
  const scoreKey = getLeaderboardOrderField(params.period);
  const safeLimit = clampLeaderboardFetchLimit(params.limitCount ?? LEADERBOARD_PUBLIC_FETCH_LIMIT);

  const byStudent = new Map<string, ReturnType<typeof normalizeLeaderboardDocForPeriod>>();
  for (const raw of params.docs) {
    if (!raw) continue;
    const normalized = normalizeLeaderboardDocForPeriod(raw, cutoffs);
    if (!normalized.studentId) continue;
    const isEligible =
      params.period === 'daily'
        ? normalized.dailyEligible
        : params.period === 'weekly'
        ? normalized.weeklyEligible
        : normalized.globalEligible;
    if (!isEligible) continue;
    byStudent.set(normalized.studentId, normalized);
  }

  const sorted = Array.from(byStudent.values()).sort((a, b) => {
    if (b[scoreKey] !== a[scoreKey]) return b[scoreKey] - a[scoreKey];
    if (b.accuracy !== a.accuracy) return b.accuracy - a.accuracy;
    return a.studentId.localeCompare(b.studentId);
  });

  const rankByStudentId: Record<string, number> = {};
  const entries: LeaderboardEntry[] = [];
  let prevPoints: number | null = null;
  let currentRank = 0;

  for (let idx = 0; idx < sorted.length; idx += 1) {
    const item = sorted[idx];
    const pts = item[scoreKey];
    if (prevPoints === null || pts < prevPoints) {
      currentRank = idx + 1;
      prevPoints = pts;
    }
    rankByStudentId[item.studentId] = currentRank;
    if (entries.length < safeLimit) {
      entries.push({
        rank: currentRank,
        studentId: item.studentId,
        name: item.name,
        avatar: item.avatar,
        points: pts,
        accuracy: item.accuracy,
        badge: deriveLeaderboardBadge(currentRank),
        testsAttempted: item.testsAttempted,
        change: 'same'
      });
    }
  }

  return { entries, rankByStudentId };
}

export type LeaderboardFetchStrategy =
  | 'global_top'
  | 'recent_probe'
  | 'points_pagination'
  | 'recent_fallback';

/**
 * Collects an exact Top-N leaderboard using single-field Firestore queries only (zero composite indexes):
 * - For `global`: stops immediately after `targetCount` eligible entries (no tie chasing past #10).
 * - For `daily`/`weekly`:
 *   1. Fast recent-timestamp probe (`timestamp >= cutoffIso`, limit `targetCount + 1`). If fewer than
 *      `targetCount + 1` rows exist (or no more rows), we already have 100% of active post-reset docs
 *      without scanning any stale pre-reset high scores.
 *   2. Busy periods (`>= targetCount + 1` recent rows) try bounded points pagination (`score desc`).
 *   3. If points pagination hits stale-row or page budgets before finishing, switches to exact paginated
 *      recent-timestamp queries (`timestamp >= cutoffIso`) reusing already-fetched docs with dedup.
 *   `complete` is explicitly `false` if a safety guard stops an incomplete fallback scan.
 */
export async function collectEligiblePeriodEntries<TCursor, TRecentCursor = TCursor>(params: {
  period: LeaderboardPeriod;
  targetCount?: number;
  pageSize?: number;
  maxPages?: number;
  maxPointsPages?: number;
  maxStaleRows?: number;
  maxRecentFallbackPages?: number;
  settings?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt'>;
  nowMs?: number;
  fetchPage: (args: {
    pageSize: number;
    cursor: TCursor | null;
  }) => Promise<{
    docs: LeaderboardEntryDoc[];
    nextCursor: TCursor | null;
    hasMore: boolean;
  }>;
  fetchRecentPage?: (args: {
    cutoffIso: string;
    pageSize: number;
    cursor: TRecentCursor | null;
  }) => Promise<{
    docs: LeaderboardEntryDoc[];
    nextCursor: TRecentCursor | null;
    hasMore: boolean;
  }>;
}): Promise<{
  entries: LeaderboardEntry[];
  rawDocs: LeaderboardEntryDoc[];
  rankByStudentId: Record<string, number>;
  pagesFetched: number;
  exhausted: boolean;
  complete: boolean;
  strategy: LeaderboardFetchStrategy;
}> {
  const targetCount = clampLeaderboardFetchLimit(params.targetCount ?? LEADERBOARD_PUBLIC_FETCH_LIMIT);
  const pageSize = Math.max(
    targetCount,
    Math.min(50, Math.floor(params.pageSize ?? LEADERBOARD_PERIOD_PAGE_SIZE))
  );
  const maxPages = Math.max(1, Math.min(30, Math.floor(params.maxPages ?? LEADERBOARD_PERIOD_MAX_PAGES)));
  const maxPointsPages = Math.max(
    1,
    Math.min(
      maxPages,
      Math.floor(
        params.maxPointsPages ??
          (params.fetchRecentPage ? LEADERBOARD_PERIOD_POINTS_MAX_PAGES : maxPages)
      )
    )
  );
  const maxStaleRows = Math.max(
    1,
    Math.floor(params.maxStaleRows ?? LEADERBOARD_PERIOD_MAX_STALE_ROWS)
  );
  const maxRecentFallbackPages = Math.max(
    1,
    Math.min(200, Math.floor(params.maxRecentFallbackPages ?? LEADERBOARD_RECENT_FALLBACK_MAX_PAGES))
  );
  const nowMs = params.nowMs ?? Date.now();
  const cutoffs = computeLeaderboardPeriodCutoffs(params.settings, nowMs);
  const scoreKey = getLeaderboardOrderField(params.period);

  const isDocEligible = (raw: LeaderboardEntryDoc): {
    id: string;
    eligible: boolean;
    score: number;
  } => {
    const id = raw.studentId || raw.id;
    const normalized = normalizeLeaderboardDocForPeriod(raw, cutoffs);
    const eligible =
      params.period === 'daily'
        ? normalized.dailyEligible
        : params.period === 'weekly'
        ? normalized.weeklyEligible
        : normalized.globalEligible;
    return { id, eligible, score: normalized[scoreKey] };
  };

  let pagesFetched = 0;

  // --- GLOBAL: single-field desc query, stop directly at targetCount (avoid chasing ties past #10) ---
  if (params.period === 'global') {
    const seenIds = new Set<string>();
    const eligibleDocs: LeaderboardEntryDoc[] = [];
    let cursor: TCursor | null = null;
    let exhausted = false;
    const globalPageSize = Math.max(targetCount, Math.min(50, Math.floor(params.pageSize ?? targetCount)));

    while (pagesFetched < maxPages && eligibleDocs.length < targetCount) {
      pagesFetched += 1;
      const page = await params.fetchPage({ pageSize: globalPageSize, cursor });
      const docs = Array.isArray(page.docs) ? page.docs : [];
      if (docs.length === 0) {
        exhausted = true;
        break;
      }

      for (const raw of docs) {
        const { id, eligible } = isDocEligible(raw);
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        if (eligible) {
          eligibleDocs.push(raw);
          if (eligibleDocs.length >= targetCount) {
            exhausted = true;
            break;
          }
        }
      }

      if (
        eligibleDocs.length >= targetCount ||
        !page.hasMore ||
        page.nextCursor === null ||
        page.nextCursor === cursor
      ) {
        exhausted = eligibleDocs.length >= targetCount || !page.hasMore;
        break;
      }
      cursor = page.nextCursor;
    }

    const ranked = buildRankedPeriodLeaderboard({
      docs: eligibleDocs,
      period: 'global',
      settings: params.settings,
      nowMs,
      limitCount: targetCount
    });
    return {
      entries: ranked.entries,
      rawDocs: eligibleDocs,
      rankByStudentId: ranked.rankByStudentId,
      pagesFetched,
      exhausted,
      complete: exhausted,
      strategy: 'global_top'
    };
  }

  // --- DAILY / WEEKLY Step A: Fast recent-timestamp probe (limit = targetCount + 1) ---
  const cutoffMs = params.period === 'daily' ? cutoffs.dailyCutoff : cutoffs.weeklyCutoff;
  const cutoffIso = new Date(cutoffMs).toISOString();
  const recentById = new Map<string, LeaderboardEntryDoc>();
  let recentCursor: TRecentCursor | null = null;
  let recentHasMore = false;

  if (params.fetchRecentPage) {
    pagesFetched += 1;
    const probeLimit = Math.min(50, targetCount + 1);
    const probe = await params.fetchRecentPage({
      cutoffIso,
      pageSize: probeLimit,
      cursor: null
    });
    const probeDocs = Array.isArray(probe.docs) ? probe.docs : [];
    for (const raw of probeDocs) {
      const id = raw.studentId || raw.id;
      if (!id) continue;
      recentById.set(id, raw);
    }
    recentCursor = probe.nextCursor;
    recentHasMore = probe.hasMore && probe.nextCursor !== null;

    if (!recentHasMore || probeDocs.length < probeLimit) {
      const eligibleDocs = Array.from(recentById.values()).filter(d => isDocEligible(d).eligible);
      const ranked = buildRankedPeriodLeaderboard({
        docs: eligibleDocs,
        period: params.period,
        settings: params.settings,
        nowMs,
        limitCount: targetCount
      });
      return {
        entries: ranked.entries,
        rawDocs: eligibleDocs,
        rankByStudentId: ranked.rankByStudentId,
        pagesFetched,
        exhausted: true,
        complete: true,
        strategy: 'recent_probe'
      };
    }
  }

  // --- DAILY / WEEKLY Step B: Bounded points pagination for busy periods ---
  const seenPointIds = new Set<string>();
  const eligiblePointDocs: LeaderboardEntryDoc[] = [];
  const eligiblePoints: number[] = [];
  let pointCursor: TCursor | null = null;
  let pointsPages = 0;
  let staleRowsSkipped = 0;
  let pointsFinishedExact = false;
  let hitStaleBudget = false;

  const getBoundaryPoints = (): number | null => {
    if (eligiblePoints.length < targetCount) return null;
    eligiblePoints.sort((a, b) => b - a);
    return eligiblePoints[targetCount - 1];
  };

  while (pointsPages < maxPointsPages) {
    pointsPages += 1;
    pagesFetched += 1;
    const page = await params.fetchPage({ pageSize, cursor: pointCursor });
    const docs = Array.isArray(page.docs) ? page.docs : [];
    if (docs.length === 0) {
      pointsFinishedExact = true;
      break;
    }

    let hitStopBoundary = false;
    for (const raw of docs) {
      const { id, eligible, score } = isDocEligible(raw);
      if (!id || seenPointIds.has(id)) continue;
      seenPointIds.add(id);

      const rawScore = Number(raw[scoreKey]) || 0;
      if (rawScore <= 0) {
        hitStopBoundary = true;
        pointsFinishedExact = true;
        break;
      }

      const boundary = getBoundaryPoints();
      if (boundary !== null && rawScore < boundary) {
        hitStopBoundary = true;
        pointsFinishedExact = true;
        break;
      }

      if (eligible) {
        eligiblePointDocs.push(raw);
        eligiblePoints.push(score);
      } else {
        staleRowsSkipped += 1;
        if (params.fetchRecentPage && staleRowsSkipped >= maxStaleRows) {
          hitStaleBudget = true;
          break;
        }
      }
    }

    if (hitStopBoundary) break;
    if (hitStaleBudget) break;
    if (!page.hasMore || page.nextCursor === null || page.nextCursor === pointCursor) {
      pointsFinishedExact = !page.hasMore;
      break;
    }
    pointCursor = page.nextCursor;
  }

  if (pointsFinishedExact || !params.fetchRecentPage) {
    const ranked = buildRankedPeriodLeaderboard({
      docs: eligiblePointDocs,
      period: params.period,
      settings: params.settings,
      nowMs,
      limitCount: targetCount
    });
    return {
      entries: ranked.entries,
      rawDocs: eligiblePointDocs,
      rankByStudentId: ranked.rankByStudentId,
      pagesFetched,
      exhausted: pointsFinishedExact,
      complete: pointsFinishedExact,
      strategy: 'points_pagination'
    };
  }

  // --- DAILY / WEEKLY Step C: Exact paginated recent-timestamp fallback (zero stale scans!) ---
  let fallbackPages = 0;
  let fallbackExhausted = false;
  let cursor = recentCursor;
  let hasMore = recentHasMore;

  while (hasMore && fallbackPages < maxRecentFallbackPages) {
    fallbackPages += 1;
    pagesFetched += 1;
    const page = await params.fetchRecentPage({
      cutoffIso,
      pageSize,
      cursor
    });
    const docs = Array.isArray(page.docs) ? page.docs : [];
    if (docs.length === 0) {
      fallbackExhausted = true;
      break;
    }
    for (const raw of docs) {
      const id = raw.studentId || raw.id;
      if (!id) continue;
      recentById.set(id, raw);
    }
    if (!page.hasMore || page.nextCursor === null || page.nextCursor === cursor) {
      fallbackExhausted = !page.hasMore;
      break;
    }
    cursor = page.nextCursor;
    hasMore = page.hasMore;
  }

  if (!hasMore) {
    fallbackExhausted = true;
  }

  const eligibleDocs = Array.from(recentById.values()).filter(d => isDocEligible(d).eligible);
  const ranked = buildRankedPeriodLeaderboard({
    docs: eligibleDocs,
    period: params.period,
    settings: params.settings,
    nowMs,
    limitCount: targetCount
  });

  return {
    entries: ranked.entries,
    rawDocs: eligibleDocs,
    rankByStudentId: ranked.rankByStudentId,
    pagesFetched,
    exhausted: fallbackExhausted,
    complete: fallbackExhausted,
    strategy: 'recent_fallback'
  };
}

/**
 * Formats global rank safely without fabricating ranks or showing a false "Top 10" badge
 * during pending load, on direct /student/rank visits, or for ranks > 10.
 */
export function formatGlobalRankStatus(params: {
  currentGlobalRank: number;
  status: PersonalGlobalRankStatus;
  totalTestsAttempted: number;
  isInTopList?: boolean;
  topLimit?: number;
}): {
  valueLabel: string;
  captionLabel: string;
  inlineLabel: string;
} {
  const topLimit = params.topLimit ?? LEADERBOARD_PUBLIC_FETCH_LIMIT;

  if (params.status === 'loading') {
    return {
      valueLabel: '—',
      captionLabel: 'Checking rank…',
      inlineLabel: 'Checking…'
    };
  }
  if (params.status === 'idle') {
    return {
      valueLabel: '—',
      captionLabel: 'Rank not loaded',
      inlineLabel: '—'
    };
  }
  if (params.status === 'error') {
    return {
      valueLabel: '—',
      captionLabel: 'Rank unavailable',
      inlineLabel: '—'
    };
  }

  if (Number.isFinite(params.currentGlobalRank) && params.currentGlobalRank > 0) {
    const rank = Math.floor(params.currentGlobalRank);
    const showTopBadge = params.isInTopList === true && rank <= topLimit;
    return {
      valueLabel: `#${rank}`,
      captionLabel: showTopBadge ? `Top ${topLimit} global` : 'Global standing',
      inlineLabel: `#${rank}`
    };
  }

  if (Number.isFinite(params.totalTestsAttempted) && params.totalTestsAttempted > 0) {
    return {
      valueLabel: '—',
      captionLabel: 'Unranked',
      inlineLabel: 'Unranked'
    };
  }
  return {
    valueLabel: '—',
    captionLabel: 'Unranked',
    inlineLabel: 'Unranked'
  };
}

export interface CachedLeaderboardLoader<T> {
  load(params: {
    scopeKey: string;
    limitCount?: number;
    forceRefresh?: boolean;
    fetcher: (safeLimit: number) => Promise<T>;
  }): Promise<T>;
  invalidate(scopePrefix?: string): void;
  clear(): void;
}

export function createCachedLeaderboardLoader<T>(options?: {
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}): CachedLeaderboardLoader<T> {
  const nowFn = options?.now ?? (() => Date.now());
  const ttlMs = options?.ttlMs ?? LEADERBOARD_CACHE_TTL_MS;
  const maxEntries = options?.maxEntries ?? LEADERBOARD_CACHE_MAX_ENTRIES;

  const cache = new Map<string, { value: T; fetchedAtMs: number }>();
  const inFlight = new Map<string, Promise<T>>();

  function prune(nowMs: number): void {
    for (const [key, entry] of cache.entries()) {
      if (nowMs - entry.fetchedAtMs >= ttlMs) {
        cache.delete(key);
      }
    }
    while (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }

  return {
    async load(params) {
      const safeLimit = clampLeaderboardFetchLimit(params.limitCount);
      const scope = params.scopeKey.trim() || 'default';
      const cacheKey = `${scope}|${safeLimit}`;
      const nowMs = nowFn();

      if (!params.forceRefresh) {
        const cached = cache.get(cacheKey);
        if (cached && nowMs - cached.fetchedAtMs < ttlMs) {
          return cached.value;
        }
        if (cached) {
          cache.delete(cacheKey);
        }
        const activeFlight = inFlight.get(cacheKey);
        if (activeFlight) {
          return activeFlight;
        }
      }

      const promise = params.fetcher(safeLimit).then(value => {
        const fetchedAtMs = nowFn();
        prune(fetchedAtMs);
        cache.set(cacheKey, { value, fetchedAtMs });
        return value;
      });

      if (!params.forceRefresh) {
        inFlight.set(cacheKey, promise);
      }
      try {
        return await promise;
      } finally {
        if (inFlight.get(cacheKey) === promise) {
          inFlight.delete(cacheKey);
        }
      }
    },
    invalidate(scopePrefix?: string) {
      if (!scopePrefix) {
        cache.clear();
        inFlight.clear();
        return;
      }
      for (const key of cache.keys()) {
        if (key.startsWith(scopePrefix)) {
          cache.delete(key);
        }
      }
      for (const key of inFlight.keys()) {
        if (key.startsWith(scopePrefix)) {
          inFlight.delete(key);
        }
      }
    },
    clear() {
      cache.clear();
      inFlight.clear();
    }
  };
}
