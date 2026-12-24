import crypto from 'node:crypto';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';
import type { TestAttempt, UserAccount } from '../src/types/quiz.ts';
import { buildDeterministicAttemptIdPure } from '../src/lib/testAnswerKeys.ts';
import { buildStandingKey } from '../src/lib/testStanding.ts';
import type { ExamStoreAdapter } from './examEngineService.ts';
import { createAdminExamStoreForDb, type VerifiedCallerToken } from './firebaseAdmin.ts';
import { createTestStandingService } from './testStandingService.ts';

const REQUIRED_EMULATOR_HOST = '127.0.0.1:18758';
const PROJECT_ID = 'demo-sanskar-large-standing';
const ADMIN_APP_NAME = 'large-standing-emulator-admin';
const STANDING_SCOPE_KEY = `${PROJECT_ID}|(default)`;
const WRITE_BATCH_SIZE = 450;

function assertStrictIsolatedEmulator(): string {
  assert.match(
    PROJECT_ID,
    /^demo-[a-z0-9-]+$/,
    'Large standing emulator test must use a hardcoded demo-* project ID.'
  );
  const actual = process.env.FIRESTORE_EMULATOR_HOST;
  assert.equal(
    actual,
    REQUIRED_EMULATOR_HOST,
    `FIRESTORE_EMULATOR_HOST must be set explicitly to ${REQUIRED_EMULATOR_HOST}. Refusing to run.`
  );
  return PROJECT_ID;
}

function makeRunId(): string {
  return crypto.randomBytes(6).toString('hex');
}

function makeUser(uid: string): UserAccount {
  return {
    uid,
    id: uid,
    name: `Synthetic ${uid}`,
    displayName: `Synthetic ${uid}`,
    email: `${uid}@example.com`,
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

function makeCaller(uid: string): VerifiedCallerToken {
  return {
    uid,
    email: `${uid}@example.com`,
    emailVerified: true,
    name: `Synthetic ${uid}`,
    claims: {}
  };
}

function makeAttemptDoc(
  testId: string,
  studentId: string,
  obtainedMarks: number,
  options?: { withStandingKey?: boolean; isDemo?: boolean; standingKeyOverride?: string }
): TestAttempt {
  const attempt: TestAttempt = {
    id: buildDeterministicAttemptIdPure(testId, studentId),
    testId,
    testTitle: `Synthetic Standing Paper ${testId}`,
    category: 'Mock Test',
    subject: 'Mathematics',
    studentId,
    studentName: `Private Name ${studentId}`,
    answers: {},
    questionStates: {},
    correctCount: Math.floor(obtainedMarks / 2),
    wrongCount: 0,
    unansweredCount: 0,
    obtainedMarks,
    maxMarks: 10,
    accuracy: obtainedMarks * 10,
    timeTakenSeconds: 180,
    startedAt: '2026-01-01T10:00:00.000Z',
    submittedAt: '2026-01-01T10:03:00.000Z',
    ...(options?.isDemo ? { isDemo: true } : {})
  };

  if (options?.standingKeyOverride) {
    attempt.standingKey = options.standingKeyOverride;
  } else if (options?.withStandingKey) {
    const key = buildStandingKey(testId, obtainedMarks);
    if (key) attempt.standingKey = key;
  }

  return attempt;
}

async function writeAttemptsInBatches(
  db: AdminFirestore,
  attempts: ReadonlyArray<TestAttempt>
): Promise<void> {
  for (let i = 0; i < attempts.length; i += WRITE_BATCH_SIZE) {
    const slice = attempts.slice(i, i + WRITE_BATCH_SIZE);
    const batch = db.batch();
    for (const attempt of slice) {
      batch.set(db.collection('testAttempts').doc(attempt.id), attempt);
    }
    await batch.commit();
  }
}

function spyOnExamStore(inner: ExamStoreAdapter): {
  store: ExamStoreAdapter;
  stats: {
    countCalls: number;
    higherCalls: number;
    projectionPageCalls: number;
    legacyListCalls: number;
  };
  reset(): void;
} {
  const stats = {
    countCalls: 0,
    higherCalls: 0,
    projectionPageCalls: 0,
    legacyListCalls: 0
  };
  const store: ExamStoreAdapter = {
    mode: inner.mode,
    runTransaction: fn => inner.runTransaction(fn),
    countAttemptsForTest: async testId => {
      stats.countCalls += 1;
      return inner.countAttemptsForTest!(testId);
    },
    countAttemptsStrictlyHigherByStandingKey: async (testId, marks) => {
      stats.higherCalls += 1;
      return inner.countAttemptsStrictlyHigherByStandingKey!(testId, marks);
    },
    listAttemptStandingProjectionPage: async params => {
      stats.projectionPageCalls += 1;
      return inner.listAttemptStandingProjectionPage!(params);
    },
    listAttemptScoresForTest: async (testId, maxDocs) => {
      stats.legacyListCalls += 1;
      return inner.listAttemptScoresForTest!(testId, maxDocs);
    }
  };
  return {
    store,
    stats,
    reset() {
      stats.countCalls = 0;
      stats.higherCalls = 0;
      stats.projectionPageCalls = 0;
      stats.legacyListCalls = 0;
    }
  };
}

let adminApp: App;
let adminDb: AdminFirestore;
let realExamStore: ExamStoreAdapter;

before(() => {
  const projectId = assertStrictIsolatedEmulator();
  const existing = getApps().find(app => app.name === ADMIN_APP_NAME);
  adminApp = existing || initializeApp({ projectId }, ADMIN_APP_NAME);
  adminDb = getFirestore(adminApp);
  realExamStore = createAdminExamStoreForDb(adminDb);
});

after(async () => {
  if (adminApp) {
    await deleteApp(adminApp);
  }
});

test('real AdminSdkExamStore.createAttempt generates server standingKey, strips forged keys, and omits demo keys', async () => {
  const runId = makeRunId();
  const testId = `ls-key-${runId}`;
  const officialUid = `ls-key-stu-${runId}`;
  const demoUid = `ls-key-demo-${runId}`;

  const officialAttempt = makeAttemptDoc(testId, officialUid, 7.5, {
    standingKeyOverride: 'spoofed-test|999999999999'
  });
  const demoAttempt = makeAttemptDoc(testId, demoUid, 10, {
    isDemo: true,
    standingKeyOverride: `${testId}|000000001000`
  });

  await realExamStore.runTransaction(async tx => {
    tx.createAttempt(officialAttempt.id, officialAttempt);
    tx.createAttempt(demoAttempt.id, demoAttempt);
  });

  const [officialSnap, demoSnap] = await Promise.all([
    adminDb.collection('testAttempts').doc(officialAttempt.id).get(),
    adminDb.collection('testAttempts').doc(demoAttempt.id).get()
  ]);

  assert.equal(officialSnap.data()?.standingKey, `${testId}|000000000750`);
  assert.equal('standingKey' in (demoSnap.data() || {}), false);
});

test('501 boundary and 1001+ keyed cohort use pure count() queries with zero scans, ties, test isolation, and TTL refresh', async () => {
  const runId = makeRunId();
  const test501 = `ls501-${runId}`;
  const testLarge = `ls1001-${runId}`;

  // 1. Exact 501 boundary test (no 500 cap)
  const batch501: TestAttempt[] = [];
  for (let i = 0; i < 501; i += 1) {
    const score = i === 0 ? 10 : i < 51 ? 8 : 5;
    batch501.push(makeAttemptDoc(test501, `b501-${runId}-${i}`, score, { withStandingKey: true }));
  }
  await writeAttemptsInBatches(adminDb, batch501);
  await adminDb.collection('users').doc(`b501-${runId}-0`).set(makeUser(`b501-${runId}-0`));
  await adminDb.collection('users').doc(`b501-${runId}-10`).set(makeUser(`b501-${runId}-10`));

  // 2. 1001 keyed attempts across tie tiers:
  // 100 @ 10 (#1), 200 @ 8 (#101), 300 @ 7.5 (#301), 401 @ 5 (#601)
  const batch1001: TestAttempt[] = [];
  for (let i = 0; i < 1001; i += 1) {
    const score = i < 100 ? 10 : i < 300 ? 8 : i < 600 ? 7.5 : 5;
    batch1001.push(
      makeAttemptDoc(testLarge, `lg-${runId}-${i}`, score, { withStandingKey: true })
    );
  }
  // Prefix-neighbor decoys that MUST NOT leak into testLarge count() ranges
  const decoys: TestAttempt[] = [
    makeAttemptDoc(`${testLarge}0`, `decoy-0-${runId}`, 10, { withStandingKey: true }),
    makeAttemptDoc(`${testLarge}_extra`, `decoy-u-${runId}`, 10, { withStandingKey: true }),
    makeAttemptDoc(`${testLarge}-extra`, `decoy-d-${runId}`, 10, { withStandingKey: true }),
    makeAttemptDoc(`${testLarge}z`, `decoy-z-${runId}`, 10, { withStandingKey: true }),
    makeAttemptDoc(`other-${runId}`, `decoy-o-${runId}`, 10, { withStandingKey: true })
  ];
  await writeAttemptsInBatches(adminDb, [...batch1001, ...decoys]);
  await Promise.all([
    adminDb.collection('users').doc(`lg-${runId}-0`).set(makeUser(`lg-${runId}-0`)),
    adminDb.collection('users').doc(`lg-${runId}-150`).set(makeUser(`lg-${runId}-150`)),
    adminDb.collection('users').doc(`lg-${runId}-450`).set(makeUser(`lg-${runId}-450`)),
    adminDb.collection('users').doc(`lg-${runId}-900`).set(makeUser(`lg-${runId}-900`))
  ]);

  let nowMs = 1_750_000_000_000;
  const spy = spyOnExamStore(realExamStore);
  const service = createTestStandingService({ now: () => nowMs, cacheTtlMs: 60_000 });

  // Verify 501 boundary
  const res501 = await service.executeGetTestStanding({
    callerToken: makeCaller(`b501-${runId}-10`),
    examStore: spy.store,
    testId: test501,
    scopeKey: STANDING_SCOPE_KEY
  });
  assert.equal(res501.standing.available, true);
  assert.equal(res501.standing.rank, 2);
  assert.equal(res501.standing.totalParticipants, 501);
  assert.equal(spy.stats.projectionPageCalls, 0);
  assert.equal(spy.stats.legacyListCalls, 0);

  // Verify 1001 cohort with ties & strict prefix isolation
  spy.reset();
  const rTop = await service.executeGetTestStanding({
    callerToken: makeCaller(`lg-${runId}-0`),
    examStore: spy.store,
    testId: testLarge,
    scopeKey: STANDING_SCOPE_KEY
  });
  const rTie = await service.executeGetTestStanding({
    callerToken: makeCaller(`lg-${runId}-150`),
    examStore: spy.store,
    testId: testLarge,
    scopeKey: STANDING_SCOPE_KEY
  });
  const rMid = await service.executeGetTestStanding({
    callerToken: makeCaller(`lg-${runId}-450`),
    examStore: spy.store,
    testId: testLarge,
    scopeKey: STANDING_SCOPE_KEY
  });

  assert.equal(rTop.standing.available, true);
  assert.equal(rTop.standing.rank, 1);
  assert.equal(rTop.standing.totalParticipants, 1001);
  assert.equal(rTop.standing.percentile, 100);
  assert.equal(rTie.standing.rank, 101);
  assert.equal(rTie.standing.totalParticipants, 1001);
  assert.equal(rMid.standing.rank, 301);
  assert.equal(rMid.standing.totalParticipants, 1001);
  assert.equal(rMid.standing.percentile, 70);
  assert.equal(JSON.stringify(rMid).includes(`lg-${runId}-0`), false);
  assert.equal(JSON.stringify(rMid).includes('Private Name'), false);
  assert.equal(spy.stats.projectionPageCalls, 0);
  assert.equal(spy.stats.legacyListCalls, 0);
  assert.equal(spy.stats.countCalls, 1);
  assert.equal(spy.stats.higherCalls, 3);

  // Add late joiner #1002 through REAL adapter (server generates standingKey)
  const lateUid = `lg-${runId}-1001`;
  await adminDb.collection('users').doc(lateUid).set(makeUser(lateUid));
  const lateAttempt = makeAttemptDoc(testLarge, lateUid, 10);
  await realExamStore.runTransaction(async tx => {
    tx.createAttempt(lateAttempt.id, lateAttempt);
  });

  nowMs += 61_000;
  spy.reset();
  const rMidAfter = await service.executeGetTestStanding({
    callerToken: makeCaller(`lg-${runId}-450`),
    examStore: spy.store,
    testId: testLarge,
    scopeKey: STANDING_SCOPE_KEY
  });
  assert.equal(rMidAfter.standing.rank, 302);
  assert.equal(rMidAfter.standing.totalParticipants, 1002);
  assert.equal(spy.stats.projectionPageCalls, 0);
  assert.equal(spy.stats.countCalls, 1);
  assert.equal(spy.stats.higherCalls, 1);
});

test('old-only legacy paper (2 unkeyed) and mixed legacy + 1000 new paper return exact ranks and reuse legacy cache', async () => {
  const runId = makeRunId();
  const oldOnlyTest = `ls-old-${runId}`;
  const mixedTest = `ls-mix-${runId}`;

  // 1. Old-only (2 unkeyed records: 10 and 7.5)
  const old1 = makeAttemptDoc(oldOnlyTest, `old1-${runId}`, 10);
  const old2 = makeAttemptDoc(oldOnlyTest, `old2-${runId}`, 7.5);
  await writeAttemptsInBatches(adminDb, [old1, old2]);
  await Promise.all([
    adminDb.collection('users').doc(old1.studentId).set(makeUser(old1.studentId)),
    adminDb.collection('users').doc(old2.studentId).set(makeUser(old2.studentId))
  ]);

  let nowMs = 1_750_000_000_000;
  const spy = spyOnExamStore(realExamStore);
  const service = createTestStandingService({
    now: () => nowMs,
    cacheTtlMs: 60_000,
    legacyPageSize: 500
  });

  const o1 = await service.executeGetTestStanding({
    callerToken: makeCaller(old1.studentId),
    examStore: spy.store,
    testId: oldOnlyTest,
    scopeKey: STANDING_SCOPE_KEY
  });
  const o2 = await service.executeGetTestStanding({
    callerToken: makeCaller(old2.studentId),
    examStore: spy.store,
    testId: oldOnlyTest,
    scopeKey: STANDING_SCOPE_KEY
  });
  assert.equal(o1.standing.rank, 1);
  assert.equal(o1.standing.totalParticipants, 2);
  assert.equal(o1.standing.percentile, 100);
  assert.equal(o2.standing.rank, 2);
  assert.equal(o2.standing.totalParticipants, 2);
  assert.equal(o2.standing.percentile, 50);
  const oldOnlyPages = spy.stats.projectionPageCalls;
  assert.equal(oldOnlyPages, 1);

  nowMs += 61_000;
  spy.reset();
  await service.executeGetTestStanding({
    callerToken: makeCaller(old2.studentId),
    examStore: spy.store,
    testId: oldOnlyTest,
    scopeKey: STANDING_SCOPE_KEY
  });
  // Legacy projection cache reused with 0 doc rescans even after 60s count TTL expiry
  assert.equal(spy.stats.projectionPageCalls, 0);

  // 2. Mixed paper: 2 legacy unkeyed (10, 7.5) + 1000 keyed (100 @ 9, 400 @ 7.5, 500 @ 4)
  const mixLegacy1 = makeAttemptDoc(mixedTest, `ml1-${runId}`, 10);
  const mixLegacy2 = makeAttemptDoc(mixedTest, `ml2-${runId}`, 7.5);
  const mixNew: TestAttempt[] = [];
  for (let i = 0; i < 1000; i += 1) {
    const score = i < 100 ? 9 : i < 500 ? 7.5 : 4;
    mixNew.push(makeAttemptDoc(mixedTest, `mn-${runId}-${i}`, score, { withStandingKey: true }));
  }
  await writeAttemptsInBatches(adminDb, [mixLegacy1, mixLegacy2, ...mixNew]);
  await Promise.all([
    adminDb.collection('users').doc(mixLegacy1.studentId).set(makeUser(mixLegacy1.studentId)),
    adminDb.collection('users').doc(mixLegacy2.studentId).set(makeUser(mixLegacy2.studentId)),
    adminDb.collection('users').doc(`mn-${runId}-0`).set(makeUser(`mn-${runId}-0`)),
    adminDb.collection('users').doc(`mn-${runId}-200`).set(makeUser(`mn-${runId}-200`))
  ]);

  spy.reset();
  const [mL1, mL2, mN0, mN200] = await Promise.all([
    service.executeGetTestStanding({
      callerToken: makeCaller(mixLegacy1.studentId),
      examStore: spy.store,
      testId: mixedTest,
      scopeKey: STANDING_SCOPE_KEY
    }),
    service.executeGetTestStanding({
      callerToken: makeCaller(mixLegacy2.studentId),
      examStore: spy.store,
      testId: mixedTest,
      scopeKey: STANDING_SCOPE_KEY
    }),
    service.executeGetTestStanding({
      callerToken: makeCaller(`mn-${runId}-0`),
      examStore: spy.store,
      testId: mixedTest,
      scopeKey: STANDING_SCOPE_KEY
    }),
    service.executeGetTestStanding({
      callerToken: makeCaller(`mn-${runId}-200`),
      examStore: spy.store,
      testId: mixedTest,
      scopeKey: STANDING_SCOPE_KEY
    })
  ]);

  assert.equal(mL1.standing.rank, 1);
  assert.equal(mL1.standing.totalParticipants, 1002);
  assert.equal(mN0.standing.rank, 2);
  assert.equal(mL2.standing.rank, 102);
  assert.equal(mN200.standing.rank, 102);
  assert.equal(spy.stats.projectionPageCalls, 3); // coalesced single pass: ceil(1002 / 500)

  // Add a NEW official attempt (#1003) via REAL adapter createAttempt, advance TTL, confirm ZERO rescan
  const newJoinerUid = `mn-${runId}-1000`;
  await adminDb.collection('users').doc(newJoinerUid).set(makeUser(newJoinerUid));
  const newJoinerAttempt = makeAttemptDoc(mixedTest, newJoinerUid, 10);
  await realExamStore.runTransaction(async tx => {
    tx.createAttempt(newJoinerAttempt.id, newJoinerAttempt);
  });

  nowMs += 61_000;
  spy.reset();
  const mL2After = await service.executeGetTestStanding({
    callerToken: makeCaller(mixLegacy2.studentId),
    examStore: spy.store,
    testId: mixedTest,
    scopeKey: STANDING_SCOPE_KEY
  });
  assert.equal(mL2After.standing.rank, 103);
  assert.equal(mL2After.standing.totalParticipants, 1003);
  assert.equal(spy.stats.projectionPageCalls, 0);
  assert.equal(spy.stats.countCalls, 1);
  assert.equal(spy.stats.higherCalls, 1);
});
