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
  assert.equal(largeRes.standing.available, false);
  assert.equal(largeRes.standing.reason, 'cohort_too_large');
  assert.equal(largeRes.standing.rank, null);
  assert.equal(largeRes.standing.percentile, null);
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
