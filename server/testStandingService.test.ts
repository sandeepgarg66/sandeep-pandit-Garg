import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { TestAttempt, UserAccount } from '../src/types/quiz.ts';
import type { ExamStoreAdapter, ExamTransactionContext } from './examEngineService.ts';
import type { VerifiedCallerToken } from './firebaseAdmin.ts';
import { createTestStandingService } from './testStandingService.ts';
import { createApiApp } from './apiApp.ts';
import { buildDeterministicAttemptIdPure } from '../src/lib/testAnswerKeys.ts';

function makeUser(uid: string, accountStatus: 'Active' | 'Suspended' = 'Active'): UserAccount {
  return {
    uid,
    name: `User ${uid}`,
    email: `${uid}@example.com`,
    role: 'student',
    accountStatus,
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

function makeAttempt(
  testId: string,
  studentId: string,
  obtainedMarks: number,
  extra?: Partial<TestAttempt>
): TestAttempt {
  return {
    id: buildDeterministicAttemptIdPure(testId, studentId),
    testId,
    testTitle: 'Hindi Mock Paper',
    category: 'Daily Test',
    subject: 'Hindi',
    studentId,
    studentName: `Private Name ${studentId}`,
    answers: {},
    questionStates: {},
    correctCount: Math.floor(obtainedMarks),
    wrongCount: 0,
    unansweredCount: 0,
    obtainedMarks,
    maxMarks: 10,
    accuracy: obtainedMarks * 10,
    timeTakenSeconds: 120,
    startedAt: '2026-01-01T10:00:00.000Z',
    submittedAt: '2026-01-01T10:02:00.000Z',
    ...extra
  };
}

function makeFakeStore(params: {
  users: Record<string, UserAccount>;
  attempts: TestAttempt[];
  extraRows?: Array<{ studentId: string; obtainedMarks: number; isDemo?: boolean }>;
  onListScores?: (testId: string, maxDocs: number) => void;
  omitListMethod?: boolean;
}): ExamStoreAdapter {
  const attemptsById = new Map<string, TestAttempt>();
  for (const a of params.attempts) {
    attemptsById.set(a.id, a);
  }

  const store: ExamStoreAdapter = {
    mode: 'admin_sdk',
    async runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T> {
      const tx: ExamTransactionContext = {
        getUser: async uid => params.users[uid] ?? null,
        getTest: async () => null,
        getTestAnswerKeys: async () => null,
        getAttemptById: async id => attemptsById.get(id) ?? null,
        findExistingAttemptForStudent: async (testId, uid) =>
          params.attempts.find(a => a.testId === testId && a.studentId === uid) ?? null,
        getExamSession: async () => null,
        getPlatformSettings: async () => null,
        getStudentProfileRaw: async () => null,
        getLeaderboardEntryRaw: async () => null,
        setExamSession: () => {
          throw new Error('Standings must never write examSessions');
        },
        createAttempt: () => {
          throw new Error('Standings must never write testAttempts');
        },
        setStudentProfile: () => {
          throw new Error('Standings must never write studentProfiles');
        },
        setLeaderboardEntry: () => {
          throw new Error('Standings must never write leaderboardEntries');
        }
      };
      return fn(tx);
    }
  };

  if (!params.omitListMethod) {
    store.listAttemptScoresForTest = async (testId, maxDocs) => {
      params.onListScores?.(testId, maxDocs);
      const fromAttempts = params.attempts
        .filter(a => a.testId === testId)
        .map(a => ({
          studentId: a.studentId,
          obtainedMarks: a.obtainedMarks,
          isDemo: a.isDemo === true
        }));
      const merged = params.extraRows ? [...fromAttempts, ...params.extraRows] : fromAttempts;
      return merged.slice(0, maxDocs);
    };
  }

  return store;
}

function makeCaller(uid: string): VerifiedCallerToken {
  return {
    uid,
    email: `${uid}@example.com`,
    emailVerified: true,
    signInProvider: 'google.com'
  };
}

test('existing attempts without rank (10 and 7.5 of 10) compute 1/2 (100%) and 2/2 (50%) with zero peer PII', async () => {
  const service = createTestStandingService();
  const store = makeFakeStore({
    users: {
      'stu-top': makeUser('stu-top'),
      'stu-second': makeUser('stu-second')
    },
    attempts: [
      makeAttempt('paper-1', 'stu-top', 10),
      makeAttempt('paper-1', 'stu-second', 7.5)
    ]
  });

  const topRes = await service.executeGetTestStanding({
    callerToken: makeCaller('stu-top'),
    examStore: store,
    testId: 'paper-1',
    scopeKey: 'sanskar-x-narutoquiz|(default)'
  });

  assert.equal(topRes.success, true);
  assert.equal(topRes.standing.available, true);
  assert.equal(topRes.standing.rank, 1);
  assert.equal(topRes.standing.totalParticipants, 2);
  assert.equal(topRes.standing.percentile, 100);
  assert.equal(topRes.standing.provisional, true);
  const serialized = JSON.stringify(topRes);
  assert.equal(serialized.includes('stu-second'), false);
  assert.equal(serialized.includes('Private Name'), false);

  const secondRes = await service.executeGetTestStanding({
    callerToken: makeCaller('stu-second'),
    examStore: store,
    testId: 'paper-1',
    scopeKey: 'sanskar-x-narutoquiz|(default)'
  });

  assert.equal(secondRes.standing.rank, 2);
  assert.equal(secondRes.standing.totalParticipants, 2);
  assert.equal(secondRes.standing.percentile, 50);
  assert.equal(JSON.stringify(secondRes).includes('stu-top'), false);
});

test('competition ties return 1, 1, 3 and exclude demo attempts', async () => {
  const service = createTestStandingService();
  const store = makeFakeStore({
    users: {
      a: makeUser('a'),
      b: makeUser('b'),
      c: makeUser('c'),
      demoUser: makeUser('demoUser')
    },
    attempts: [
      makeAttempt('tie-test', 'a', 10),
      makeAttempt('tie-test', 'b', 10),
      makeAttempt('tie-test', 'c', 6),
      makeAttempt('tie-test', 'demoUser', 10, { isDemo: true })
    ]
  });

  const resA = await service.executeGetTestStanding({
    callerToken: makeCaller('a'),
    examStore: store,
    testId: 'tie-test',
    scopeKey: 'scope-1'
  });
  const resB = await service.executeGetTestStanding({
    callerToken: makeCaller('b'),
    examStore: store,
    testId: 'tie-test',
    scopeKey: 'scope-1'
  });
  const resC = await service.executeGetTestStanding({
    callerToken: makeCaller('c'),
    examStore: store,
    testId: 'tie-test',
    scopeKey: 'scope-1'
  });

  assert.equal(resA.standing.rank, 1);
  assert.equal(resB.standing.rank, 1);
  assert.equal(resC.standing.rank, 3);
  assert.equal(resC.standing.totalParticipants, 3);
  assert.equal(resC.standing.percentile, 33.3);

  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('demoUser'),
        examStore: store,
        testId: 'tie-test',
        scopeKey: 'scope-1'
      }),
    (err: unknown) => (err as { status?: number }).status === 403
  );
});

test('enforces ownership, suspension, invalid testId, unavailable store, and rate limits', async () => {
  let nowMs = 1_750_000_000_000;
  const service = createTestStandingService({
    now: () => nowMs,
    cacheTtlMs: 60_000,
    rateLimitMaxRequests: 2,
    rateLimitWindowMs: 60_000
  });

  const store = makeFakeStore({
    users: {
      owner: makeUser('owner'),
      outsider: makeUser('outsider'),
      banned: makeUser('banned', 'Suspended')
    },
    attempts: [
      makeAttempt('exam-1', 'owner', 8),
      makeAttempt('exam-1', 'banned', 9)
    ]
  });

  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('owner'),
        examStore: null,
        testId: 'exam-1',
        scopeKey: 's'
      }),
    (err: unknown) => (err as { status?: number }).status === 503
  );

  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('owner'),
        examStore: makeFakeStore({ users: { owner: makeUser('owner') }, attempts: [makeAttempt('exam-1', 'owner', 8)], omitListMethod: true }),
        testId: 'exam-1',
        scopeKey: 's'
      }),
    (err: unknown) => (err as { status?: number }).status === 503
  );

  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('owner'),
        examStore: store,
        testId: '../bad/id',
        scopeKey: 's'
      }),
    (err: unknown) => (err as { status?: number }).status === 400
  );

  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('outsider'),
        examStore: store,
        testId: 'exam-1',
        scopeKey: 's'
      }),
    (err: unknown) => (err as { status?: number }).status === 403
  );

  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('banned'),
        examStore: store,
        testId: 'exam-1',
        scopeKey: 's'
      }),
    (err: unknown) => (err as { status?: number }).status === 403
  );

  nowMs += 61_000;
  await service.executeGetTestStanding({
    callerToken: makeCaller('owner'),
    examStore: store,
    testId: 'exam-1',
    scopeKey: 's'
  });
  await service.executeGetTestStanding({
    callerToken: makeCaller('owner'),
    examStore: store,
    testId: 'exam-1',
    scopeKey: 's'
  });
  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('owner'),
        examStore: store,
        testId: 'exam-1',
        scopeKey: 's'
      }),
    (err: unknown) => (err as { status?: number }).status === 429
  );
});

test('cohort cache reuses reads inside TTL, isolates project scopes, and caps >500 docs safely', async () => {
  let nowMs = 1_750_000_000_000;
  let queryCount = 0;
  const service = createTestStandingService({
    now: () => nowMs,
    cacheTtlMs: 60_000
  });

  const store = makeFakeStore({
    users: { u1: makeUser('u1') },
    attempts: [makeAttempt('cached-test', 'u1', 10)],
    onListScores: () => {
      queryCount += 1;
    }
  });

  await service.executeGetTestStanding({
    callerToken: makeCaller('u1'),
    examStore: store,
    testId: 'cached-test',
    scopeKey: 'spark|(default)'
  });
  await service.executeGetTestStanding({
    callerToken: makeCaller('u1'),
    examStore: store,
    testId: 'cached-test',
    scopeKey: 'spark|(default)'
  });
  assert.equal(queryCount, 1);

  await service.executeGetTestStanding({
    callerToken: makeCaller('u1'),
    examStore: store,
    testId: 'cached-test',
    scopeKey: 'legacy|other-db'
  });
  assert.equal(queryCount, 2);

  nowMs += 61_000;
  await service.executeGetTestStanding({
    callerToken: makeCaller('u1'),
    examStore: store,
    testId: 'cached-test',
    scopeKey: 'spark|(default)'
  });
  assert.equal(queryCount, 3);

  const largeRows = Array.from({ length: 501 }, (_, i) => ({
    studentId: `peer-${i}`,
    obtainedMarks: i % 10
  }));
  const largeStore = makeFakeStore({
    users: { u1: makeUser('u1') },
    attempts: [makeAttempt('huge-test', 'u1', 9)],
    extraRows: largeRows
  });

  const largeRes = await service.executeGetTestStanding({
    callerToken: makeCaller('u1'),
    examStore: largeStore,
    testId: 'huge-test',
    scopeKey: 'spark|(default)'
  });
  assert.equal(largeRes.standing.available, true);
  assert.equal(largeRes.standing.rank, 1);
  assert.equal(largeRes.standing.totalParticipants, 502);
  assert.equal(largeRes.standing.percentile, 100);
});

test('count-based fast path computes exact standing for 1001+ keyed attempts with zero projection scans', async () => {
  let nowMs = 1_750_000_000_000;
  let countCalls = 0;
  let higherCalls = 0;
  let scanCalls = 0;

  // Build 1001 official keyed attempts:
  // 100 @ 10, 200 @ 8, 300 @ 7.5, 401 @ 5
  const attempts: TestAttempt[] = [];
  for (let i = 0; i < 1001; i += 1) {
    const score = i < 100 ? 10 : i < 300 ? 8 : i < 600 ? 7.5 : 5;
    const uid = `k-${i}`;
    attempts.push(
      makeAttempt('fast-1001', uid, score, {
        standingKey: `fast-1001|${String(Math.round(score * 100)).padStart(12, '0')}`
      })
    );
  }

  const users: Record<string, UserAccount> = {
    'k-0': makeUser('k-0'),
    'k-150': makeUser('k-150'),
    'k-400': makeUser('k-400'),
    'k-900': makeUser('k-900')
  };
  const base = makeFakeStore({ users, attempts });
  base.countAttemptsForTest = async () => {
    countCalls += 1;
    return { testTotal: attempts.length, keyedTotal: attempts.length };
  };
  base.countAttemptsStrictlyHigherByStandingKey = async (_testId, callerMarks) => {
    higherCalls += 1;
    return attempts.filter(a => a.obtainedMarks > callerMarks).length;
  };
  base.listAttemptStandingProjectionPage = async () => {
    scanCalls += 1;
    return { rows: [], nextCursor: null, hasMore: false };
  };

  const service = createTestStandingService({ now: () => nowMs, cacheTtlMs: 60_000 });
  const rTop = await service.executeGetTestStanding({
    callerToken: makeCaller('k-0'),
    examStore: base,
    testId: 'fast-1001',
    scopeKey: 'spark|(default)'
  });
  const rMid = await service.executeGetTestStanding({
    callerToken: makeCaller('k-400'),
    examStore: base,
    testId: 'fast-1001',
    scopeKey: 'spark|(default)'
  });

  assert.equal(rTop.standing.rank, 1);
  assert.equal(rTop.standing.totalParticipants, 1001);
  assert.equal(rTop.standing.percentile, 100);
  assert.equal(rMid.standing.rank, 301);
  assert.equal(rMid.standing.totalParticipants, 1001);
  assert.equal(rMid.standing.percentile, 70);
  assert.equal(scanCalls, 0);
  assert.equal(countCalls, 1);
  assert.equal(higherCalls, 2);

  // Add a late joiner scoring 10 and expire count TTL -> rank updates without any scan
  attempts.push(
    makeAttempt('fast-1001', 'k-1001', 10, { standingKey: 'fast-1001|000000001000' })
  );
  nowMs += 61_000;
  const rMidAfter = await service.executeGetTestStanding({
    callerToken: makeCaller('k-400'),
    examStore: base,
    testId: 'fast-1001',
    scopeKey: 'spark|(default)'
  });
  assert.equal(rMidAfter.standing.rank, 302);
  assert.equal(rMidAfter.standing.totalParticipants, 1002);
  assert.equal(scanCalls, 0);
  assert.equal(countCalls, 2);
});

test('mixed legacy paper (2 old + 1000 new) caches ONLY legacy projection, coalesces concurrent reads, and retries transient count races', async () => {
  let nowMs = 1_750_000_000_000;
  let scanPages = 0;
  let countCalls = 0;
  let injectRaceOnce = true;

  const attempts: TestAttempt[] = [
    makeAttempt('mixed-1002', 'legacy-1', 10), // unkeyed
    makeAttempt('mixed-1002', 'legacy-2', 7.5) // unkeyed
  ];
  for (let i = 0; i < 1000; i += 1) {
    const score = i < 100 ? 9 : i < 500 ? 7.5 : 4;
    attempts.push(
      makeAttempt('mixed-1002', `new-${i}`, score, {
        standingKey: `mixed-1002|${String(Math.round(score * 100)).padStart(12, '0')}`
      })
    );
  }

  const users: Record<string, UserAccount> = {
    'legacy-1': makeUser('legacy-1'),
    'legacy-2': makeUser('legacy-2'),
    'new-0': makeUser('new-0'),
    'new-200': makeUser('new-200'),
    'new-700': makeUser('new-700')
  };
  const store = makeFakeStore({ users, attempts });
  store.countAttemptsForTest = async () => {
    countCalls += 1;
    const keyedTotal = attempts.filter(a => typeof a.standingKey === 'string').length;
    if (injectRaceOnce) {
      injectRaceOnce = false;
      // Simulate concurrent write race where keyedTotal temporarily exceeds testTotal
      return { testTotal: keyedTotal - 1, keyedTotal };
    }
    return { testTotal: attempts.length, keyedTotal };
  };
  store.countAttemptsStrictlyHigherByStandingKey = async (_testId, callerMarks) =>
    attempts.filter(a => typeof a.standingKey === 'string' && a.obtainedMarks > callerMarks).length;
  store.listAttemptStandingProjectionPage = async ({ pageSize, cursor }) => {
    scanPages += 1;
    const startIdx = typeof cursor === 'number' ? cursor : 0;
    const slice = attempts.slice(startIdx, startIdx + pageSize);
    const hasMore = startIdx + pageSize < attempts.length;
    return {
      rows: slice.map(a => ({
        docId: a.id,
        studentId: a.studentId,
        obtainedMarks: a.obtainedMarks,
        isDemo: a.isDemo === true,
        standingKey: a.standingKey
      })),
      nextCursor: hasMore ? startIdx + pageSize : null,
      hasMore
    };
  };

  const service = createTestStandingService({
    now: () => nowMs,
    cacheTtlMs: 60_000,
    legacyPageSize: 500
  });

  // Concurrent burst across legacy + keyed callers coalesces legacy scan to a single pass
  const [l1, l2, n0, n200] = await Promise.all([
    service.executeGetTestStanding({
      callerToken: makeCaller('legacy-1'),
      examStore: store,
      testId: 'mixed-1002',
      scopeKey: 'spark|(default)'
    }),
    service.executeGetTestStanding({
      callerToken: makeCaller('legacy-2'),
      examStore: store,
      testId: 'mixed-1002',
      scopeKey: 'spark|(default)'
    }),
    service.executeGetTestStanding({
      callerToken: makeCaller('new-0'),
      examStore: store,
      testId: 'mixed-1002',
      scopeKey: 'spark|(default)'
    }),
    service.executeGetTestStanding({
      callerToken: makeCaller('new-200'),
      examStore: store,
      testId: 'mixed-1002',
      scopeKey: 'spark|(default)'
    })
  ]);

  assert.equal(l1.standing.rank, 1);
  assert.equal(l1.standing.totalParticipants, 1002);
  assert.equal(n0.standing.rank, 2); // behind legacy-1 (10)
  assert.equal(l2.standing.rank, 102); // behind legacy-1 (10) + 100 new @ 9
  assert.equal(n200.standing.rank, 102); // tied with legacy-2 at 7.5
  const pagesAfterFirstLoad = scanPages;
  assert.equal(pagesAfterFirstLoad, 3); // ceil(1002 / 500)

  // Add a NEW keyed attempt (#1003) and expire 60s count TTL -> legacyCount stays 2, ZERO rescan!
  attempts.push(
    makeAttempt('mixed-1002', 'new-1000', 10, { standingKey: 'mixed-1002|000000001000' })
  );
  nowMs += 61_000;
  const l2After = await service.executeGetTestStanding({
    callerToken: makeCaller('legacy-2'),
    examStore: store,
    testId: 'mixed-1002',
    scopeKey: 'spark|(default)'
  });
  assert.equal(l2After.standing.rank, 103);
  assert.equal(l2After.standing.totalParticipants, 1003);
  assert.equal(scanPages, pagesAfterFirstLoad);
  assert.ok(countCalls >= 3);
});

test('persistent count inconsistency fails safely with HTTP 503 and anomaly triggers exact deduped scan', async () => {
  const attempts = [
    makeAttempt('broken-counts', 'u1', 10, { standingKey: 'broken-counts|000000001000' })
  ];
  const brokenStore = makeFakeStore({ users: { u1: makeUser('u1') }, attempts });
  brokenStore.countAttemptsForTest = async () => ({ testTotal: 0, keyedTotal: 5 });
  brokenStore.countAttemptsStrictlyHigherByStandingKey = async () => 0;

  const service = createTestStandingService();
  await assert.rejects(
    () =>
      service.executeGetTestStanding({
        callerToken: makeCaller('u1'),
        examStore: brokenStore,
        testId: 'broken-counts',
        scopeKey: 'spark|(default)'
      }),
    (err: unknown) => (err as { status?: number }).status === 503
  );

  // Anomaly: demo doc carrying a standingKey + legacy unkeyed doc
  const anomalyAttempts: TestAttempt[] = [
    makeAttempt('anom-1', 'real-1', 8),
    makeAttempt('anom-1', 'real-2', 6, { standingKey: 'anom-1|000000000600' }),
    makeAttempt('anom-1', 'demo-bad', 10, { isDemo: true, standingKey: 'anom-1|000000001000' })
  ];
  const anomStore = makeFakeStore({
    users: { 'real-1': makeUser('real-1'), 'real-2': makeUser('real-2') },
    attempts: anomalyAttempts
  });
  anomStore.countAttemptsForTest = async () => ({ testTotal: 3, keyedTotal: 2 });
  anomStore.countAttemptsStrictlyHigherByStandingKey = async () => 1;
  anomStore.listAttemptStandingProjectionPage = async () => ({
    rows: anomalyAttempts.map(a => ({
      docId: a.id,
      studentId: a.studentId,
      obtainedMarks: a.obtainedMarks,
      isDemo: a.isDemo === true,
      standingKey: a.standingKey
    })),
    nextCursor: null,
    hasMore: false
  });

  const anomRes = await service.executeGetTestStanding({
    callerToken: makeCaller('real-1'),
    examStore: anomStore,
    testId: 'anom-1',
    scopeKey: 'spark|(default)'
  });
  assert.equal(anomRes.standing.rank, 1);
  assert.equal(anomRes.standing.totalParticipants, 2); // demo excluded
  assert.equal(anomRes.standing.percentile, 100);
});

test('GET /api/exams/:testId/standing enforces auth and ownership over HTTP with zero peer PII', async () => {
  const store = makeFakeStore({
    users: {
      'owner-1': makeUser('owner-1'),
      'peer-2': makeUser('peer-2'),
      'stranger-3': makeUser('stranger-3')
    },
    attempts: [
      makeAttempt('http-exam', 'owner-1', 10),
      makeAttempt('http-exam', 'peer-2', 7.5)
    ]
  });

  const app = createApiApp({
    verifyIdToken: async token => {
      if (token === 'tok-owner') return makeCaller('owner-1');
      if (token === 'tok-peer') return makeCaller('peer-2');
      if (token === 'tok-stranger') return makeCaller('stranger-3');
      throw new Error('Invalid token');
    },
    createRoleStore: async () => ({} as never),
    createExamStore: async () => store,
    isAdminSdkConfigured: async () => true
  });

  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const unauthRes = await fetch(`${baseUrl}/api/exams/http-exam/standing`);
    assert.equal(unauthRes.status, 401);

    const strangerRes = await fetch(`${baseUrl}/api/exams/http-exam/standing`, {
      headers: { Authorization: 'Bearer tok-stranger' }
    });
    assert.equal(strangerRes.status, 403);

    const ownerRes = await fetch(`${baseUrl}/api/exams/http-exam/standing`, {
      headers: { Authorization: 'Bearer tok-owner' }
    });
    assert.equal(ownerRes.status, 200);
    const ownerJson = (await ownerRes.json()) as {
      success: boolean;
      standing: { rank: number; totalParticipants: number; percentile: number; provisional: boolean };
    };
    assert.equal(ownerJson.success, true);
    assert.equal(ownerJson.standing.rank, 1);
    assert.equal(ownerJson.standing.totalParticipants, 2);
    assert.equal(ownerJson.standing.percentile, 100);
    assert.equal(ownerJson.standing.provisional, true);
    assert.equal(JSON.stringify(ownerJson).includes('peer-2'), false);
    assert.equal(JSON.stringify(ownerJson).includes('Private Name'), false);

    const peerRes = await fetch(`${baseUrl}/api/exams/http-exam/standing`, {
      headers: { Authorization: 'Bearer tok-peer' }
    });
    assert.equal(peerRes.status, 200);
    const peerJson = (await peerRes.json()) as {
      standing: { rank: number; totalParticipants: number; percentile: number };
    };
    assert.equal(peerJson.standing.rank, 2);
    assert.equal(peerJson.standing.totalParticipants, 2);
    assert.equal(peerJson.standing.percentile, 50);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('Phase 51: executeGetTestStandingsPage enforces auth scope, isolates tests, preserves zeros, paginates, and exposes zero PII', async () => {
  const service = createTestStandingService({ now: () => 1_700_000_000_000 });
  const store = makeFakeStore({
    users: {
      s1: makeUser('s1'),
      s2: makeUser('s2'),
      s3: makeUser('s3'),
      s4: makeUser('s4'),
      suspended: makeUser('suspended', 'Suspended'),
      bystander: makeUser('bystander')
    },
    attempts: [
      makeAttempt('test_a', 's1', 3.67, { maxMarks: 5 }),
      makeAttempt('test_a', 's2', 3.67, { maxMarks: 5 }),
      makeAttempt('test_a', 's3', 2, { maxMarks: 5 }),
      makeAttempt('test_a', 's4', 0, { maxMarks: 5 }),
      makeAttempt('test_a', 'suspended', 5, { maxMarks: 5 }),
      makeAttempt('test_b', 'bystander', 5, { maxMarks: 5 })
    ]
  });

  // Add defense-in-depth poisoned standingKey from test_b to test_a list results
  const origList = store.listAttemptScoresForTest!;
  store.listAttemptScoresForTest = async (testId, maxDocs) => {
    const base = await origList(testId, maxDocs);
    return [
      ...base,
      { studentId: 'poisoned_other_test', obtainedMarks: 5, standingKey: 'test_b|000000000500' },
      { studentId: 'demo_row', obtainedMarks: 5, isDemo: true }
    ];
  };

  await assert.rejects(
    () =>
      service.executeGetTestStandingsPage({
        callerToken: makeCaller('bystander'),
        examStore: store,
        testId: 'test_a',
        scopeKey: 'proj|db'
      }),
    (err: unknown) => (err as { status?: number }).status === 403
  );

  await assert.rejects(
    () =>
      service.executeGetTestStandingsPage({
        callerToken: makeCaller('suspended'),
        examStore: store,
        testId: 'test_a',
        scopeKey: 'proj|db'
      }),
    (err: unknown) => (err as { status?: number }).status === 403
  );

  const page1 = await service.executeGetTestStandingsPage({
    callerToken: makeCaller('s4'),
    examStore: store,
    testId: 'test_a',
    scopeKey: 'proj|db',
    page: 1,
    pageSize: 2
  });
  assert.equal(page1.standings.displayMode, 'anonymous');
  assert.equal(page1.standings.totalParticipants, 5); // s1, s2, s3, s4, suspended (demo & test_b poisoned excluded)
  assert.equal(page1.standings.totalPages, 3);
  assert.equal(page1.standings.entries.length, 2);
  assert.equal(page1.standings.entries[0].rank, 1);
  assert.equal(page1.standings.entries[0].obtainedMarks, 5);
  assert.equal(page1.standings.entries[1].rank, 2);
  assert.equal(page1.standings.entries[1].obtainedMarks, 3.67);

  const page3 = await service.executeGetTestStandingsPage({
    callerToken: makeCaller('s4'),
    examStore: store,
    testId: 'test_a',
    scopeKey: 'proj|db',
    page: 3,
    pageSize: 2
  });
  assert.equal(page3.standings.entries.length, 1);
  assert.equal(page3.standings.entries[0].isSelf, true);
  assert.equal(page3.standings.entries[0].label, 'You');
  assert.equal(page3.standings.entries[0].obtainedMarks, 0);
  assert.equal(page3.standings.entries[0].scorePercentage, 0);
  assert.equal(page3.standings.entries[0].rank, 5);

  const rawJson = JSON.stringify({ page1, page3 });
  for (const secret of ['s1', 's2', 's3', 'example.com', 'Private Name', 'poisoned_other_test', 'demo_row', 'test_b', 'att_']) {
    assert.equal(rawJson.includes(secret), false, `Must not leak "${secret}" in standings payload`);
  }
});

test('Phase 51: GET /api/exams/:testId/standings enforces 401/403 and returns anonymous page', async () => {
  const store = makeFakeStore({
    users: {
      owner: makeUser('owner'),
      peer: makeUser('peer'),
      stranger: makeUser('stranger')
    },
    attempts: [
      makeAttempt('http-p51', 'owner', 3.67, { maxMarks: 5 }),
      makeAttempt('http-p51', 'peer', 0, { maxMarks: 5 })
    ]
  });

  const app = createApiApp({
    verifyIdToken: async tok => {
      if (tok === 'tok-owner') return makeCaller('owner');
      if (tok === 'tok-peer') return makeCaller('peer');
      if (tok === 'tok-stranger') return makeCaller('stranger');
      throw new Error('bad token');
    },
    createRoleStore: async () => ({} as never),
    createExamStore: async () => store,
    isAdminSdkConfigured: () => true
  });

  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const unauth = await fetch(`${baseUrl}/api/exams/http-p51/standings`);
    assert.equal(unauth.status, 401);

    const stranger = await fetch(`${baseUrl}/api/exams/http-p51/standings`, {
      headers: { Authorization: 'Bearer tok-stranger' }
    });
    assert.equal(stranger.status, 403);

    const res = await fetch(`${baseUrl}/api/exams/http-p51/standings?page=1&pageSize=10`, {
      headers: { Authorization: 'Bearer tok-owner' }
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      success: boolean;
      standings: {
        testId: string;
        displayMode: string;
        totalParticipants: number;
        entries: Array<{ rank: number; label: string; obtainedMarks: number; maxMarks: number; scorePercentage: number | null; isSelf: boolean }>;
      };
    };
    assert.equal(json.success, true);
    assert.equal(json.standings.testId, 'http-p51');
    assert.equal(json.standings.displayMode, 'anonymous');
    assert.equal(json.standings.totalParticipants, 2);
    assert.equal(json.standings.entries[0].isSelf, true);
    assert.equal(json.standings.entries[0].label, 'You');
    assert.equal(json.standings.entries[0].scorePercentage, 73.4);
    assert.equal(json.standings.entries[1].obtainedMarks, 0);
    assert.equal(json.standings.entries[1].scorePercentage, 0);
    assert.equal(JSON.stringify(json).includes('Private Name'), false);
    assert.equal(JSON.stringify(json).includes('peer'), false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('Phase 52: simultaneous identical cohort cache misses coalesce by scope+testId', async () => {
  const service = createTestStandingService({ now: () => 1_700_000_000_000, cacheTtlMs: 60_000 });
  const store = makeFakeStore({
    users: {
      s1: makeUser('s1'),
      s2: makeUser('s2'),
      s3: makeUser('s3')
    },
    attempts: [
      makeAttempt('test_coalesce', 's1', 9, { maxMarks: 10 }),
      makeAttempt('test_coalesce', 's2', 7, { maxMarks: 10 }),
      makeAttempt('test_coalesce', 's3', 5, { maxMarks: 10 })
    ]
  });

  let scanCalls = 0;
  let releaseScan!: () => void;
  const gate = new Promise<void>(resolve => {
    releaseScan = resolve;
  });

  const origList = store.listAttemptScoresForTest!;
  store.listAttemptScoresForTest = async (testId, maxDocs) => {
    scanCalls += 1;
    await gate;
    return origList(testId, maxDocs);
  };

  // Start 3 simultaneous requests for the exact same scope+testId
  const p1 = service.executeGetTestStandingsPage({
    callerToken: makeCaller('s1'),
    examStore: store,
    testId: 'test_coalesce',
    scopeKey: 'proj|dbA'
  });
  const p2 = service.executeGetTestStandingsPage({
    callerToken: makeCaller('s2'),
    examStore: store,
    testId: 'test_coalesce',
    scopeKey: 'proj|dbA'
  });
  const p3 = service.executeGetTestStanding({
    callerToken: makeCaller('s3'),
    examStore: store,
    testId: 'test_coalesce',
    scopeKey: 'proj|dbA'
  });

  // Give microtasks a chance to enter loadDedupedScoresForTest
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(scanCalls, 1, 'Expected simultaneous misses to share a single cohort scan');

  releaseScan();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(scanCalls, 1);
  assert.equal(r1.standings.totalParticipants, 3);
  assert.equal(r1.standings.entries[0].isSelf, true);
  assert.equal(r2.standings.entries[1].isSelf, true);
  assert.equal(r3.standing.rank, 3);

  // Subsequent request within TTL uses cached cohort with zero extra scans
  const cachedRes = await service.executeGetTestStandingsPage({
    callerToken: makeCaller('s1'),
    examStore: store,
    testId: 'test_coalesce',
    scopeKey: 'proj|dbA'
  });
  assert.equal(scanCalls, 1);
  assert.equal(cachedRes.standings.totalParticipants, 3);

  // Different scope misses independently and performs its own scan
  await service.executeGetTestStandingsPage({
    callerToken: makeCaller('s1'),
    examStore: store,
    testId: 'test_coalesce',
    scopeKey: 'proj|dbB'
  });
  assert.equal(scanCalls, 2);
});

test('Phase 52: failed cohort scan cleans up in-flight entry so subsequent retry runs fresh', async () => {
  const service = createTestStandingService({ now: () => 1_700_000_000_000 });
  const store = makeFakeStore({
    users: {
      s1: makeUser('s1'),
      s2: makeUser('s2')
    },
    attempts: [
      makeAttempt('test_retry', 's1', 8, { maxMarks: 10 }),
      makeAttempt('test_retry', 's2', 6, { maxMarks: 10 })
    ]
  });

  let attempts = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => {
    releaseFirst = resolve;
  });

  const origList = store.listAttemptScoresForTest!;
  store.listAttemptScoresForTest = async (testId, maxDocs) => {
    attempts += 1;
    if (attempts === 1) {
      await firstGate;
      throw new Error('temporary read failure');
    }
    return origList(testId, maxDocs);
  };

  const p1 = service.executeGetTestStandingsPage({
    callerToken: makeCaller('s1'),
    examStore: store,
    testId: 'test_retry',
    scopeKey: 'proj|db'
  });
  const p2 = service.executeGetTestStandingsPage({
    callerToken: makeCaller('s2'),
    examStore: store,
    testId: 'test_retry',
    scopeKey: 'proj|db'
  });

  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(attempts, 1);

  releaseFirst();
  await assert.rejects(() => p1, /temporary read failure/);
  await assert.rejects(() => p2, /temporary read failure/);

  // Retry must NOT return stale rejected promise and must succeed with a fresh scan
  const retryRes = await service.executeGetTestStandingsPage({
    callerToken: makeCaller('s1'),
    examStore: store,
    testId: 'test_retry',
    scopeKey: 'proj|db'
  });
  assert.equal(attempts, 2);
  assert.equal(retryRes.standings.totalParticipants, 2);
  assert.equal(retryRes.standings.entries[0].rank, 1);
});

test('Phase 52: hitting maxScanPages with hasMore=true fails closed with 503 and caches nothing', async () => {
  const service = createTestStandingService({
    now: () => 1_700_000_000_000,
    legacyPageSize: 1,
    maxScanPages: 2
  });
  const store = makeFakeStore({
    users: {
      s1: makeUser('s1')
    },
    attempts: [
      makeAttempt('test_overflow', 's1', 8, { maxMarks: 10 })
    ],
    omitListMethod: true
  });

  let pageCalls = 0;
  let alwaysOverflow = true;
  store.listAttemptStandingProjectionPage = async params => {
    pageCalls += 1;
    assert.equal('startAfterCursor' in params, false, 'Must use cursor param matching ExamStoreAdapter');
    if (alwaysOverflow) {
      return {
        rows: [{ docId: `doc_${pageCalls}`, studentId: `stu_${pageCalls}`, obtainedMarks: 10 - (pageCalls % 5) }],
        hasMore: true,
        nextCursor: `cur_${pageCalls}`
      };
    }
    return {
      rows: [{ docId: `doc_${pageCalls}`, studentId: 's1', obtainedMarks: 8 }],
      hasMore: false,
      nextCursor: null
    };
  };

  await assert.rejects(
    () =>
      service.executeGetTestStandingsPage({
        callerToken: makeCaller('s1'),
        examStore: store,
        testId: 'test_overflow',
        scopeKey: 'proj|db'
      }),
    (err: unknown) => (err as { status?: number }).status === 503
  );
  assert.equal(pageCalls, 2);

  // Follow-up request must trigger a fresh scan (nothing partial was cached)
  await assert.rejects(
    () =>
      service.executeGetTestStandingsPage({
        callerToken: makeCaller('s1'),
        examStore: store,
        testId: 'test_overflow',
        scopeKey: 'proj|db'
      }),
    (err: unknown) => (err as { status?: number }).status === 503
  );
  assert.equal(pageCalls, 4);

  // Once pagination terminates cleanly within guard, fresh retry succeeds
  alwaysOverflow = false;
  const recovered = await service.executeGetTestStandingsPage({
    callerToken: makeCaller('s1'),
    examStore: store,
    testId: 'test_overflow',
    scopeKey: 'proj|db'
  });
  assert.equal(pageCalls, 5);
  assert.equal(recovered.standings.totalParticipants, 1);
  assert.equal(recovered.standings.entries[0].isSelf, true);
});


