import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildStandingKey,
  buildStandingKeyPrefixRange,
  buildStandingKeyStrictlyHigherRange,
  computeStandingFromCounts,
  computeStandingFromDedupedScores,
  createEmptyStandingCache,
  deduplicateOfficialAttemptScores,
  formatStandingPercentile,
  marksToStandingCents,
  parseStandingKeyForTest,
  resolveVisibleStandingsForOwner,
  shouldCommitStandingResponse
} from './testStanding.ts';

test('existing 10 and 7.5 out of 10 yield ranks 1/2 (100%) and 2/2 (50%)', () => {
  const deduped = deduplicateOfficialAttemptScores([
    { studentId: 'stu-a', obtainedMarks: 10 },
    { studentId: 'stu-b', obtainedMarks: 7.5 }
  ]);

  const standingA = computeStandingFromDedupedScores({
    scoreByStudent: deduped,
    callerUid: 'stu-a',
    callerObtainedMarks: 10
  });
  assert.deepEqual(standingA, {
    rank: 1,
    totalParticipants: 2,
    percentile: 100,
    obtainedMarks: 10
  });
  assert.equal(formatStandingPercentile(standingA.percentile), '100%');

  const standingB = computeStandingFromDedupedScores({
    scoreByStudent: deduped,
    callerUid: 'stu-b',
    callerObtainedMarks: 7.5
  });
  assert.deepEqual(standingB, {
    rank: 2,
    totalParticipants: 2,
    percentile: 50,
    obtainedMarks: 7.5
  });
  assert.equal(formatStandingPercentile(standingB.percentile), '50%');
});

test('competition ranking handles ties as 1, 1, 3 with inclusive percentile', () => {
  const deduped = deduplicateOfficialAttemptScores([
    { studentId: 's1', obtainedMarks: 10 },
    { studentId: 's2', obtainedMarks: 10 },
    { studentId: 's3', obtainedMarks: 6 }
  ]);

  const r1 = computeStandingFromDedupedScores({
    scoreByStudent: deduped,
    callerUid: 's1',
    callerObtainedMarks: 10
  });
  const r2 = computeStandingFromDedupedScores({
    scoreByStudent: deduped,
    callerUid: 's2',
    callerObtainedMarks: 10
  });
  const r3 = computeStandingFromDedupedScores({
    scoreByStudent: deduped,
    callerUid: 's3',
    callerObtainedMarks: 6
  });

  assert.equal(r1.rank, 1);
  assert.equal(r2.rank, 1);
  assert.equal(r3.rank, 3);
  assert.equal(r1.percentile, 100);
  assert.equal(r2.percentile, 100);
  assert.equal(r3.percentile, 33.3);
});

test('deduplication excludes demo, invalid, negative, and duplicate rows', () => {
  const deduped = deduplicateOfficialAttemptScores([
    { studentId: 's1', obtainedMarks: 6 },
    { studentId: 's1', obtainedMarks: 8 },
    { studentId: 'demo-u', obtainedMarks: 10, isDemo: true },
    { studentId: '', obtainedMarks: 9 },
    { studentId: 'bad-neg', obtainedMarks: -2 },
    { studentId: 'bad-nan', obtainedMarks: Number.NaN }
  ]);

  assert.equal(deduped.size, 1);
  assert.equal(deduped.get('s1'), 8);
});

test('standingKey encodes fixed-width cents, sorts lexicographically, and isolates test prefixes', () => {
  const k0 = buildStandingKey('paper-1', 0);
  const k750 = buildStandingKey('paper-1', 7.5);
  const k755 = buildStandingKey('paper-1', 7.55);
  const k10 = buildStandingKey('paper-1', 10);
  const k100 = buildStandingKey('paper-1', 100);

  assert.equal(k0, 'paper-1|000000000000');
  assert.equal(k750, 'paper-1|000000000750');
  assert.equal(k755, 'paper-1|000000000755');
  assert.equal(k10, 'paper-1|000000001000');
  assert.equal(k100, 'paper-1|000000010000');

  assert.ok(k0! < k750! && k750! < k755! && k755! < k10! && k10! < k100!);
  assert.equal(buildStandingKey('paper-1', -0.5), null);
  assert.equal(buildStandingKey('paper-1', Number.NaN), null);
  assert.equal(buildStandingKey('paper-1', Number.POSITIVE_INFINITY), null);
  assert.equal(buildStandingKey('bad|id', 10), null);
  assert.equal(buildStandingKey('../evil', 10), null);
  assert.equal(marksToStandingCents(7.504), 750);
  assert.equal(marksToStandingCents(7.506), 751);

  const range = buildStandingKeyPrefixRange('paper-1')!;
  const higher = buildStandingKeyStrictlyHigherRange('paper-1', 7.5)!;
  assert.equal(higher.after, 'paper-1|000000000750');
  assert.equal(higher.end, range.end);

  const inRange = (k: string) => k >= range.start && k < range.end;
  assert.equal(inRange(k0!), true);
  assert.equal(inRange(k100!), true);
  assert.equal(inRange(buildStandingKey('paper-10', 10)!), false);
  assert.equal(inRange(buildStandingKey('paper-1_extra', 10)!), false);
  assert.equal(inRange(buildStandingKey('paper-1-extra', 10)!), false);
  assert.equal(inRange(buildStandingKey('paper-1z', 10)!), false);
  assert.equal(inRange(buildStandingKey('paper', 10)!), false);

  assert.equal(parseStandingKeyForTest(k750, 'paper-1'), 750);
  assert.equal(parseStandingKeyForTest(k750, 'paper-2'), null);
  assert.equal(parseStandingKeyForTest('paper-1|123', 'paper-1'), null);
  assert.equal(parseStandingKeyForTest('paper-1|00000000075a', 'paper-1'), null);

  const large = computeStandingFromCounts({
    totalParticipants: 1001,
    strictlyHigher: 10,
    callerObtainedMarks: 9
  });
  assert.equal(large.rank, 11);
  assert.equal(large.totalParticipants, 1001);
  assert.equal(large.percentile, 99);
});

test('owner-scoped standing cache prevents cross-account and stale response leaks', () => {
  const cache = {
    ownerKey: 'stu-a',
    byTestId: {
      t1: {
        status: 'ready' as const,
        standing: {
          testId: 't1',
          available: true,
          rank: 1,
          totalParticipants: 2,
          percentile: 100,
          obtainedMarks: 10,
          maxMarks: 10,
          provisional: true as const,
          computedAt: '2026-01-01T00:00:00.000Z'
        }
      }
    }
  };

  assert.deepEqual(resolveVisibleStandingsForOwner(cache, 'stu-b', new Set(['t1'])), {});
  assert.deepEqual(resolveVisibleStandingsForOwner(cache, null, new Set(['t1'])), {});
  assert.deepEqual(
    resolveVisibleStandingsForOwner(createEmptyStandingCache('stu-a'), 'stu-a', new Set(['t1'])),
    {}
  );
  assert.equal(
    Boolean(resolveVisibleStandingsForOwner(cache, 'stu-a', new Set(['t1'])).t1),
    true
  );

  assert.equal(
    shouldCommitStandingResponse({
      requestEpoch: 1,
      activeEpoch: 2,
      requestOwnerKey: 'stu-a',
      activeOwnerKey: 'stu-a',
      testId: 't1',
      allowedTestIds: new Set(['t1'])
    }),
    false
  );
  assert.equal(
    shouldCommitStandingResponse({
      requestEpoch: 2,
      activeEpoch: 2,
      requestOwnerKey: 'stu-a',
      activeOwnerKey: 'stu-b',
      testId: 't1',
      allowedTestIds: new Set(['t1'])
    }),
    false
  );
  assert.equal(
    shouldCommitStandingResponse({
      requestEpoch: 2,
      activeEpoch: 2,
      requestOwnerKey: 'stu-a',
      activeOwnerKey: 'stu-a',
      testId: 't1',
      allowedTestIds: new Set(['t1'])
    }),
    true
  );
});

test('Phase 38/40 layout keeps mobile fixes and removes all 500-attempt cap notices', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const studentLayoutSrc = fs.readFileSync(
    path.join(root, 'src/components/StudentPanel/StudentLayout.tsx'),
    'utf8'
  );
  const leaderboardSrc = fs.readFileSync(
    path.join(root, 'src/components/LeaderboardSection.tsx'),
    'utf8'
  );
  const previousRankSrc = fs.readFileSync(
    path.join(root, 'src/components/StudentPanel/StudentPreviousRank.tsx'),
    'utf8'
  );
  const testStandingSrc = fs.readFileSync(
    path.join(root, 'src/lib/testStanding.ts'),
    'utf8'
  );
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');

  assert.equal(studentLayoutSrc.includes('sticky top-14'), false);
  assert.equal(studentLayoutSrc.includes('overflow-x-hidden'), false);
  assert.ok(studentLayoutSrc.includes('overflow-x-clip'));
  assert.equal(
    /<main[^>]*overflow-y-auto/.test(studentLayoutSrc),
    false
  );
  assert.ok(appSrc.includes('<LeaderboardSection embedded />'));
  assert.ok(leaderboardSrc.includes('role="tablist"'));
  assert.ok(previousRankSrc.includes('अस्थायी लाइव रैंक'));
  assert.ok(previousRankSrc.includes('Retry / पुनः प्रयास करें'));
  assert.equal(previousRankSrc.includes('— (Pending)'), false);
  assert.equal(previousRankSrc.includes('सीमा (500)'), false);
  assert.equal(previousRankSrc.includes('Cap reached'), false);
  assert.equal(previousRankSrc.includes('cohort_too_large'), false);
  assert.equal(testStandingSrc.includes('MAX_STANDINGS_SCAN_DOCS'), false);
  assert.equal(testStandingSrc.includes('cohort_too_large'), false);
});
