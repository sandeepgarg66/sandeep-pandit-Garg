import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { LeaderboardEntryDoc } from '../types/quiz.ts';
import {
  LEADERBOARD_PUBLIC_FETCH_LIMIT,
  buildRankedPeriodLeaderboard,
  clampLeaderboardFetchLimit,
  collectEligiblePeriodEntries,
  computeLeaderboardPeriodCutoffs,
  createCachedLeaderboardLoader,
  formatGlobalRankStatus,
  getIstCalendarPeriodStarts,
  getLeaderboardOrderField,
  getLeaderboardPeriodResetKey,
  getLeaderboardTimestampField,
  isLeaderboardEntryGlobalEligible,
  normalizeLeaderboardDocForPeriod,
  shouldFetchPersonalGlobalRank,
  shouldLoadLeaderboardForSection
} from './leaderboardFetch.ts';

function makeDoc(
  overrides: Partial<LeaderboardEntryDoc> & { id: string }
): LeaderboardEntryDoc {
  return {
    studentId: overrides.id,
    name: `Student ${overrides.id}`,
    avatar: '',
    lifetimePoints: 0,
    dailyPoints: 0,
    weeklyPoints: 0,
    testsAttempted: 1,
    totalCorrect: 8,
    totalAttemptedQuestions: 10,
    updatedAt: '2026-12-24T06:00:00.000Z',
    lastDailyUpdatedAt: '2026-12-24T06:00:00.000Z',
    lastWeeklyUpdatedAt: '2026-12-24T06:00:00.000Z',
    ...overrides
  };
}

test('leaderboard default fetch limit is 10 and clamps safely', () => {
  assert.equal(LEADERBOARD_PUBLIC_FETCH_LIMIT, 10);
  assert.equal(clampLeaderboardFetchLimit(), 10);
  assert.equal(clampLeaderboardFetchLimit(0), 1);
  assert.equal(clampLeaderboardFetchLimit(5), 5);
  assert.equal(clampLeaderboardFetchLimit(500), 100);
});

test('shouldLoadLeaderboardForSection gates non-leaderboard routes to save Spark reads', () => {
  assert.equal(shouldLoadLeaderboardForSection('home'), true);
  assert.equal(shouldLoadLeaderboardForSection('student-leaderboard'), true);
  assert.equal(shouldLoadLeaderboardForSection('student-dashboard'), true);
  assert.equal(shouldLoadLeaderboardForSection('admin-dashboard'), true);

  assert.equal(shouldLoadLeaderboardForSection('about'), false);
  assert.equal(shouldLoadLeaderboardForSection('contact'), false);
  assert.equal(shouldLoadLeaderboardForSection('privacy-policy'), false);
  assert.equal(shouldLoadLeaderboardForSection('student-new-tests'), false);
  assert.equal(shouldLoadLeaderboardForSection('student-practice'), false);
  assert.equal(shouldLoadLeaderboardForSection('student-previous-rank'), false);
  assert.equal(shouldLoadLeaderboardForSection('student-bookmarks'), false);
  assert.equal(shouldLoadLeaderboardForSection('student-profile'), false);
  assert.equal(shouldLoadLeaderboardForSection('teacher-dashboard'), false);
});

test('order fields and reset keys isolate daily, weekly, monthly, and global IST calendar queries', () => {
  assert.equal(getLeaderboardOrderField('daily'), 'dailyPoints');
  assert.equal(getLeaderboardOrderField('weekly'), 'weeklyPoints');
  assert.equal(getLeaderboardOrderField('monthly'), 'monthlyPoints');
  assert.equal(getLeaderboardOrderField('global'), 'lifetimePoints');

  assert.equal(getLeaderboardTimestampField('daily'), 'lastDailyUpdatedAt');
  assert.equal(getLeaderboardTimestampField('weekly'), 'lastWeeklyUpdatedAt');
  assert.equal(getLeaderboardTimestampField('monthly'), 'lastMonthlyUpdatedAt');

  // 2026-12-24T07:00:00Z = Thursday 2026-12-24 12:30:00 IST (Monday is 2026-12-21)
  const sampleNowMs = Date.parse('2026-12-24T07:00:00.000Z');
  assert.equal(getLeaderboardPeriodResetKey('daily', {}, sampleNowMs), 'ist-day:2026-12-24');
  assert.equal(getLeaderboardPeriodResetKey('weekly', {}, sampleNowMs), 'ist-week:2026-12-21');
  assert.equal(getLeaderboardPeriodResetKey('monthly', {}, sampleNowMs), 'ist-month:2026-12');
  assert.equal(getLeaderboardPeriodResetKey('global', {}, sampleNowMs), 'lifetime');

  // Manual reset AFTER IST calendar start appends reset marker to cache key
  assert.equal(
    getLeaderboardPeriodResetKey('daily', { dailyResetAt: '2026-12-24T05:00:00.000Z' }, sampleNowMs),
    'ist-day:2026-12-24|2026-12-24T05:00:00.000Z'
  );
  // Manual reset BEFORE IST calendar start does NOT roll back the calendar boundary
  assert.equal(
    getLeaderboardPeriodResetKey('weekly', { weeklyResetAt: '2026-12-20T00:00:00.000Z' }, sampleNowMs),
    'ist-week:2026-12-21'
  );
  assert.equal(
    getLeaderboardPeriodResetKey('monthly', { monthlyResetAt: '2026-12-10T00:00:00.000Z' }, sampleNowMs),
    'ist-month:2026-12|2026-12-10T00:00:00.000Z'
  );
});

test('out-of-global-top-10 daily winner is found independently by cursor pagination skipping stale rows', async () => {
  const nowMs = Date.parse('2026-12-24T07:00:00.000Z');
  const staleTime = '2026-12-20T00:00:00.000Z';
  const freshTime = '2026-12-24T06:30:00.000Z';

  // 10 lifetime veterans with high stale dailyPoints (would fill global top 10 and old page 1)
  const staleVeterans: LeaderboardEntryDoc[] = Array.from({ length: 12 }, (_, idx) =>
    makeDoc({
      id: `vet-${idx + 1}`,
      lifetimePoints: 5000 - idx * 100,
      dailyPoints: 900 - idx * 10,
      lastDailyUpdatedAt: staleTime
    })
  );

  // Fresh newcomer FAR outside Global Top 10 who should WIN Daily!
  const dailyWinner = makeDoc({
    id: 'newcomer-daily-champ',
    name: 'Daily Champ',
    lifetimePoints: 120,
    dailyPoints: 120,
    lastDailyUpdatedAt: freshTime
  });
  const dailyRunnerUp = makeDoc({
    id: 'newcomer-2',
    lifetimePoints: 95,
    dailyPoints: 95,
    lastDailyUpdatedAt: freshTime
  });

  // Firestore single-field index order: dailyPoints desc
  const dailyOrdered = [...staleVeterans, dailyWinner, dailyRunnerUp].sort(
    (a, b) => b.dailyPoints - a.dailyPoints
  );

  const result = await collectEligiblePeriodEntries<number>({
    period: 'daily',
    targetCount: 10,
    pageSize: 10,
    maxPages: 5,
    nowMs,
    fetchPage: async ({ pageSize, cursor }) => {
      const start = cursor ?? 0;
      const docs = dailyOrdered.slice(start, start + pageSize);
      const next = start + docs.length;
      return {
        docs,
        nextCursor: next < dailyOrdered.length ? next : null,
        hasMore: next < dailyOrdered.length
      };
    }
  });

  // Must paginate past page 1 full of stale veterans to find the fresh newcomer!
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.entries.length, 2);
  assert.equal(result.entries[0].studentId, 'newcomer-daily-champ');
  assert.equal(result.entries[0].rank, 1);
  assert.equal(result.entries[0].points, 120);
  assert.equal(result.entries[1].studentId, 'newcomer-2');
  assert.equal(result.entries[1].rank, 2);
});

test('out-of-global-top-10 weekly winner respects weeklyResetAt and stops early at <= 0 points', async () => {
  const nowMs = Date.parse('2026-12-24T07:00:00.000Z');
  const weeklyResetAt = '2026-12-23T00:00:00.000Z';

  const docsOrdered: LeaderboardEntryDoc[] = [
    // Higher weeklyPoints but BEFORE admin reset -> must be skipped
    makeDoc({
      id: 'pre-reset-1',
      lifetimePoints: 3000,
      weeklyPoints: 500,
      lastWeeklyUpdatedAt: '2026-12-22T23:59:59.000Z'
    }),
    makeDoc({
      id: 'post-reset-champ',
      lifetimePoints: 80,
      weeklyPoints: 80,
      lastWeeklyUpdatedAt: '2026-12-23T12:00:00.000Z'
    }),
    // Zero weeklyPoints -> must trigger early stop without fetching page 2
    makeDoc({
      id: 'zero-pts',
      lifetimePoints: 2000,
      weeklyPoints: 0,
      lastWeeklyUpdatedAt: '2026-12-24T01:00:00.000Z'
    }),
    makeDoc({
      id: 'should-not-scan',
      lifetimePoints: 1000,
      weeklyPoints: 0,
      lastWeeklyUpdatedAt: '2026-12-24T01:00:00.000Z'
    })
  ];

  let pagesRequested = 0;
  const result = await collectEligiblePeriodEntries<number>({
    period: 'weekly',
    targetCount: 10,
    pageSize: 10,
    maxPages: 5,
    settings: { weeklyResetAt },
    nowMs,
    fetchPage: async ({ pageSize, cursor }) => {
      pagesRequested += 1;
      const start = cursor ?? 0;
      const docs = docsOrdered.slice(start, start + pageSize);
      return {
        docs,
        nextCursor: start + docs.length,
        hasMore: true
      };
    }
  });

  assert.equal(pagesRequested, 1);
  assert.equal(result.exhausted, true);
  assert.deepEqual(
    result.entries.map(e => ({ id: e.studentId, rank: e.rank, points: e.points })),
    [{ id: 'post-reset-champ', rank: 1, points: 80 }]
  );
});

test('dailyResetAt excludes earlier same-day entries and preserves competition tie ranking (1, 1, 3)', () => {
  const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const dailyResetAt = '2026-12-24T08:00:00.000Z';

  const docs: LeaderboardEntryDoc[] = [
    makeDoc({ id: 'before-reset', dailyPoints: 999, lastDailyUpdatedAt: '2026-12-24T07:59:59.000Z' }),
    makeDoc({ id: 'tie-a', dailyPoints: 100, totalCorrect: 10, totalAttemptedQuestions: 10, lastDailyUpdatedAt: '2026-12-24T09:00:00.000Z' }),
    makeDoc({ id: 'tie-b', dailyPoints: 100, totalCorrect: 8, totalAttemptedQuestions: 10, lastDailyUpdatedAt: '2026-12-24T10:00:00.000Z' }),
    makeDoc({ id: 'third', dailyPoints: 75, lastDailyUpdatedAt: '2026-12-24T11:00:00.000Z' })
  ];

  const ranked = buildRankedPeriodLeaderboard({
    docs,
    period: 'daily',
    settings: { dailyResetAt },
    nowMs,
    limitCount: 10
  });

  assert.deepEqual(
    ranked.entries.map(e => ({ id: e.studentId, rank: e.rank, points: e.points })),
    [
      { id: 'tie-a', rank: 1, points: 100 },
      { id: 'tie-b', rank: 1, points: 100 },
      { id: 'third', rank: 3, points: 75 }
    ]
  );
  assert.equal(ranked.rankByStudentId['before-reset'], undefined);
  assert.equal(ranked.rankByStudentId['tie-a'], 1);
  assert.equal(ranked.rankByStudentId['tie-b'], 1);
  assert.equal(ranked.rankByStudentId['third'], 3);
});

test('cached leaderboard loader isolates periods, coalesces concurrent reads, invalidates by prefix, and skips caching errors', async () => {
  let nowMs = 1_750_000_000_000;
  let calls = 0;
  const loader = createCachedLeaderboardLoader<Array<{ id: string }>>({
    now: () => nowMs,
    ttlMs: 300_000
  });

  let release!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });

  const p1 = loader.load({
    scopeKey: 'sanskar-x-narutoquiz|(default)|daily|r1',
    fetcher: async safeLimit => {
      calls += 1;
      assert.equal(safeLimit, 10);
      await pending;
      return [{ id: 'daily-1' }];
    }
  });
  const p2 = loader.load({
    scopeKey: 'sanskar-x-narutoquiz|(default)|daily|r1',
    fetcher: async () => {
      calls += 1;
      return [{ id: 'should-not-run' }];
    }
  });
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(calls, 1);
  assert.deepEqual(r1, [{ id: 'daily-1' }]);
  assert.deepEqual(r2, [{ id: 'daily-1' }]);

  // Global period does not share Daily cache
  await loader.load({
    scopeKey: 'sanskar-x-narutoquiz|(default)|global|lifetime',
    fetcher: async () => {
      calls += 1;
      return [{ id: 'global-1' }];
    }
  });
  assert.equal(calls, 2);

  // Prefix invalidation clears only Daily, leaving Global warm
  loader.invalidate('sanskar-x-narutoquiz|(default)|daily|');
  await loader.load({
    scopeKey: 'sanskar-x-narutoquiz|(default)|global|lifetime',
    fetcher: async () => {
      calls += 1;
      return [{ id: 'should-stay-cached' }];
    }
  });
  assert.equal(calls, 2);

  await loader.load({
    scopeKey: 'sanskar-x-narutoquiz|(default)|daily|r1',
    fetcher: async () => {
      calls += 1;
      return [{ id: 'daily-2' }];
    }
  });
  assert.equal(calls, 3);

  // TTL expiry triggers fresh read; errors are not cached
  nowMs += 300_001;
  await assert.rejects(() =>
    loader.load({
      scopeKey: 'sanskar-x-narutoquiz|(default)|daily|r1',
      fetcher: async () => {
        calls += 1;
        throw new Error('offline');
      }
    })
  );
  assert.equal(calls, 4);

  const recovered = await loader.load({
    scopeKey: 'sanskar-x-narutoquiz|(default)|daily|r1',
    fetcher: async () => {
      calls += 1;
      return [{ id: 'recovered' }];
    }
  });
  assert.equal(calls, 5);
  assert.deepEqual(recovered, [{ id: 'recovered' }]);
});

test('formatGlobalRankStatus never shows false Top 10 badge on direct /student/rank, pending load, or rank > 10', () => {
  // Pending load
  assert.deepEqual(
    formatGlobalRankStatus({ currentGlobalRank: 3, status: 'loading', totalTestsAttempted: 4, isInTopList: true }),
    { valueLabel: '—', captionLabel: 'Checking rank…', inlineLabel: 'Checking…' }
  );

  // Direct /student/rank visit before global rank loaded (idle)
  assert.deepEqual(
    formatGlobalRankStatus({ currentGlobalRank: 0, status: 'idle', totalTestsAttempted: 2, isInTopList: false }),
    { valueLabel: '—', captionLabel: 'Rank not loaded', inlineLabel: '—' }
  );

  // Error state
  assert.deepEqual(
    formatGlobalRankStatus({ currentGlobalRank: 0, status: 'error', totalTestsAttempted: 2, isInTopList: false }),
    { valueLabel: '—', captionLabel: 'Rank unavailable', inlineLabel: '—' }
  );

  // Verified Top 10 member
  assert.deepEqual(
    formatGlobalRankStatus({ currentGlobalRank: 3, status: 'ready', totalTestsAttempted: 4, isInTopList: true }),
    { valueLabel: '#3', captionLabel: 'Top 10 global', inlineLabel: '#3' }
  );

  // Outside Top 10 verified via getCountFromServer (+1)
  assert.deepEqual(
    formatGlobalRankStatus({ currentGlobalRank: 15, status: 'ready', totalTestsAttempted: 4, isInTopList: false }),
    { valueLabel: '#15', captionLabel: 'Global standing', inlineLabel: '#15' }
  );

  // No false Top 10 badge even if rank <= 10 when isInTopList is false
  assert.deepEqual(
    formatGlobalRankStatus({ currentGlobalRank: 8, status: 'ready', totalTestsAttempted: 4, isInTopList: false }),
    { valueLabel: '#8', captionLabel: 'Global standing', inlineLabel: '#8' }
  );

  // Zero attempts, ready
  assert.deepEqual(
    formatGlobalRankStatus({ currentGlobalRank: 0, status: 'ready', totalTestsAttempted: 0, isInTopList: false }),
    { valueLabel: '—', captionLabel: 'Unranked', inlineLabel: 'Unranked' }
  );
});

test('AuthModal and PrivacyPolicyPage include truthful Hindi/English public leaderboard disclosures before Google sign-in', () => {
  const authModalSrc = fs.readFileSync(
    path.resolve('src/components/Auth/AuthModal.tsx'),
    'utf8'
  );
  const privacySrc = fs.readFileSync(
    path.resolve('src/components/Pages/PrivacyPolicyPage.tsx'),
    'utf8'
  );

  // AuthModal must show disclosure BEFORE both rendered Google auth buttons
  const disclosureToken = 'Public Leaderboard Disclosure';
  const googleButtonToken = 'onClick={handleGoogleAuth}';
  const loginDisclosureIdx = authModalSrc.indexOf(disclosureToken);
  const loginGoogleIdx = authModalSrc.indexOf(googleButtonToken);
  assert.ok(loginDisclosureIdx > -1 && loginDisclosureIdx < loginGoogleIdx, 'Login disclosure must appear before Continue with Google button');

  const registerDisclosureIdx = authModalSrc.indexOf(disclosureToken, loginGoogleIdx);
  const registerGoogleIdx = authModalSrc.indexOf(googleButtonToken, loginGoogleIdx + 10);
  assert.ok(registerDisclosureIdx > -1 && registerDisclosureIdx < registerGoogleIdx, 'Register disclosure must appear before Continue with Google button');

  // Check required truthful fields in both Hindi and English
  for (const src of [authModalSrc, privacySrc]) {
    assert.match(src, /नाम|Name/i);
    assert.match(src, /अवतार|avatar/i);
    assert.match(src, /प्रयास|attempts/i);
    assert.match(src, /सटीकता|accuracy/i);
    assert.match(src, /अंक|points/i);
    assert.match(src, /रैंक|rank/i);
    assert.match(src, /before login/i);
    assert.match(src, /बिना लॉगिन के भी|लॉगिन करने से पहले भी/);
  }
  assert.match(privacySrc, /Public leaderboard profiles are NOT private/);
  assert.doesNotMatch(authModalSrc, /setActiveSection\('privacy'\)/);
});

test('Phase 40c: 501+ stale high scores after reset still find the single active daily winner in 1 recent probe read', async () => {
  assert.equal(getLeaderboardTimestampField('daily'), 'lastDailyUpdatedAt');
  assert.equal(getLeaderboardTimestampField('weekly'), 'lastWeeklyUpdatedAt');

  const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const dailyResetAt = '2026-12-24T08:00:00.000Z';

  // 550 stale high-scoring rows (well beyond old 15x20 = 300 cap)
  const staleRows: LeaderboardEntryDoc[] = Array.from({ length: 550 }, (_, idx) =>
    makeDoc({
      id: `stale-${idx + 1}`,
      lifetimePoints: 9000 - idx,
      dailyPoints: 5000 - idx,
      lastDailyUpdatedAt: '2026-12-24T07:59:00.000Z'
    })
  );
  const onlyWinner = makeDoc({
    id: 'only-post-reset-winner',
    name: 'Active Winner',
    lifetimePoints: 10,
    dailyPoints: 10,
    lastDailyUpdatedAt: '2026-12-24T09:00:00.000Z'
  });

  const allDocs = [...staleRows, onlyWinner];
  let pointsQueries = 0;
  let recentQueries = 0;
  let docsRead = 0;

  const result = await collectEligiblePeriodEntries<number, number>({
    period: 'daily',
    targetCount: 10,
    pageSize: 20,
    settings: { dailyResetAt },
    nowMs,
    fetchPage: async () => {
      pointsQueries += 1;
      throw new Error('Points pagination should not run when recent probe proves <= 10 active rows.');
    },
    fetchRecentPage: async ({ cutoffIso, pageSize, cursor }) => {
      recentQueries += 1;
      const filtered = allDocs
        .filter(d => (d.lastDailyUpdatedAt || '') >= cutoffIso)
        .sort((a, b) => (b.lastDailyUpdatedAt || '').localeCompare(a.lastDailyUpdatedAt || ''));
      const start = cursor ?? 0;
      const docs = filtered.slice(start, start + pageSize);
      docsRead += docs.length;
      const next = start + docs.length;
      return {
        docs,
        nextCursor: next < filtered.length ? next : null,
        hasMore: next < filtered.length
      };
    }
  });

  assert.equal(result.strategy, 'recent_probe');
  assert.equal(result.complete, true);
  assert.equal(result.exhausted, true);
  assert.equal(pointsQueries, 0);
  assert.equal(recentQueries, 1);
  assert.equal(docsRead, 1);
  assert.deepEqual(
    result.entries.map(e => ({ id: e.studentId, rank: e.rank, points: e.points })),
    [{ id: 'only-post-reset-winner', rank: 1, points: 10 }]
  );
});

test('Phase 40c: busy weekly period with 520 stale high scores switches cleanly to exact recent fallback without truncation', async () => {
  const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const weeklyResetAt = '2026-12-23T00:00:00.000Z';

  // 520 stale pre-reset high-scoring veterans
  const staleRows: LeaderboardEntryDoc[] = Array.from({ length: 520 }, (_, idx) =>
    makeDoc({
      id: `stale-w-${idx + 1}`,
      lifetimePoints: 8000 - idx,
      weeklyPoints: 4000 - idx,
      lastWeeklyUpdatedAt: '2026-12-22T23:59:59.000Z'
    })
  );

  // 15 active post-reset candidates (triggers busy path > 11 probe)
  const activeRows: LeaderboardEntryDoc[] = Array.from({ length: 15 }, (_, idx) =>
    makeDoc({
      id: `active-w-${idx + 1}`,
      lifetimePoints: 100 + idx,
      weeklyPoints: 10 + idx * 10,
      lastWeeklyUpdatedAt: `2026-12-23T${String(10 + Math.floor(idx / 2)).padStart(2, '0')}:${idx % 2 === 0 ? '00' : '30'}:00.000Z`
    })
  );

  const byPoints = [...staleRows, ...activeRows].sort((a, b) => b.weeklyPoints - a.weeklyPoints);
  const byRecent = [...activeRows].sort((a, b) =>
    (b.lastWeeklyUpdatedAt || '').localeCompare(a.lastWeeklyUpdatedAt || '')
  );

  let pointsReads = 0;
  let recentReads = 0;

  const result = await collectEligiblePeriodEntries<number, number>({
    period: 'weekly',
    targetCount: 10,
    pageSize: 20,
    maxPointsPages: 2,
    maxStaleRows: 40,
    settings: { weeklyResetAt },
    nowMs,
    fetchPage: async ({ pageSize, cursor }) => {
      const start = cursor ?? 0;
      const docs = byPoints.slice(start, start + pageSize);
      pointsReads += docs.length;
      const next = start + docs.length;
      return {
        docs,
        nextCursor: next < byPoints.length ? next : null,
        hasMore: next < byPoints.length
      };
    },
    fetchRecentPage: async ({ pageSize, cursor }) => {
      const start = cursor ?? 0;
      const docs = byRecent.slice(start, start + pageSize);
      recentReads += docs.length;
      const next = start + docs.length;
      return {
        docs,
        nextCursor: next < byRecent.length ? next : null,
        hasMore: next < byRecent.length
      };
    }
  });

  assert.equal(result.strategy, 'recent_fallback');
  assert.equal(result.complete, true);
  assert.equal(result.exhausted, true);
  // Bounded points scan stopped at stale budget (40), never scanning 520 stale rows!
  assert.ok(pointsReads <= 40, `Expected bounded points reads <= 40, got ${pointsReads}`);
  // Recent fallback read ONLY the 15 active rows (11 probe + 4 remaining)
  assert.equal(recentReads, 15);
  assert.equal(result.entries.length, 10);
  assert.equal(result.entries[0].studentId, 'active-w-15');
  assert.equal(result.entries[0].points, 150);
  assert.equal(result.entries[0].rank, 1);
  assert.equal(result.entries[9].studentId, 'active-w-6');
  assert.equal(result.entries[9].points, 60);
});

test('Phase 40c: global Top 10 stops at targetCount without chasing ties past #10', async () => {
  const tiedDocs: LeaderboardEntryDoc[] = Array.from({ length: 40 }, (_, idx) =>
    makeDoc({
      id: `tied-${idx + 1}`,
      lifetimePoints: 100,
      testsAttempted: 1
    })
  );

  let fetchCalls = 0;
  const result = await collectEligiblePeriodEntries<number>({
    period: 'global',
    targetCount: 10,
    fetchPage: async ({ pageSize, cursor }) => {
      fetchCalls += 1;
      const start = cursor ?? 0;
      const docs = tiedDocs.slice(start, start + pageSize);
      return {
        docs,
        nextCursor: start + docs.length,
        hasMore: start + docs.length < tiedDocs.length
      };
    }
  });

  assert.equal(result.strategy, 'global_top');
  assert.equal(result.complete, true);
  assert.equal(fetchCalls, 1);
  assert.equal(result.entries.length, 10);
  assert.ok(result.entries.every(e => e.rank === 1));
});

test('Phase 40c: recent fallback explicitly reports complete: false when safety cap is reached', async () => {
  const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const activeRows: LeaderboardEntryDoc[] = Array.from({ length: 60 }, (_, idx) =>
    makeDoc({
      id: `a-${idx + 1}`,
      dailyPoints: idx + 1,
      lastDailyUpdatedAt: '2026-12-24T11:00:00.000Z'
    })
  );
  const staleRows: LeaderboardEntryDoc[] = Array.from({ length: 60 }, (_, idx) =>
    makeDoc({
      id: `s-${idx + 1}`,
      dailyPoints: 5000 - idx,
      lastDailyUpdatedAt: '2026-12-20T00:00:00.000Z'
    })
  );

  const result = await collectEligiblePeriodEntries<number, number>({
    period: 'daily',
    targetCount: 10,
    pageSize: 10,
    maxPointsPages: 1,
    maxStaleRows: 5,
    maxRecentFallbackPages: 1,
    nowMs,
    fetchPage: async ({ pageSize, cursor }) => {
      const start = cursor ?? 0;
      const docs = staleRows.slice(start, start + pageSize);
      return { docs, nextCursor: start + docs.length, hasMore: true };
    },
    fetchRecentPage: async ({ pageSize, cursor }) => {
      const start = cursor ?? 0;
      const docs = activeRows.slice(start, start + pageSize);
      const next = start + docs.length;
      return { docs, nextCursor: next < activeRows.length ? next : null, hasMore: next < activeRows.length };
    }
  });

  assert.equal(result.strategy, 'recent_fallback');
  assert.equal(result.complete, false);
  assert.equal(result.exhausted, false);
});

test('Phase 40c: zero-marks official attempt is globally eligible and ranked consistently (never unranked)', () => {
  assert.equal(isLeaderboardEntryGlobalEligible({ testsAttempted: 1, lifetimePoints: 0 }), true);
  assert.equal(isLeaderboardEntryGlobalEligible({ testsAttempted: 0, lifetimePoints: 10 }), true);
  assert.equal(isLeaderboardEntryGlobalEligible({ testsAttempted: 0, lifetimePoints: 0 }), false);

  const docs: LeaderboardEntryDoc[] = [
    makeDoc({ id: 's-high', lifetimePoints: 100, testsAttempted: 1 }),
    makeDoc({ id: 's-mid', lifetimePoints: 50, testsAttempted: 1 }),
    makeDoc({ id: 's-zero-a', lifetimePoints: 0, testsAttempted: 1, totalCorrect: 0, totalAttemptedQuestions: 5 }),
    makeDoc({ id: 's-zero-b', lifetimePoints: 0, testsAttempted: 1, totalCorrect: 0, totalAttemptedQuestions: 5 }),
    makeDoc({ id: 's-none', lifetimePoints: 0, testsAttempted: 0, totalCorrect: 0, totalAttemptedQuestions: 0 })
  ];

  const ranked = buildRankedPeriodLeaderboard({
    docs,
    period: 'global',
    limitCount: 10
  });

  assert.deepEqual(
    ranked.entries.map(e => ({ id: e.studentId, rank: e.rank, points: e.points })),
    [
      { id: 's-high', rank: 1, points: 100 },
      { id: 's-mid', rank: 2, points: 50 },
      { id: 's-zero-a', rank: 3, points: 0 },
      { id: 's-zero-b', rank: 3, points: 0 }
    ]
  );
  assert.equal(ranked.rankByStudentId['s-none'], undefined);

  // formatGlobalRankStatus shows #3 for zero-marks participant once verified via count(>0)+1
  assert.deepEqual(
    formatGlobalRankStatus({
      currentGlobalRank: 3,
      status: 'ready',
      totalTestsAttempted: 1,
      isInTopList: false
    }),
    { valueLabel: '#3', captionLabel: 'Global standing', inlineLabel: '#3' }
  );

  // productionDataService wiring check: fetchPersonalGlobalRankForUser uses shared eligibility helper
  const dataServiceSrc = fs.readFileSync(path.resolve('src/lib/productionDataService.ts'), 'utf8');
  assert.match(dataServiceSrc, /isLeaderboardEntryGlobalEligible\(/);
  assert.match(dataServiceSrc, /fetchRecentPage:/);
  assert.match(dataServiceSrc, /where\(timestampField, '>=', cutoffIso\)/);
  assert.match(dataServiceSrc, /orderBy\(timestampField, 'desc'\)/);
});

test('Phase 40d: cold /student/rank deep link resolves personal global rank while keeping public leaderboard gated', () => {
  // Public leaderboard MUST remain disabled on /student/rank
  assert.equal(shouldLoadLeaderboardForSection('student-previous-rank'), false);

  // Cold deep link / reload on /student/rank with idle global board -> fetch personal rank
  assert.equal(
    shouldFetchPersonalGlobalRank({
      section: 'student-previous-rank',
      authUid: 'student-1',
      profileUid: 'student-1',
      globalBoardStatus: 'idle',
      isInGlobalTop10: false
    }),
    'fetch'
  );

  // Zero-score official attempt eligibility still matches shared helper
  assert.equal(isLeaderboardEntryGlobalEligible({ testsAttempted: 1, lifetimePoints: 0 }), true);

  // Unauthenticated, mismatched UID, or already known Top 10 -> skip
  assert.equal(
    shouldFetchPersonalGlobalRank({
      section: 'student-previous-rank',
      authUid: null,
      profileUid: 'student-1',
      globalBoardStatus: 'idle',
      isInGlobalTop10: false
    }),
    'skip'
  );
  assert.equal(
    shouldFetchPersonalGlobalRank({
      section: 'student-previous-rank',
      authUid: 'student-1',
      profileUid: 'other-user',
      globalBoardStatus: 'idle',
      isInGlobalTop10: false
    }),
    'skip'
  );
  assert.equal(
    shouldFetchPersonalGlobalRank({
      section: 'student-previous-rank',
      authUid: 'student-1',
      profileUid: 'student-1',
      globalBoardStatus: 'ready',
      isInGlobalTop10: true
    }),
    'skip'
  );

  // Other gated routes stay skipped even when authenticated
  for (const route of ['about', 'contact', 'privacy-policy', 'student-bookmarks', 'student-profile', 'student-practice']) {
    assert.equal(
      shouldFetchPersonalGlobalRank({
        section: route,
        authUid: 'student-1',
        profileUid: 'student-1',
        globalBoardStatus: 'idle',
        isInGlobalTop10: false
      }),
      'skip',
      `Expected route ${route} to stay skipped`
    );
  }

  // Leaderboard routes still wait for global board to be ready
  assert.equal(
    shouldFetchPersonalGlobalRank({
      section: 'student-dashboard',
      authUid: 'student-1',
      profileUid: 'student-1',
      globalBoardStatus: 'idle',
      isInGlobalTop10: false
    }),
    'skip'
  );
  assert.equal(
    shouldFetchPersonalGlobalRank({
      section: 'student-dashboard',
      authUid: 'student-1',
      profileUid: 'student-1',
      globalBoardStatus: 'ready',
      isInGlobalTop10: false
    }),
    'fetch'
  );

  // QuizContext wiring check: uses helper, eligibility check, and epoch cancellation on cleanup
  const ctxSrc = fs.readFileSync(path.resolve('src/context/QuizContext.tsx'), 'utf8');
  assert.match(ctxSrc, /shouldFetchPersonalGlobalRank\(\{/);
  assert.match(ctxSrc, /isLeaderboardEntryGlobalEligible\(\{/);
  assert.match(ctxSrc, /if \(personalRankEpochRef\.current === rankEpoch\) \{\s*personalRankEpochRef\.current \+= 1;\s*\}/);
});

test('Phase 49: Asia/Kolkata calendar boundaries roll daily at 18:30Z, weekly on Monday IST, monthly on 1st IST', () => {
  // 2026-11-30T18:29:59.999Z === 2026-11-30 23:59:59.999 IST (Monday)
  const justBeforeIstMidnight = getIstCalendarPeriodStarts(Date.parse('2026-11-30T18:29:59.999Z'));
  assert.equal(justBeforeIstMidnight.dayKey, '2026-11-30');
  assert.equal(justBeforeIstMidnight.weekKey, '2026-11-30');
  assert.equal(justBeforeIstMidnight.monthKey, '2026-11');

  // 2026-11-30T18:30:00.000Z === 2026-12-01 00:00:00.000 IST (Tuesday, new day + new month, SAME week!)
  const exactIstMidnight = getIstCalendarPeriodStarts(Date.parse('2026-11-30T18:30:00.000Z'));
  assert.equal(exactIstMidnight.dayKey, '2026-12-01');
  assert.equal(exactIstMidnight.weekKey, '2026-11-30');
  assert.equal(exactIstMidnight.monthKey, '2026-12');
  assert.equal(new Date(exactIstMidnight.dayStartMs).toISOString(), '2026-11-30T18:30:00.000Z');
  assert.equal(new Date(exactIstMidnight.monthStartMs).toISOString(), '2026-11-30T18:30:00.000Z');

  // Sunday late night IST (2026-12-06T18:29:59.999Z = Sun 23:59:59.999 IST) belongs to Monday 2026-11-30 week
  const sundayLateIst = getIstCalendarPeriodStarts(Date.parse('2026-12-06T18:29:59.999Z'));
  assert.equal(sundayLateIst.weekKey, '2026-11-30');
  // One millisecond later is Monday 2026-12-07 00:00:00.000 IST -> new week!
  const mondayStartIst = getIstCalendarPeriodStarts(Date.parse('2026-12-06T18:30:00.000Z'));
  assert.equal(mondayStartIst.weekKey, '2026-12-07');

  // Year rollover where Jan 1 is Friday (2027-01-01 IST -> week started Monday 2026-12-28)
  const newYearIst = getIstCalendarPeriodStarts(Date.parse('2026-12-31T18:30:00.000Z'));
  assert.equal(newYearIst.dayKey, '2027-01-01');
  assert.equal(newYearIst.monthKey, '2027-01');
  assert.equal(newYearIst.weekKey, '2026-12-28');

  // Leap year Feb 29 boundary (2024-02-29T18:29:59Z is Feb 29 IST; 18:30:00Z is Mar 1 IST)
  assert.equal(getIstCalendarPeriodStarts(Date.parse('2024-02-29T18:29:59.000Z')).monthKey, '2024-02');
  assert.equal(getIstCalendarPeriodStarts(Date.parse('2024-02-29T18:30:00.000Z')).monthKey, '2024-03');
});

test('Phase 49: monthly reset starts at zero without deleting historical scores, preserves lifetime totals, and ranks ties (1, 1, 3)', () => {
  // Now: 2026-12-02 10:00 IST (month start = 2026-11-30T18:30:00.000Z)
  const nowMs = Date.parse('2026-12-02T04:30:00.000Z');
  const prevMonthIso = '2026-11-30T18:29:59.000Z';
  const curMonthIso = '2026-11-30T18:30:00.000Z';

  const docs: LeaderboardEntryDoc[] = [
    // Legacy doc with NO monthlyPoints / lastMonthlyUpdatedAt (no backfill!)
    makeDoc({
      id: 'legacy-veteran',
      lifetimePoints: 5000,
      dailyPoints: 0,
      weeklyPoints: 0,
      monthlyPoints: undefined,
      lastMonthlyUpdatedAt: undefined,
      testsAttempted: 10
    }),
    // High November score (must be excluded from December monthly board, kept in lifetime!)
    makeDoc({
      id: 'nov-champ',
      lifetimePoints: 2500,
      monthlyPoints: 1200,
      lastMonthlyUpdatedAt: prevMonthIso,
      testsAttempted: 5
    }),
    // December tied winners + third place
    makeDoc({
      id: 'dec-tie-a',
      lifetimePoints: 300,
      monthlyPoints: 150,
      lastMonthlyUpdatedAt: curMonthIso,
      totalCorrect: 10,
      totalAttemptedQuestions: 10
    }),
    makeDoc({
      id: 'dec-tie-b',
      lifetimePoints: 200,
      monthlyPoints: 150,
      lastMonthlyUpdatedAt: '2026-12-01T12:00:00.000Z',
      totalCorrect: 8,
      totalAttemptedQuestions: 10
    }),
    makeDoc({
      id: 'dec-third',
      lifetimePoints: 100,
      monthlyPoints: 90,
      lastMonthlyUpdatedAt: '2026-12-01T15:00:00.000Z'
    })
  ];

  const monthlyRanked = buildRankedPeriodLeaderboard({
    docs,
    period: 'monthly',
    nowMs,
    limitCount: 10
  });
  assert.deepEqual(
    monthlyRanked.entries.map(e => ({ id: e.studentId, rank: e.rank, points: e.points })),
    [
      { id: 'dec-tie-a', rank: 1, points: 150 },
      { id: 'dec-tie-b', rank: 1, points: 150 },
      { id: 'dec-third', rank: 3, points: 90 }
    ]
  );
  assert.equal(monthlyRanked.rankByStudentId['legacy-veteran'], undefined);
  assert.equal(monthlyRanked.rankByStudentId['nov-champ'], undefined);

  // Legacy and prior-month docs still keep their true lifetime ranking!
  const globalRanked = buildRankedPeriodLeaderboard({
    docs,
    period: 'global',
    nowMs,
    limitCount: 10
  });
  assert.deepEqual(
    globalRanked.entries.map(e => ({ id: e.studentId, rank: e.rank, points: e.points })),
    [
      { id: 'legacy-veteran', rank: 1, points: 5000 },
      { id: 'nov-champ', rank: 2, points: 2500 },
      { id: 'dec-tie-a', rank: 3, points: 300 },
      { id: 'dec-tie-b', rank: 4, points: 200 },
      { id: 'dec-third', rank: 5, points: 100 }
    ]
  );

  // Normalization safely yields 0 for stale/missing monthly fields while leaving lifetime intact
  const cutoffs = computeLeaderboardPeriodCutoffs({}, nowMs);
  const legacyNorm = normalizeLeaderboardDocForPeriod(docs[0], cutoffs);
  assert.equal(legacyNorm.monthlyPoints, 0);
  assert.equal(legacyNorm.monthlyEligible, false);
  assert.equal(legacyNorm.globalEligible, true);
  assert.equal(legacyNorm.lifetimePoints, 5000);
});

test('Phase 49: monthly period uses single-field recent_probe and finds current-month winner despite stale high scores', async () => {
  const nowMs = Date.parse('2026-12-02T04:30:00.000Z');
  const staleRows: LeaderboardEntryDoc[] = Array.from({ length: 100 }, (_, idx) =>
    makeDoc({
      id: `nov-${idx + 1}`,
      lifetimePoints: 9000 - idx,
      monthlyPoints: 4000 - idx,
      lastMonthlyUpdatedAt: '2026-11-30T18:29:00.000Z'
    })
  );
  const decWinner = makeDoc({
    id: 'dec-winner',
    lifetimePoints: 60,
    monthlyPoints: 60,
    lastMonthlyUpdatedAt: '2026-12-01T01:00:00.000Z'
  });
  const allDocs = [...staleRows, decWinner];

  const result = await collectEligiblePeriodEntries<number, number>({
    period: 'monthly',
    targetCount: 10,
    nowMs,
    fetchPage: async () => {
      throw new Error('Monthly recent_probe should finish without scanning stale docs.');
    },
    fetchRecentPage: async ({ cutoffIso, pageSize, cursor }) => {
      const filtered = allDocs
        .filter(d => (d.lastMonthlyUpdatedAt || '') >= cutoffIso)
        .sort((a, b) => (b.lastMonthlyUpdatedAt || '').localeCompare(a.lastMonthlyUpdatedAt || ''));
      const start = cursor ?? 0;
      const docs = filtered.slice(start, start + pageSize);
      const next = start + docs.length;
      return { docs, nextCursor: next < filtered.length ? next : null, hasMore: next < filtered.length };
    }
  });

  assert.equal(result.strategy, 'recent_probe');
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.entries.map(e => ({ id: e.studentId, rank: e.rank, points: e.points })),
    [{ id: 'dec-winner', rank: 1, points: 60 }]
  );
});

