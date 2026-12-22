import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import type {
  ImmutableAttemptScorecard,
  Question,
  Test,
  TestAttempt,
  UserAccount
} from '../src/types/quiz.ts';
import { splitTestForPrivateAnswerKeys } from '../src/lib/testAnswerKeys.ts';
import { createApiApp } from './apiApp.ts';
import { createAdminExamStoreForDb, type VerifiedCallerToken } from './firebaseAdmin.ts';

const PROJECT_ID = 'demo-sanskar-spark-flow';
const DEFAULT_EMULATOR_HOST = '127.0.0.1:8080';
const LOOPBACK_HOST_PATTERN = /^127\.0\.0\.1:([1-9][0-9]{0,4})$/;
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const ADMIN_APP_NAME = 'spark-flow-emulator-admin';

function resolveAndAssertLocalEmulatorTarget(): {
  projectId: string;
  host: string;
  port: number;
  hostPort: string;
} {
  assert.match(
    PROJECT_ID,
    /^demo-[a-z0-9-]+$/,
    'Emulator regression test must use a hard-coded demo- project ID.'
  );

  const rawHostPort = process.env.FIRESTORE_EMULATOR_HOST || DEFAULT_EMULATOR_HOST;
  const match = LOOPBACK_HOST_PATTERN.exec(rawHostPort);
  assert.ok(
    match,
    'FIRESTORE_EMULATOR_HOST must be literal 127.0.0.1:<numeric-port> (no hostnames or remote endpoints).'
  );
  const port = Number(match[1]);
  assert.ok(
    Number.isInteger(port) && port >= 1 && port <= 65535,
    'FIRESTORE_EMULATOR_HOST port must be an integer between 1 and 65535.'
  );

  return {
    projectId: PROJECT_ID,
    host: '127.0.0.1',
    port,
    hostPort: `127.0.0.1:${port}`
  };
}

function makeFiveQuestionOfficialTest(testId: string): Test {
  const answers = ['A', 'B', 'C', 'D', 'A'] as const;
  const questions: Question[] = answers.map((correctAnswer, idx) => ({
    id: `q-${idx + 1}`,
    testId,
    statement: `Five-question Spark flow prompt ${idx + 1}`,
    options: { A: 'Choice A', B: 'Choice B', C: 'Choice C', D: 'Choice D' },
    correctAnswer,
    explanation: `Private explanation marker ${idx + 1}`,
    subject: 'Mathematics',
    topic: 'Arithmetic',
    difficulty: 'Medium',
    marks: 2,
    createdBy: 'teacher-1'
  }));

  return {
    id: testId,
    title: 'Spark 5-Question Official Regression Mock',
    description: 'Local Firestore emulator full exam flow verification',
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
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions
  };
}

let testEnv: RulesTestEnvironment;
let adminApp: App;
let adminDb: AdminFirestore;

before(async () => {
  const target = resolveAndAssertLocalEmulatorTarget();
  process.env.FIRESTORE_EMULATOR_HOST = target.hostPort;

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

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
  if (adminApp) {
    await deleteApp(adminApp);
  }
});

test('5-question official exam regression over HTTP API + local Firestore Emulator with real rules and private keys', async () => {
  const fullTest = makeFiveQuestionOfficialTest('spark-emu-5q');
  const split = splitTestForPrivateAnswerKeys(fullTest, '2026-01-01T00:00:00.000Z');

  const student1: UserAccount = {
    uid: 'student-1',
    id: 'student-1',
    name: 'Flow Student One',
    displayName: 'Flow Student One',
    email: 'student1@example.com',
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
  const student2: UserAccount = {
    uid: 'student-2',
    id: 'student-2',
    name: 'Flow Student Two',
    displayName: 'Flow Student Two',
    email: 'student2@example.com',
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };

  await Promise.all([
    adminDb.collection('users').doc('student-1').set(student1),
    adminDb.collection('users').doc('student-2').set(student2),
    adminDb.collection('tests').doc(fullTest.id).set(split.sanitizedTest),
    adminDb.collection('testAnswerKeys').doc(fullTest.id).set(split.answerKeyDoc),
    ...split.candidateChunks.map(chunk =>
      adminDb
        .collection('tests')
        .doc(fullTest.id)
        .collection('candidateChunks')
        .doc(chunk.chunkId)
        .set(chunk.doc)
    )
  ]);

  const mockTokens: Record<string, VerifiedCallerToken> = {
    'mock-tok-s1': {
      uid: 'student-1',
      email: 'student1@example.com',
      emailVerified: true,
      name: 'Flow Student One',
      claims: {}
    },
    'mock-tok-s2': {
      uid: 'student-2',
      email: 'student2@example.com',
      emailVerified: true,
      name: 'Flow Student Two',
      claims: {}
    }
  };

  const app = createApiApp({
    verifyIdToken: async idToken => {
      const token = mockTokens[idToken];
      if (!token) {
        throw new Error('Invalid mock token');
      }
      return token;
    },
    createExamStore: () => createAdminExamStoreForDb(adminDb),
    isAdminSdkConfigured: () => true
  });

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const s1ClientDb = testEnv
      .authenticatedContext('student-1', { email: 'student1@example.com' })
      .firestore();
    const s2ClientDb = testEnv
      .authenticatedContext('student-2', { email: 'student2@example.com' })
      .firestore();

    // Pre-exam direct student access to private answer keys and writes are denied by real rules
    await assertFails(getDoc(doc(s1ClientDb, 'testAnswerKeys', fullTest.id)));
    await assertFails(
      setDoc(doc(s1ClientDb, 'testAnswerKeys', fullTest.id), { tampered: true })
    );
    await assertFails(
      setDoc(doc(s1ClientDb, 'tests', fullTest.id), { status: 'Published', tampered: true })
    );

    // 1. Start official 5-question exam — verify no private answer keys or explanations leak
    const startRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer mock-tok-s1' }
    });
    assert.equal(startRes.status, 200);
    const startText = await startRes.text();
    assert.equal(startText.includes('correctAnswer'), false);
    assert.equal(startText.includes('Private explanation marker'), false);
    const startJson = JSON.parse(startText) as {
      test: { questions: Array<Record<string, unknown>> };
      session: { sessionId: string; startedAt: string; serverDeadlineMs: number };
    };
    assert.equal(startJson.test.questions.length, 5);

    // Active exam session is unreadable and unwritable directly by the student
    await assertFails(getDoc(doc(s1ClientDb, 'examSessions', startJson.session.sessionId)));
    await assertFails(
      setDoc(doc(s1ClientDb, 'examSessions', startJson.session.sessionId), {
        isSubmitted: false
      })
    );

    // Pre-submit review and scorecard are both denied (403)
    const preReview = await fetch(`${baseUrl}/api/exams/${fullTest.id}/review`, {
      headers: { Authorization: 'Bearer mock-tok-s1' }
    });
    assert.equal(preReview.status, 403);
    const preScorecard = await fetch(`${baseUrl}/api/exams/${fullTest.id}/scorecard`, {
      headers: { Authorization: 'Bearer mock-tok-s1' }
    });
    assert.equal(preScorecard.status, 403);

    // 2. Resume active exam session — returns identical session metadata and zero leaked keys
    const resumeRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer mock-tok-s1' }
    });
    assert.equal(resumeRes.status, 200);
    const resumeText = await resumeRes.text();
    assert.equal(resumeText.includes('correctAnswer'), false);
    assert.equal(resumeText.includes('Private explanation marker'), false);
    const resumeJson = JSON.parse(resumeText) as {
      session: { sessionId: string; startedAt: string; serverDeadlineMs: number };
    };
    assert.equal(resumeJson.session.sessionId, startJson.session.sessionId);
    assert.equal(resumeJson.session.startedAt, startJson.session.startedAt);
    assert.equal(resumeJson.session.serverDeadlineMs, startJson.session.serverDeadlineMs);

    // 3. Submit mixed responses:
    //    q-1: 'A' (correct, +2)
    //    q-2: 'B' (correct, +2)
    //    q-3: 'A' (wrong, correct is 'C', -0.5)
    //    q-4: omitted/blank (0)
    //    q-5: 'E' (explicit unattempted option E, 0 penalty)
    //    Total => 2 correct, 1 wrong, 2 unanswered, 3.5 / 10 marks, 66.7% accuracy, 35 points
    const submitRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/submit`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer mock-tok-s1',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        answers: {
          'q-1': 'A',
          'q-2': 'B',
          'q-3': 'A',
          'q-5': 'E'
        },
        questionStates: {
          'q-1': 'answered',
          'q-2': 'answered',
          'q-3': 'answered',
          'q-4': 'not_visited',
          'q-5': 'not_answered'
        },
        obtainedMarks: 999
      })
    });
    assert.equal(submitRes.status, 200);
    const submitData = (await submitRes.json()) as {
      attempt: TestAttempt;
      reviewTest: Test;
    };
    assert.equal(submitData.attempt.correctCount, 2);
    assert.equal(submitData.attempt.wrongCount, 1);
    assert.equal(submitData.attempt.unansweredCount, 2);
    assert.equal(submitData.attempt.obtainedMarks, 3.5);
    assert.equal(submitData.attempt.maxMarks, 10);
    assert.equal(submitData.attempt.accuracy, 66.7);
    assert.equal(submitData.reviewTest.questions[2].correctAnswer, 'C');
    assert.equal(submitData.reviewTest.questions[2].explanation, 'Private explanation marker 3');

    // 4. Duplicate submit and post-submit restart are both rejected with 409
    const duplicateSubmit = await fetch(`${baseUrl}/api/exams/${fullTest.id}/submit`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer mock-tok-s1',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        answers: { 'q-1': 'A', 'q-2': 'B', 'q-3': 'C', 'q-4': 'D', 'q-5': 'A' }
      })
    });
    assert.equal(duplicateSubmit.status, 409);

    const restartAfterSubmit = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer mock-tok-s1' }
    });
    assert.equal(restartAfterSubmit.status, 409);

    // Exactly one attempt, one profile summary, and one leaderboard entry persisted
    const attemptsSnap = await adminDb
      .collection('testAttempts')
      .where('testId', '==', fullTest.id)
      .where('studentId', '==', 'student-1')
      .get();
    assert.equal(attemptsSnap.size, 1);
    assert.equal(attemptsSnap.docs[0].data().obtainedMarks, 3.5);

    const profileSnap = await adminDb.collection('studentProfiles').doc('student-1').get();
    assert.equal(profileSnap.exists, true);
    assert.equal(profileSnap.data()?.lifetimePoints, 35);
    assert.equal(profileSnap.data()?.totalTestsAttempted, 1);

    const lbSnap = await adminDb.collection('leaderboardEntries').doc('student-1').get();
    assert.equal(lbSnap.exists, true);
    assert.equal(lbSnap.data()?.lifetimePoints, 35);
    assert.equal(lbSnap.data()?.testsAttempted, 1);
    assert.equal(lbSnap.data()?.totalCorrect, 2);
    assert.equal(lbSnap.data()?.totalAttemptedQuestions, 3);

    // 5. Cross-user denial & direct student writes blocked under real firestore.rules
    await assertSucceeds(getDoc(doc(s1ClientDb, 'testAttempts', submitData.attempt.id)));
    await assertFails(getDoc(doc(s2ClientDb, 'testAttempts', submitData.attempt.id)));

    await assertFails(
      setDoc(doc(s1ClientDb, 'testAttempts', 'forged-attempt'), {
        id: 'forged-attempt',
        testId: fullTest.id,
        studentId: 'student-1',
        obtainedMarks: 10,
        maxMarks: 10
      })
    );
    await assertFails(
      updateDoc(doc(s1ClientDb, 'testAttempts', submitData.attempt.id), {
        obtainedMarks: 10
      })
    );
    await assertFails(
      updateDoc(doc(s1ClientDb, 'studentProfiles', 'student-1'), {
        lifetimePoints: 9999
      })
    );
    await assertFails(
      updateDoc(doc(s1ClientDb, 'leaderboardEntries', 'student-1'), {
        lifetimePoints: 9999
      })
    );

    // HTTP review + scorecard: owner allowed (200), other student denied (403)
    const ownerReview = await fetch(`${baseUrl}/api/exams/${fullTest.id}/review`, {
      headers: { Authorization: 'Bearer mock-tok-s1' }
    });
    assert.equal(ownerReview.status, 200);

    const otherReview = await fetch(`${baseUrl}/api/exams/${fullTest.id}/review`, {
      headers: { Authorization: 'Bearer mock-tok-s2' }
    });
    assert.equal(otherReview.status, 403);

    const ownerScorecard = await fetch(`${baseUrl}/api/exams/${fullTest.id}/scorecard`, {
      headers: { Authorization: 'Bearer mock-tok-s1' }
    });
    assert.equal(ownerScorecard.status, 200);
    const scorecardText = await ownerScorecard.text();
    assert.equal(scorecardText.includes('Private explanation marker'), false);
    assert.equal(scorecardText.includes('correctAnswer'), false);
    const scorecardJson = JSON.parse(scorecardText) as {
      scorecard: ImmutableAttemptScorecard;
    };
    assert.equal(scorecardJson.scorecard.obtainedMarks, 3.5);
    assert.equal(scorecardJson.scorecard.maxMarks, 10);

    const otherScorecard = await fetch(`${baseUrl}/api/exams/${fullTest.id}/scorecard`, {
      headers: { Authorization: 'Bearer mock-tok-s2' }
    });
    assert.equal(otherScorecard.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close(err => (err ? reject(err) : resolve()))
    );
  }
});
