import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, where, type Firestore } from 'firebase/firestore';
import type { Question, StudentResponseKey, Test, TestAttempt, UserAccount } from '../src/types/quiz.ts';
import {
  buildDeterministicAttemptIdPure,
  buildDeterministicExamSessionId,
  splitTestForPrivateAnswerKeys
} from '../src/lib/testAnswerKeys.ts';
import { executeStartOfficialExam, executeSubmitOfficialExam } from './examEngineService.ts';
import { createAdminExamStoreForDb, type VerifiedCallerToken } from './firebaseAdmin.ts';
import { RoleServiceHttpError } from './roleService.ts';
import { createTestStandingService } from './testStandingService.ts';

const REQUIRED_EMULATOR_HOST = '127.0.0.1:18758';
const PROJECT_ID = 'demo-sanskar-launch-scale';
const ADMIN_APP_NAME = 'launch-scale-emulator-admin';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const STANDING_SCOPE_KEY = `${PROJECT_ID}|(default)`;
const TOTAL_STUDENTS = 500;
const DEFAULT_BATCH_CONCURRENCY = 1;
const MIN_BATCH_CONCURRENCY = 1;
const MAX_BATCH_CONCURRENCY = 20;
const PROGRESS_LOG_INTERVAL = 100;
const SEED_BATCH_SIZE = 250;

interface TierSpec {
  id: string;
  count: number;
  correct: number;
  wrong: number;
  unanswered: number;
  expectedMarks: number;
  expectedPoints: number;
  expectedRank: number;
  expectedPercentile: number;
}

// 500 distinct synthetic students across 6 exact score tiers (sum = 500):
// 50x 10.0 (#1, 100%), 100x 8.0 (#51, 90%), 125x 7.5 (#151, 70%),
// 100x 6.0 (#276, 45%), 75x 3.5 (#376, 25%), 50x 0.0 (#451, 10%)
// Total expected lifetimePoints = 5000 + 8000 + 9375 + 6000 + 2625 + 0 = 31000
const TIER_SPECS: TierSpec[] = [
  { id: 't1', count: 50, correct: 5, wrong: 0, unanswered: 0, expectedMarks: 10, expectedPoints: 100, expectedRank: 1, expectedPercentile: 100 },
  { id: 't2', count: 100, correct: 4, wrong: 0, unanswered: 1, expectedMarks: 8, expectedPoints: 80, expectedRank: 51, expectedPercentile: 90 },
  { id: 't3', count: 125, correct: 4, wrong: 1, unanswered: 0, expectedMarks: 7.5, expectedPoints: 75, expectedRank: 151, expectedPercentile: 70 },
  { id: 't4', count: 100, correct: 3, wrong: 0, unanswered: 2, expectedMarks: 6, expectedPoints: 60, expectedRank: 276, expectedPercentile: 45 },
  { id: 't5', count: 75, correct: 2, wrong: 1, unanswered: 2, expectedMarks: 3.5, expectedPoints: 35, expectedRank: 376, expectedPercentile: 25 },
  { id: 't6', count: 50, correct: 0, wrong: 0, unanswered: 5, expectedMarks: 0, expectedPoints: 0, expectedRank: 451, expectedPercentile: 10 }
];

interface StudentEntry {
  index: number;
  uid: string;
  user: UserAccount;
  caller: VerifiedCallerToken;
  tier: TierSpec;
}

function assertStrictIsolatedEmulator(): {
  projectId: string;
  host: string;
  port: number;
} {
  assert.match(
    PROJECT_ID,
    /^demo-[a-z0-9-]+$/,
    'Launch scale emulator test must use a hardcoded demo-* project ID.'
  );
  const actual = process.env.FIRESTORE_EMULATOR_HOST;
  assert.equal(
    actual,
    REQUIRED_EMULATOR_HOST,
    `FIRESTORE_EMULATOR_HOST must be set explicitly to ${REQUIRED_EMULATOR_HOST}. Refusing to run.`
  );
  return {
    projectId: PROJECT_ID,
    host: '127.0.0.1',
    port: 18758
  };
}

function resolveBatchConcurrency(rawValue: string | undefined = process.env.LAUNCH_SCALE_CONCURRENCY): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return DEFAULT_BATCH_CONCURRENCY;
  }
  const trimmed = rawValue.trim();
  assert.match(
    trimmed,
    /^\d+$/,
    `LAUNCH_SCALE_CONCURRENCY must be an integer between ${MIN_BATCH_CONCURRENCY} and ${MAX_BATCH_CONCURRENCY}; got "${rawValue}".`
  );
  const parsed = Number.parseInt(trimmed, 10);
  assert.ok(
    Number.isInteger(parsed) && parsed >= MIN_BATCH_CONCURRENCY && parsed <= MAX_BATCH_CONCURRENCY,
    `LAUNCH_SCALE_CONCURRENCY must be an integer between ${MIN_BATCH_CONCURRENCY} and ${MAX_BATCH_CONCURRENCY}; got ${parsed}.`
  );
  return parsed;
}

function makeRunId(): string {
  return crypto.randomBytes(6).toString('hex');
}

function makeFiveQuestionPaper(testId: string, createdBy: string, runId: string): Test {
  const keys = ['A', 'B', 'C', 'D', 'A'] as const;
  const questions: Question[] = keys.map((correctAnswer, idx) => ({
    id: `q-${idx + 1}`,
    testId,
    statement: `Scale test Q${idx + 1} (${runId})`,
    options: { A: 'Option A', B: 'Option B', C: 'Option C', D: 'Option D' },
    correctAnswer,
    explanation: `Private explanation scale marker ${idx + 1}`,
    subject: 'Mathematics',
    topic: 'Quantitative',
    difficulty: 'Medium',
    marks: 2,
    createdBy
  }));

  return {
    id: testId,
    title: `Launch Scale 500Q Paper ${runId}`,
    description: 'Synthetic 500-student offline emulator scale check',
    category: 'Mock Test',
    subject: 'Mathematics',
    topic: 'Quantitative',
    durationMinutes: 30,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    createdBy,
    createdAt: '2026-01-01T00:00:00.000Z',
    questions
  };
}

function buildResponses(correctCount: number, wrongCount: number): Record<string, StudentResponseKey> {
  const correctKeys = ['A', 'B', 'C', 'D', 'A'] as const;
  const wrongKeys = ['B', 'C', 'D', 'A', 'B'] as const;
  const answers: Record<string, StudentResponseKey> = {};
  for (let i = 0; i < 5; i += 1) {
    const qId = `q-${i + 1}`;
    if (i < correctCount) {
      answers[qId] = correctKeys[i];
    } else if (i < correctCount + wrongCount) {
      answers[qId] = wrongKeys[i];
    } else {
      answers[qId] = 'E';
    }
  }
  return answers;
}

function makeStudentUser(uid: string, label: string): UserAccount {
  return {
    uid,
    id: uid,
    name: `Synthetic ScaleStudent ${label}`,
    displayName: `Synthetic ScaleStudent ${label}`,
    email: `${uid}@example.com`,
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

function makeCaller(user: UserAccount): VerifiedCallerToken {
  return {
    uid: user.uid,
    email: user.email,
    emailVerified: true,
    name: user.name,
    claims: {}
  };
}

async function runInBoundedBatches<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const slice = items.slice(i, i + concurrency);
    const batchResults = await Promise.all(slice.map(worker));
    results.push(...batchResults);
  }
  return results;
}

let testEnv: RulesTestEnvironment;
let adminApp: App;
let adminDb: AdminFirestore;
let batchConcurrency = DEFAULT_BATCH_CONCURRENCY;

before(async () => {
  const target = assertStrictIsolatedEmulator();
  batchConcurrency = resolveBatchConcurrency();
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: target.projectId,
    firestore: {
      rules,
      host: target.host,
      port: target.port
    }
  });
  await testEnv.clearFirestore();

  const existing = getApps().find(app => app.name === ADMIN_APP_NAME);
  adminApp = existing || initializeApp({ projectId: target.projectId }, ADMIN_APP_NAME);
  adminDb = getFirestore(adminApp);
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
  if (adminApp) {
    await deleteApp(adminApp);
  }
});

test('500 distinct synthetic students through real exam service: scoring, duplicates, ties, cache expiry, privacy, and leaderboard totals', async () => {
  const runId = makeRunId();
  const teacherUid = `ls500-teacher-${runId}`;
  const testId = `ls500-paper-${runId}`;
  const baseNowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const fullPaper = makeFiveQuestionPaper(testId, teacherUid, runId);
  const split = splitTestForPrivateAnswerKeys(fullPaper, '2026-01-01T00:00:00.000Z');

  // Build deterministic 500-student cohort + late joiner #501 + non-attempting observer #502
  const students: StudentEntry[] = [];
  let cursor = 1;
  for (const tier of TIER_SPECS) {
    for (let j = 0; j < tier.count; j += 1) {
      const uid = `ls500-stu-${runId}-${cursor}`;
      const user = makeStudentUser(uid, `#${cursor}`);
      students.push({
        index: cursor,
        uid,
        user,
        caller: makeCaller(user),
        tier
      });
      cursor += 1;
    }
  }
  assert.equal(students.length, TOTAL_STUDENTS);

  const lateUid = `ls500-stu-${runId}-501`;
  const lateUser = makeStudentUser(lateUid, '#501');
  const lateCaller = makeCaller(lateUser);

  const bystanderUid = `ls500-stu-${runId}-502`;
  const bystanderUser = makeStudentUser(bystanderUid, '#502');
  const bystanderCaller = makeCaller(bystanderUser);

  // Seed paper, private keys, and all synthetic user profiles in bounded Firestore batches
  await Promise.all([
    adminDb.collection('tests').doc(testId).set(split.sanitizedTest),
    adminDb.collection('testAnswerKeys').doc(testId).set(split.answerKeyDoc)
  ]);

  const allSeedUsers = [...students.map(s => s.user), lateUser, bystanderUser];
  for (let i = 0; i < allSeedUsers.length; i += SEED_BATCH_SIZE) {
    const batch = adminDb.batch();
    for (const user of allSeedUsers.slice(i, i + SEED_BATCH_SIZE)) {
      batch.set(adminDb.collection('users').doc(user.uid), user);
    }
    await batch.commit();
  }

  const examStore = createAdminExamStoreForDb(adminDb);

  // 1. Start and submit all 500 students in bounded batches through REAL exam engine (no error-hiding retries)
  const runMode = batchConcurrency === 1 ? 'functional' : 'stress';
  console.log(
    `[launchScale] Starting ${TOTAL_STUDENTS} students (concurrency=${batchConcurrency}, mode=${runMode})`
  );
  let completedCount = 0;
  const submitted = await runInBoundedBatches(students, batchConcurrency, async entry => {
    const startRes = await executeStartOfficialExam({
      callerToken: entry.caller,
      examStore,
      testId,
      nowMs: baseNowMs
    });
    const startSerialized = JSON.stringify(startRes);
    assert.equal(startSerialized.includes('correctAnswer'), false);
    assert.equal(startSerialized.includes('Private explanation scale marker'), false);

    const answers = buildResponses(entry.tier.correct, entry.tier.wrong);
    const submitRes = await executeSubmitOfficialExam({
      callerToken: entry.caller,
      examStore,
      testId,
      body: { answers, questionStates: {} },
      nowMs: baseNowMs + 60_000
    });

    const att: TestAttempt = submitRes.attempt;
    assert.equal(att.obtainedMarks, entry.tier.expectedMarks, `Wrong marks for ${entry.uid}`);
    assert.equal(att.maxMarks, 10);
    assert.equal(att.correctCount, entry.tier.correct);
    assert.equal(att.wrongCount, entry.tier.wrong);
    assert.equal(att.unansweredCount, entry.tier.unanswered);
    assert.equal(submitRes.profileSummary.totalTestsAttempted, 1);
    assert.equal(submitRes.profileSummary.lifetimePoints, entry.tier.expectedPoints);
    assert.equal(submitRes.profileSummary.currentDailyPoints, entry.tier.expectedPoints);
    assert.equal(submitRes.profileSummary.currentWeeklyPoints, entry.tier.expectedPoints);

    completedCount += 1;
    if (completedCount % PROGRESS_LOG_INTERVAL === 0) {
      console.log(
        `[launchScale] Progress: ${completedCount}/${TOTAL_STUDENTS} students submitted (concurrency=${batchConcurrency})`
      );
    }

    return att;
  });
  assert.equal(submitted.length, TOTAL_STUDENTS);

  // Verify exact Firestore testAttempts count = 500
  const initialAttemptCount = (
    await adminDb.collection('testAttempts').where('testId', '==', testId).count().get()
  ).data().count;
  assert.equal(initialAttemptCount, TOTAL_STUDENTS);

  // 2. Duplicate start and duplicate submit rejection (409) across every tier without mutating scores
  const tierReps = TIER_SPECS.map(tier => students.find(s => s.tier.id === tier.id)!);
  for (const rep of tierReps) {
    await assert.rejects(
      () =>
        executeStartOfficialExam({
          callerToken: rep.caller,
          examStore,
          testId,
          nowMs: baseNowMs + 65_000
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
    );
    await assert.rejects(
      () =>
        executeSubmitOfficialExam({
          callerToken: rep.caller,
          examStore,
          testId,
          body: { answers: buildResponses(5, 0), questionStates: {} },
          nowMs: baseNowMs + 70_000
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
    );

    const storedSnap = await adminDb
      .collection('testAttempts')
      .doc(buildDeterministicAttemptIdPure(testId, rep.uid))
      .get();
    assert.equal(storedSnap.data()?.obtainedMarks, rep.tier.expectedMarks);
  }

  // 3. Standing checks for every tie tier (including 0 marks) with privacy verification
  let clockMs = baseNowMs + 120_000;
  const standingService = createTestStandingService({
    now: () => clockMs,
    cacheTtlMs: 60_000
  });

  for (const rep of tierReps) {
    const res = await standingService.executeGetTestStanding({
      callerToken: rep.caller,
      examStore,
      testId,
      scopeKey: STANDING_SCOPE_KEY
    });
    assert.equal(res.standing.available, true);
    assert.equal(res.standing.rank, rep.tier.expectedRank, `Wrong initial rank for ${rep.tier.id}`);
    assert.equal(res.standing.totalParticipants, TOTAL_STUDENTS);
    assert.equal(res.standing.percentile, rep.tier.expectedPercentile);
    assert.equal(res.standing.obtainedMarks, rep.tier.expectedMarks);
    assert.equal(res.standing.provisional, true);

    const json = JSON.stringify(res);
    const peerUid = rep.index === 1 ? students[1].uid : students[0].uid;
    assert.equal(json.includes(peerUid), false);
    assert.equal(json.includes('Synthetic ScaleStudent'), false);
    assert.equal(json.includes('@example.com'), false);
    assert.equal(json.includes('standingKey'), false);
    assert.equal(json.includes('Private explanation scale marker'), false);
  }

  // Bystander with zero attempts is rejected with 403 (never receives peer data)
  await assert.rejects(
    () =>
      standingService.executeGetTestStanding({
        callerToken: bystanderCaller,
        examStore,
        testId,
        scopeKey: STANDING_SCOPE_KEY
      }),
    (err: unknown) =>
      err instanceof RoleServiceHttpError &&
      err.status === 403 &&
      err.message === 'Per-test standings are available only for your submitted official assessments.'
  );

  // 4. Late joiner #501 (10.0 marks) via real exam service — verify cache holds pre-expiry then refreshes post-expiry
  await executeStartOfficialExam({
    callerToken: lateCaller,
    examStore,
    testId,
    nowMs: clockMs + 5_000
  });
  await executeSubmitOfficialExam({
    callerToken: lateCaller,
    examStore,
    testId,
    body: { answers: buildResponses(5, 0), questionStates: {} },
    nowMs: clockMs + 10_000
  });

  // Still inside 60s cache TTL -> returns cached 500 participants
  clockMs += 30_000;
  const cachedCheck = await standingService.executeGetTestStanding({
    callerToken: tierReps[1].caller,
    examStore,
    testId,
    scopeKey: STANDING_SCOPE_KEY
  });
  assert.equal(cachedCheck.standing.totalParticipants, TOTAL_STUDENTS);
  assert.equal(cachedCheck.standing.rank, 51);

  // Advance past 60s TTL -> every tier below #1 shifts by +1 across 501 participants
  clockMs += 35_000;
  for (const rep of tierReps) {
    const refreshed = await standingService.executeGetTestStanding({
      callerToken: rep.caller,
      examStore,
      testId,
      scopeKey: STANDING_SCOPE_KEY
    });
    const expectedAfterLate = rep.tier.expectedRank === 1 ? 1 : rep.tier.expectedRank + 1;
    assert.equal(refreshed.standing.totalParticipants, 501);
    assert.equal(refreshed.standing.rank, expectedAfterLate, `Wrong post-TTL rank for ${rep.tier.id}`);
  }

  // 5. Verified leaderboard totals across all 500 initial cohort entries (+ #501)
  let verifiedTotalPoints = 0;
  let verifiedTotalCorrect = 0;
  let verifiedTotalAttemptedQuestions = 0;
  let verifiedZeroScoreEntries = 0;

  for (let i = 0; i < students.length; i += 100) {
    const slice = students.slice(i, i + 100);
    const refs = slice.map(s => adminDb.collection('leaderboardEntries').doc(s.uid));
    const snaps = await adminDb.getAll(...refs);
    for (let j = 0; j < slice.length; j += 1) {
      const entry = slice[j];
      const snap = snaps[j];
      assert.equal(snap.exists, true, `Missing leaderboardEntry for ${entry.uid}`);
      const data = snap.data()!;
      assert.equal(data.lifetimePoints, entry.tier.expectedPoints);
      assert.equal(data.dailyPoints, entry.tier.expectedPoints);
      assert.equal(data.weeklyPoints, entry.tier.expectedPoints);
      assert.equal(data.testsAttempted, 1);
      assert.equal(data.totalCorrect, entry.tier.correct);
      assert.equal(data.totalAttemptedQuestions, entry.tier.correct + entry.tier.wrong);
      verifiedTotalPoints += Number(data.lifetimePoints);
      verifiedTotalCorrect += Number(data.totalCorrect);
      verifiedTotalAttemptedQuestions += Number(data.totalAttemptedQuestions);
      if (data.lifetimePoints === 0) verifiedZeroScoreEntries += 1;
    }
  }
  assert.equal(verifiedTotalPoints, 31_000);
  assert.equal(verifiedTotalCorrect, 50 * 5 + 100 * 4 + 125 * 4 + 100 * 3 + 75 * 2 + 50 * 0);
  assert.equal(verifiedTotalAttemptedQuestions, 50 * 5 + 100 * 4 + 125 * 5 + 100 * 3 + 75 * 3 + 50 * 0);
  assert.equal(verifiedZeroScoreEntries, 50);

  // Confirm late joiner #501 is in leaderboardEntries and global count() competition ranks match standings (incl. 0 marks!)
  const lateLbSnap = await adminDb.collection('leaderboardEntries').doc(lateUid).get();
  assert.equal(lateLbSnap.exists, true);
  assert.equal(lateLbSnap.data()?.lifetimePoints, 100);
  assert.equal(lateLbSnap.data()?.testsAttempted, 1);

  const totalLbCount = (await adminDb.collection('leaderboardEntries').count().get()).data().count;
  assert.equal(totalLbCount, 501);

  for (const tier of TIER_SPECS) {
    const higherCount = (
      await adminDb.collection('leaderboardEntries').where('lifetimePoints', '>', tier.expectedPoints).count().get()
    ).data().count;
    const expectedAfterLate = tier.expectedRank === 1 ? 1 : tier.expectedRank + 1;
    assert.equal(1 + higherCount, expectedAfterLate, `Global count() rank mismatch for tier ${tier.id}`);
  }

  // 6. Real Firestore rules enforce strict private peer separation and block tampering
  const s1 = students[0];
  const s2 = students[1];
  const s1AttemptId = buildDeterministicAttemptIdPure(testId, s1.uid);
  const s2AttemptId = buildDeterministicAttemptIdPure(testId, s2.uid);
  const s1SessionId = buildDeterministicExamSessionId(testId, s1.uid);
  const s1ClientDb = testEnv.authenticatedContext(s1.uid, { email: s1.user.email }).firestore() as unknown as Firestore;

  await assertSucceeds(getDoc(doc(s1ClientDb, 'testAttempts', s1AttemptId)));
  await assertFails(getDoc(doc(s1ClientDb, 'testAttempts', s2AttemptId)));
  await assertFails(getDoc(doc(s1ClientDb, 'testAnswerKeys', testId)));
  await assertFails(getDoc(doc(s1ClientDb, 'examSessions', s1SessionId)));
  await assertFails(
    setDoc(doc(s1ClientDb, 'testAttempts', s1AttemptId), { obtainedMarks: 999 }, { merge: true })
  );
  await assertFails(
    getDocs(query(collection(s1ClientDb, 'testAttempts'), where('testId', '==', testId)))
  );
});
