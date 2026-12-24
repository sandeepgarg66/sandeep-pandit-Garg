import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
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
import { doc, getDoc, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import type {
  Question,
  StudentResponseKey,
  TeacherProfile,
  Test,
  TestAttempt,
  UserAccount
} from '../src/types/quiz.ts';
import {
  buildDeterministicAttemptIdPure,
  buildDeterministicExamSessionId,
  splitTestForPrivateAnswerKeys
} from '../src/lib/testAnswerKeys.ts';
import { createApiApp } from './apiApp.ts';
import { createAdminExamStoreForDb, type VerifiedCallerToken } from './firebaseAdmin.ts';
import { createTestStandingService } from './testStandingService.ts';

const REQUIRED_EMULATOR_HOST = '127.0.0.1:18758';
const PROJECT_ID = 'demo-sanskar-launch-readiness';
const ADMIN_APP_NAME = 'launch-readiness-emulator-admin';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const STANDING_SCOPE_KEY = `${PROJECT_ID}|(default)`;

function assertStrictIsolatedEmulator(): {
  projectId: string;
  host: string;
  port: number;
  hostPort: string;
} {
  assert.match(
    PROJECT_ID,
    /^demo-[a-z0-9-]+$/,
    'Launch readiness emulator test must use a hardcoded demo-* project ID.'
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
    port: 18758,
    hostPort: REQUIRED_EMULATOR_HOST
  };
}

function makeRunId(): string {
  return crypto.randomBytes(6).toString('hex');
}

function makeFiveQuestionPaper(testId: string, createdBy: string, titleSuffix: string): Test {
  const keys = ['A', 'B', 'C', 'D', 'A'] as const;
  const questions: Question[] = keys.map((correctAnswer, idx) => ({
    id: `q-${idx + 1}`,
    testId,
    statement: `Launch readiness Q${idx + 1} (${titleSuffix})`,
    options: { A: 'Option A', B: 'Option B', C: 'Option C', D: 'Option D' },
    correctAnswer,
    explanation: `Private explanation marker ${idx + 1}`,
    subject: 'Mathematics',
    topic: 'Arithmetic',
    difficulty: 'Medium',
    marks: 2,
    createdBy
  }));

  return {
    id: testId,
    title: `Launch Readiness 5Q ${titleSuffix}`,
    description: 'Synthetic cohort offline emulator verification paper',
    category: 'Mock Test',
    subject: 'Mathematics',
    topic: 'Arithmetic',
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

function makeStudentUser(uid: string, label: string): UserAccount {
  return {
    uid,
    id: uid,
    name: `Synthetic ${label}`,
    displayName: `Synthetic ${label}`,
    email: `${uid}@example.com`,
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

function buildResponses(
  correctCount: number,
  wrongCount: number
): Record<string, StudentResponseKey> {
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

function digestAttemptIntegrity(attempt: Pick<
  TestAttempt,
  | 'id'
  | 'testId'
  | 'studentId'
  | 'obtainedMarks'
  | 'maxMarks'
  | 'correctCount'
  | 'wrongCount'
  | 'unansweredCount'
  | 'submittedAt'
>): string {
  const canonical = JSON.stringify({
    id: attempt.id,
    testId: attempt.testId,
    studentId: attempt.studentId,
    obtainedMarks: attempt.obtainedMarks,
    maxMarks: attempt.maxMarks,
    correctCount: attempt.correctCount,
    wrongCount: attempt.wrongCount,
    unansweredCount: attempt.unansweredCount,
    submittedAt: attempt.submittedAt
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function removeUndefinedDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface CohortSpec {
  index: number;
  correct: number;
  wrong: number;
  expectedMarks: number;
  expectedRank: number;
  expectedPercentile: number;
}

// 20-student synthetic cohort exercising ties AND unequal ranks:
// 2x 10 (#1, 100%), 3x 8 (#3, 90%), 5x 7.5 (#6, 75%), 4x 6 (#11, 50%), 4x 3.5 (#15, 30%), 2x 0 (#19, 10%)
const COHORT_SPECS: CohortSpec[] = [
  { index: 1, correct: 5, wrong: 0, expectedMarks: 10, expectedRank: 1, expectedPercentile: 100 },
  { index: 2, correct: 5, wrong: 0, expectedMarks: 10, expectedRank: 1, expectedPercentile: 100 },
  { index: 3, correct: 4, wrong: 0, expectedMarks: 8, expectedRank: 3, expectedPercentile: 90 },
  { index: 4, correct: 4, wrong: 0, expectedMarks: 8, expectedRank: 3, expectedPercentile: 90 },
  { index: 5, correct: 4, wrong: 0, expectedMarks: 8, expectedRank: 3, expectedPercentile: 90 },
  { index: 6, correct: 4, wrong: 1, expectedMarks: 7.5, expectedRank: 6, expectedPercentile: 75 },
  { index: 7, correct: 4, wrong: 1, expectedMarks: 7.5, expectedRank: 6, expectedPercentile: 75 },
  { index: 8, correct: 4, wrong: 1, expectedMarks: 7.5, expectedRank: 6, expectedPercentile: 75 },
  { index: 9, correct: 4, wrong: 1, expectedMarks: 7.5, expectedRank: 6, expectedPercentile: 75 },
  { index: 10, correct: 4, wrong: 1, expectedMarks: 7.5, expectedRank: 6, expectedPercentile: 75 },
  { index: 11, correct: 3, wrong: 0, expectedMarks: 6, expectedRank: 11, expectedPercentile: 50 },
  { index: 12, correct: 3, wrong: 0, expectedMarks: 6, expectedRank: 11, expectedPercentile: 50 },
  { index: 13, correct: 3, wrong: 0, expectedMarks: 6, expectedRank: 11, expectedPercentile: 50 },
  { index: 14, correct: 3, wrong: 0, expectedMarks: 6, expectedRank: 11, expectedPercentile: 50 },
  { index: 15, correct: 2, wrong: 1, expectedMarks: 3.5, expectedRank: 15, expectedPercentile: 30 },
  { index: 16, correct: 2, wrong: 1, expectedMarks: 3.5, expectedRank: 15, expectedPercentile: 30 },
  { index: 17, correct: 2, wrong: 1, expectedMarks: 3.5, expectedRank: 15, expectedPercentile: 30 },
  { index: 18, correct: 2, wrong: 1, expectedMarks: 3.5, expectedRank: 15, expectedPercentile: 30 },
  { index: 19, correct: 0, wrong: 0, expectedMarks: 0, expectedRank: 19, expectedPercentile: 10 },
  { index: 20, correct: 0, wrong: 0, expectedMarks: 0, expectedRank: 19, expectedPercentile: 10 }
];

let testEnv: RulesTestEnvironment;
let adminApp: App;
let adminDb: AdminFirestore;

before(async () => {
  const target = assertStrictIsolatedEmulator();
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: target.projectId,
    firestore: {
      rules,
      host: target.host,
      port: target.port
    }
  });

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

test('20-student concurrent 5Q cohort: start/submit/grading, duplicates, tie standings, privacy, late join, and recovery round-trip', async () => {
  const runId = makeRunId();
  const teacherUid = `lr-teacher-${runId}`;
  const testId = `lr-paper-${runId}`;
  const recoveryCollection = `emulatorRecovery_${runId}`;
  const fullPaper = makeFiveQuestionPaper(testId, teacherUid, runId);
  const split = splitTestForPrivateAnswerKeys(fullPaper, '2026-01-01T00:00:00.000Z');

  const lateStudentIndex = 21;
  const studentUsers = Array.from({ length: lateStudentIndex }, (_, idx) => {
    const num = idx + 1;
    const uid = `lr-stu-${runId}-${num}`;
    return makeStudentUser(uid, `Student ${num}`);
  });

  await Promise.all([
    adminDb.collection('tests').doc(testId).set(split.sanitizedTest),
    adminDb.collection('testAnswerKeys').doc(testId).set(split.answerKeyDoc),
    ...studentUsers.map(u => adminDb.collection('users').doc(u.uid).set(u))
  ]);

  const tokenMap = new Map<string, VerifiedCallerToken>();
  for (const u of studentUsers) {
    tokenMap.set(`tok-${u.uid}`, {
      uid: u.uid,
      email: u.email,
      emailVerified: true,
      name: u.name,
      claims: {}
    });
  }

  const examStore = createAdminExamStoreForDb(adminDb);
  const app = createApiApp({
    verifyIdToken: async tok => {
      const found = tokenMap.get(tok);
      if (!found) throw new Error('Invalid token');
      return found;
    },
    createExamStore: () => examStore,
    isAdminSdkConfigured: () => true
  });

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Concurrent /start for 20 students — verify zero answer keys/explanations leak
    const cohortUsers = studentUsers.slice(0, 20);
    const startResponses = await Promise.all(
      cohortUsers.map(async u => {
        const res = await fetch(`${baseUrl}/api/exams/${testId}/start`, {
          method: 'POST',
          headers: { Authorization: `Bearer tok-${u.uid}` }
        });
        const text = await res.text();
        assert.equal(res.status, 200, `Start failed for ${u.uid}: ${res.status}`);
        assert.equal(text.includes('correctAnswer'), false);
        assert.equal(text.includes('Private explanation marker'), false);
        return JSON.parse(text) as { session: { serverDeadlineMs: number; startedAt: string } };
      })
    );
    assert.equal(startResponses.length, 20);

    // 2. Concurrent /submit with deterministic answers matching COHORT_SPECS
    const submittedAttempts = await Promise.all(
      COHORT_SPECS.map(async spec => {
        const u = cohortUsers[spec.index - 1];
        const answers = buildResponses(spec.correct, spec.wrong);
        const res = await fetch(`${baseUrl}/api/exams/${testId}/submit`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer tok-${u.uid}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ answers, questionStates: {} })
        });
        assert.equal(res.status, 200, `Submit failed for ${u.uid}: ${res.status}`);
        const json = (await res.json()) as { attempt: TestAttempt };
        assert.equal(json.attempt.obtainedMarks, spec.expectedMarks);
        assert.equal(json.attempt.maxMarks, 10);
        return json.attempt;
      })
    );
    assert.equal(submittedAttempts.length, 20);

    // 3. Duplicate submission rejection (409) without altering stored attempt
    const duplicateChecks = await Promise.all(
      [0, 2, 10].map(async idx => {
        const u = cohortUsers[idx];
        const res = await fetch(`${baseUrl}/api/exams/${testId}/submit`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer tok-${u.uid}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ answers: buildResponses(5, 0), questionStates: {} })
        });
        return res.status;
      })
    );
    assert.deepEqual(duplicateChecks, [409, 409, 409]);

    // 4. Real standing service checks competition ties, unequal ranks, and zero peer PII
    let nowMs = 1_750_000_000_000;
    const standingService = createTestStandingService({
      now: () => nowMs,
      cacheTtlMs: 60_000
    });

    for (const spec of COHORT_SPECS) {
      const u = cohortUsers[spec.index - 1];
      const caller = tokenMap.get(`tok-${u.uid}`)!;
      const res = await standingService.executeGetTestStanding({
        callerToken: caller,
        examStore,
        testId,
        scopeKey: STANDING_SCOPE_KEY
      });
      assert.equal(res.standing.available, true);
      assert.equal(res.standing.rank, spec.expectedRank);
      assert.equal(res.standing.totalParticipants, 20);
      assert.equal(res.standing.percentile, spec.expectedPercentile);
      assert.equal(res.standing.provisional, true);

      const serialized = JSON.stringify(res);
      const otherUid = cohortUsers[(spec.index % 20)].uid;
      assert.equal(serialized.includes(otherUid), false);
      assert.equal(serialized.includes('Synthetic Student '), false);
      assert.equal(serialized.includes('Private explanation marker'), false);
    }

    // 5. Real Firestore rules enforce strict private peer separation
    const s1 = cohortUsers[0];
    const s2 = cohortUsers[1];
    const s1AttemptId = buildDeterministicAttemptIdPure(testId, s1.uid);
    const s2AttemptId = buildDeterministicAttemptIdPure(testId, s2.uid);
    const s1SessionId = buildDeterministicExamSessionId(testId, s1.uid);
    const s1ClientDb = testEnv.authenticatedContext(s1.uid, { email: s1.email }).firestore();

    await assertSucceeds(getDoc(doc(s1ClientDb, 'testAttempts', s1AttemptId)));
    await assertFails(getDoc(doc(s1ClientDb, 'testAttempts', s2AttemptId)));
    await assertFails(getDoc(doc(s1ClientDb, 'testAnswerKeys', testId)));
    await assertFails(getDoc(doc(s1ClientDb, 'examSessions', s1SessionId)));
    await assertFails(
      updateDoc(doc(s1ClientDb, 'testAttempts', s1AttemptId), { obtainedMarks: 99 })
    );
    await assertFails(
      setDoc(doc(s1ClientDb, 'testAttempts', `forged-${runId}`), {
        id: `forged-${runId}`,
        testId,
        studentId: s1.uid,
        obtainedMarks: 10,
        maxMarks: 10,
        submittedAt: '2026-01-01T00:00:00.000Z'
      })
    );

    // 6. Late joiner (#21 scoring 10) + standing cache TTL refresh updates rank & percentile
    const lateUser = studentUsers[20];
    const lateStart = await fetch(`${baseUrl}/api/exams/${testId}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer tok-${lateUser.uid}` }
    });
    assert.equal(lateStart.status, 200);

    const lateSubmit = await fetch(`${baseUrl}/api/exams/${testId}/submit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer tok-${lateUser.uid}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ answers: buildResponses(5, 0), questionStates: {} })
    });
    assert.equal(lateSubmit.status, 200);
    const lateAttempt = ((await lateSubmit.json()) as { attempt: TestAttempt }).attempt;
    assert.equal(lateAttempt.obtainedMarks, 10);

    // Advance past standing cache TTL so refresh re-queries emulator
    nowMs += 61_000;
    const lateRes = await standingService.executeGetTestStanding({
      callerToken: tokenMap.get(`tok-${lateUser.uid}`)!,
      examStore,
      testId,
      scopeKey: STANDING_SCOPE_KEY
    });
    const s1AfterLate = await standingService.executeGetTestStanding({
      callerToken: tokenMap.get(`tok-${s1.uid}`)!,
      examStore,
      testId,
      scopeKey: STANDING_SCOPE_KEY
    });
    const s3AfterLate = await standingService.executeGetTestStanding({
      callerToken: tokenMap.get(`tok-${cohortUsers[2].uid}`)!,
      examStore,
      testId,
      scopeKey: STANDING_SCOPE_KEY
    });

    assert.equal(lateRes.standing.rank, 1);
    assert.equal(lateRes.standing.totalParticipants, 21);
    assert.equal(lateRes.standing.percentile, 100);
    assert.equal(s1AfterLate.standing.rank, 1);
    assert.equal(s1AfterLate.standing.totalParticipants, 21);
    assert.equal(s3AfterLate.standing.rank, 4);
    assert.equal(s3AfterLate.standing.totalParticipants, 21);
    assert.equal(s3AfterLate.standing.percentile, 85.7);

    // 7. Recovery round-trip into isolated emulator-only collection + SHA-256 integrity comparison
    const sourceSnap = await adminDb
      .collection('testAttempts')
      .where('testId', '==', testId)
      .get();
    assert.equal(sourceSnap.size, 21);

    const sourceDigests = new Map<string, string>();
    const recoveryBatch = adminDb.batch();
    for (const d of sourceSnap.docs) {
      const attempt = d.data() as TestAttempt;
      sourceDigests.set(attempt.id, digestAttemptIntegrity(attempt));
      recoveryBatch.set(
        adminDb.collection(recoveryCollection).doc(attempt.id),
        removeUndefinedDeep(attempt)
      );
    }
    await recoveryBatch.commit();

    const recoveredSnap = await adminDb.collection(recoveryCollection).get();
    assert.equal(recoveredSnap.size, sourceSnap.size);
    for (const d of recoveredSnap.docs) {
      const recovered = d.data() as TestAttempt;
      assert.equal(
        digestAttemptIntegrity(recovered),
        sourceDigests.get(recovered.id),
        `Recovery integrity mismatch for attempt ${recovered.id}`
      );
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close(err => (err ? reject(err) : resolve()))
    );
  }
});

test('Teacher workflow regression under real Firestore rules: create -> reject -> revise -> admin approve & publish', async () => {
  const runId = makeRunId();
  const teacherUid = `lr-wf-teacher-${runId}`;
  const adminUid = `lr-wf-admin-${runId}`;
  const studentUid = `lr-wf-student-${runId}`;
  const testId = `lr-wf-test-${runId}`;

  const teacherUser: UserAccount = {
    uid: teacherUid,
    id: teacherUid,
    name: 'Synthetic Approved Teacher',
    email: `${teacherUid}@example.com`,
    role: 'teacher',
    accountStatus: 'Active',
    teacherApprovalStatus: 'Approved',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
  const teacherProfile: TeacherProfile = {
    id: teacherUid,
    name: teacherUser.name,
    email: teacherUser.email,
    status: 'Approved',
    qualification: 'M.Sc',
    specialization: 'Mathematics',
    totalQuestionsCreated: 0,
    totalTestsCreated: 0,
    joinedAt: '2026-01-01T00:00:00.000Z'
  };
  const adminUser: UserAccount = {
    uid: adminUid,
    id: adminUid,
    name: 'Synthetic Admin',
    email: `${adminUid}@example.com`,
    role: 'admin',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
  const studentUser = makeStudentUser(studentUid, 'Workflow Viewer');

  await Promise.all([
    adminDb.collection('users').doc(teacherUid).set(teacherUser),
    adminDb.collection('teacherProfiles').doc(teacherUid).set(teacherProfile),
    adminDb.collection('users').doc(adminUid).set(adminUser),
    adminDb.collection('users').doc(studentUid).set(studentUser)
  ]);

  const teacherDb = testEnv.authenticatedContext(teacherUid, { email: teacherUser.email }).firestore();
  const adminClientDb = testEnv.authenticatedContext(adminUid, { email: adminUser.email }).firestore();
  const studentDb = testEnv.authenticatedContext(studentUid, { email: studentUser.email }).firestore();

  // 1. Approved teacher creates draft/pending test + private keys atomically
  const v1Full: Test = {
    ...makeFiveQuestionPaper(testId, teacherUid, `wf-${runId}`),
    status: 'Pending Approval',
    approvalStatus: 'Pending'
  };
  const v1Split = splitTestForPrivateAnswerKeys(v1Full, '2026-01-01T00:00:00.000Z');
  const createBatch = writeBatch(teacherDb);
  createBatch.set(doc(teacherDb, 'tests', testId), removeUndefinedDeep(v1Split.sanitizedTest));
  createBatch.set(
    doc(teacherDb, 'testAnswerKeys', testId),
    removeUndefinedDeep(v1Split.answerKeyDoc)
  );
  await assertSucceeds(createBatch.commit());

  // Pending test and private keys are hidden from students
  await assertFails(getDoc(doc(studentDb, 'tests', testId)));
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', testId)));

  // 2. Teacher cannot self-publish
  const selfPubBatch = writeBatch(teacherDb);
  selfPubBatch.set(
    doc(teacherDb, 'tests', testId),
    removeUndefinedDeep({ ...v1Split.sanitizedTest, status: 'Published', approvalStatus: 'Approved' })
  );
  selfPubBatch.set(
    doc(teacherDb, 'testAnswerKeys', testId),
    removeUndefinedDeep({ ...v1Split.answerKeyDoc, updatedAt: '2026-01-01T01:00:00.000Z' })
  );
  await assertFails(selfPubBatch.commit());

  // 3. Admin rejects test
  const rejectBatch = writeBatch(adminClientDb);
  rejectBatch.set(
    doc(adminClientDb, 'tests', testId),
    removeUndefinedDeep({
      ...v1Split.sanitizedTest,
      status: 'Rejected',
      approvalStatus: 'Rejected',
      rejectionReason: 'Clarify wording on question 2'
    })
  );
  rejectBatch.set(
    doc(adminClientDb, 'testAnswerKeys', testId),
    removeUndefinedDeep({ ...v1Split.answerKeyDoc, updatedAt: '2026-01-01T02:00:00.000Z' })
  );
  await assertSucceeds(rejectBatch.commit());

  // 4. Teacher revises rejected test and resubmits for approval
  const v2Full: Test = {
    ...makeFiveQuestionPaper(testId, teacherUid, `wf-revised-${runId}`),
    status: 'Pending Approval',
    approvalStatus: 'Pending'
  };
  const v2Split = splitTestForPrivateAnswerKeys(v2Full, '2026-01-01T03:00:00.000Z');
  const reviseBatch = writeBatch(teacherDb);
  reviseBatch.set(doc(teacherDb, 'tests', testId), removeUndefinedDeep(v2Split.sanitizedTest));
  reviseBatch.set(
    doc(teacherDb, 'testAnswerKeys', testId),
    removeUndefinedDeep(v2Split.answerKeyDoc)
  );
  await assertSucceeds(reviseBatch.commit());

  // 5. Admin approves & publishes revised paper
  const publishBatch = writeBatch(adminClientDb);
  publishBatch.set(
    doc(adminClientDb, 'tests', testId),
    removeUndefinedDeep({
      ...v2Split.sanitizedTest,
      status: 'Published',
      approvalStatus: 'Approved',
      approvedBy: adminUid,
      approvedAt: '2026-01-01T04:00:00.000Z'
    })
  );
  publishBatch.set(
    doc(adminClientDb, 'testAnswerKeys', testId),
    removeUndefinedDeep({ ...v2Split.answerKeyDoc, updatedAt: '2026-01-01T04:00:00.000Z' })
  );
  await assertSucceeds(publishBatch.commit());

  // 6. Student can now read sanitized published test, never private answer keys
  await assertSucceeds(getDoc(doc(studentDb, 'tests', testId)));
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', testId)));
});
