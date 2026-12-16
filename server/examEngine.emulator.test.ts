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
import { doc, getDoc, updateDoc, setDoc } from 'firebase/firestore';
import type { Question, Test, TestAttempt, UserAccount } from '../src/types/quiz.ts';
import { splitTestForPrivateAnswerKeys } from '../src/lib/testAnswerKeys.ts';
import { createApiApp } from './apiApp.ts';
import { createAdminExamStoreForDb, type VerifiedCallerToken } from './firebaseAdmin.ts';

const PROJECT_ID = 'demo-sanskar-narutoquiz-e2e';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const [EMULATOR_HOSTNAME, EMULATOR_PORT_STR] = EMULATOR_HOST.split(':');

let testEnv: RulesTestEnvironment;
let adminApp: App;
let adminDb: AdminFirestore;

function makeChunked50QuestionTest(testId: string): Test {
  const questions: Question[] = Array.from({ length: 50 }, (_, idx) => ({
    id: `q-${idx}`,
    testId,
    statement: `Emulator question ${idx + 1}`,
    options: { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
    correctAnswer: (['A', 'B', 'C', 'D'] as const)[idx % 4],
    explanation: `Secret rationale ${idx + 1}`,
    subject: 'Physics',
    topic: 'Mechanics',
    difficulty: 'Medium',
    marks: 2,
    createdBy: 'teacher-1'
  }));

  return {
    id: testId,
    title: '50-Question Chunked Official Mock',
    description: 'Real Firestore emulator exam flow test',
    category: 'Mock Test',
    subject: 'Physics',
    topic: 'Mechanics',
    durationMinutes: 60,
    totalQuestions: 50,
    maxMarks: 100,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions
  };
}

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  }
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: EMULATOR_HOSTNAME || '127.0.0.1',
      port: EMULATOR_PORT_STR ? Number(EMULATOR_PORT_STR) : 8080
    }
  });

  const existing = getApps().find(a => a.name === 'emulator-e2e-admin');
  adminApp = existing || initializeApp({ projectId: PROJECT_ID }, 'emulator-e2e-admin');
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

test('Real AdminSdkExamStore + Real Firestore Rules E2E: chunked 50-question start, concurrency conflict protection, grading, and leaderboard integrity', async () => {
  const full50 = makeChunked50QuestionTest('emu-chunked-50');
  const split = splitTestForPrivateAnswerKeys(full50, '2026-01-01T00:00:00.000Z');
  assert.equal(split.candidateChunks.length, 2);

  // Seed users + chunked test + private answer keys via Admin SDK
  const student1User: UserAccount = {
    uid: 'student-1',
    id: 'student-1',
    name: 'E2E Student One',
    displayName: 'E2E Student One',
    email: 'student1@example.com',
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
  const student2User: UserAccount = {
    uid: 'student-2',
    id: 'student-2',
    name: 'E2E Student Two',
    displayName: 'E2E Student Two',
    email: 'student2@example.com',
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };

  await Promise.all([
    adminDb.collection('users').doc('student-1').set(student1User),
    adminDb.collection('users').doc('student-2').set(student2User),
    adminDb.collection('tests').doc(full50.id).set(split.sanitizedTest),
    adminDb.collection('testAnswerKeys').doc(full50.id).set(split.answerKeyDoc),
    ...split.candidateChunks.map(chunk =>
      adminDb
        .collection('tests')
        .doc(full50.id)
        .collection('candidateChunks')
        .doc(chunk.chunkId)
        .set(chunk.doc)
    )
  ]);

  const tokens: Record<string, VerifiedCallerToken> = {
    'tok-s1': { uid: 'student-1', email: 'student1@example.com', emailVerified: true, name: 'E2E Student One', claims: {} },
    'tok-s2': { uid: 'student-2', email: 'student2@example.com', emailVerified: true, name: 'E2E Student Two', claims: {} }
  };

  const app = createApiApp({
    verifyIdToken: async tok => {
      if (!tokens[tok]) throw new Error('Invalid token');
      return tokens[tok];
    },
    createExamStore: () => createAdminExamStoreForDb(adminDb),
    isAdminSdkConfigured: () => true
  });

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const s1ClientDb = testEnv.authenticatedContext('student-1', { email: 'student1@example.com' }).firestore();
    const s2ClientDb = testEnv.authenticatedContext('student-2', { email: 'student2@example.com' }).firestore();

    // 1. Rules prevent client from reading answer keys directly
    await assertFails(getDoc(doc(s1ClientDb, 'testAnswerKeys', full50.id)));

    // 2. HTTP /start assembles all 50 questions from candidateChunks without leaking keys
    const startRes = await fetch(`${baseUrl}/api/exams/${full50.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-s1' }
    });
    assert.equal(startRes.status, 200);
    const startJson = (await startRes.json()) as {
      test: { questions: Array<Record<string, unknown>> };
      session: { sessionId: string; serverDeadlineMs: number };
    };
    assert.equal(startJson.test.questions.length, 50);
    assert.equal(JSON.stringify(startJson.test).includes('Secret rationale'), false);

    // Real Firestore rules block direct client read of active examSessions
    await assertFails(getDoc(doc(s1ClientDb, 'examSessions', startJson.session.sessionId)));

    // Pre-submit review is 403
    const preReview = await fetch(`${baseUrl}/api/exams/${full50.id}/review`, {
      headers: { Authorization: 'Bearer tok-s1' }
    });
    assert.equal(preReview.status, 403);

    // 3. Concurrent HTTP /submit races hit real Firestore transactions in AdminSdkExamStore
    // q-0..q-9 correct (+20), q-10..q-11 wrong (-1), q-12 Option E (0), remaining 37 omitted => 19 marks
    const answers: Record<string, string> = {};
    for (let i = 0; i < 10; i++) {
      answers[`q-${i}`] = (['A', 'B', 'C', 'D'] as const)[i % 4];
    }
    answers['q-10'] = 'A'; // correct is C
    answers['q-11'] = 'A'; // correct is D
    answers['q-12'] = 'E'; // Option E -> 0 penalty

    const concurrentSubmits = await Promise.all(
      [0, 1, 2].map(() =>
        fetch(`${baseUrl}/api/exams/${full50.id}/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
          body: JSON.stringify({
            answers,
            questionStates: { 'q-0': 'answered', 'q-12': 'not_answered' },
            obtainedMarks: 999
          })
        })
      )
    );

    const submitStatuses = concurrentSubmits.map(r => r.status).sort();
    assert.deepEqual(submitStatuses, [200, 409, 409]);

    const winResponse = concurrentSubmits.find(r => r.status === 200)!;
    const winData = (await winResponse.json()) as { attempt: TestAttempt; reviewTest: Test };
    assert.equal(winData.attempt.correctCount, 10);
    assert.equal(winData.attempt.wrongCount, 2);
    assert.equal(winData.attempt.unansweredCount, 38);
    assert.equal(winData.attempt.obtainedMarks, 19);
    assert.equal(winData.attempt.maxMarks, 100);
    assert.equal(winData.reviewTest.questions[49].correctAnswer, 'B');

    // Verify single attempt, profile, and leaderboard entry persisted in real Emulator Firestore
    const attemptsSnap = await adminDb
      .collection('testAttempts')
      .where('testId', '==', full50.id)
      .where('studentId', '==', 'student-1')
      .get();
    assert.equal(attemptsSnap.size, 1);

    const lbSnap = await adminDb.collection('leaderboardEntries').doc('student-1').get();
    assert.equal(lbSnap.exists, true);
    assert.equal(lbSnap.data()?.lifetimePoints, 190);
    assert.equal(lbSnap.data()?.testsAttempted, 1);

    // 4. Under real firestore.rules: owner can read own attempt, other student cannot; owner cannot inflate score
    await assertSucceeds(getDoc(doc(s1ClientDb, 'testAttempts', winData.attempt.id)));
    await assertFails(getDoc(doc(s2ClientDb, 'testAttempts', winData.attempt.id)));
    await assertFails(
      setDoc(doc(s1ClientDb, 'testAttempts', 'tamper-attempt'), {
        id: 'tamper-attempt',
        testId: full50.id,
        studentId: 'student-1',
        obtainedMarks: 100,
        maxMarks: 100
      })
    );
    await assertFails(
      updateDoc(doc(s1ClientDb, 'leaderboardEntries', 'student-1'), { lifetimePoints: 999999 })
    );
    await assertSucceeds(
      updateDoc(doc(s1ClientDb, 'leaderboardEntries', 'student-1'), {
        name: 'Naruto Updated Display',
        updatedAt: '2026-01-01T02:00:00.000Z'
      })
    );

    // 5. Post-submit /review returns 200 for student-1 and 403 for student-2
    const okReview = await fetch(`${baseUrl}/api/exams/${full50.id}/review`, {
      headers: { Authorization: 'Bearer tok-s1' }
    });
    assert.equal(okReview.status, 200);

    const deniedReview = await fetch(`${baseUrl}/api/exams/${full50.id}/review`, {
      headers: { Authorization: 'Bearer tok-s2' }
    });
    assert.equal(deniedReview.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  }
});

test('Full Teacher authoring under real Firestore Rules -> unpublished student block -> Admin publish -> Student 50Q exam completion & review', async () => {
  const { writeBatch } = await import('firebase/firestore');

  await Promise.all([
    adminDb.collection('users').doc('teacher-1').set({
      uid: 'teacher-1',
      id: 'teacher-1',
      name: 'Faculty Teacher One',
      displayName: 'Faculty Teacher One',
      email: 'teacher1@example.com',
      role: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }),
    adminDb.collection('teacherProfiles').doc('teacher-1').set({
      id: 'teacher-1',
      name: 'Faculty Teacher One',
      email: 'teacher1@example.com',
      status: 'Approved'
    }),
    adminDb.collection('users').doc('admin-1').set({
      uid: 'admin-1',
      id: 'admin-1',
      name: 'Platform Admin',
      displayName: 'Platform Admin',
      email: 'admin1@example.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }),
    adminDb.collection('users').doc('student-1').set({
      uid: 'student-1',
      id: 'student-1',
      name: 'Candidate One',
      displayName: 'Candidate One',
      email: 'student1@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }),
    adminDb.collection('users').doc('student-2').set({
      uid: 'student-2',
      id: 'student-2',
      name: 'Candidate Two',
      displayName: 'Candidate Two',
      email: 'student2@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
  ]);

  const tokens: Record<string, VerifiedCallerToken> = {
    'tok-s1': { uid: 'student-1', email: 'student1@example.com', emailVerified: true, name: 'Candidate One', claims: {} },
    'tok-s2': { uid: 'student-2', email: 'student2@example.com', emailVerified: true, name: 'Candidate Two', claims: {} }
  };

  const app = createApiApp({
    verifyIdToken: async tok => {
      if (!tokens[tok]) throw new Error('Invalid token');
      return tokens[tok];
    },
    createExamStore: () => createAdminExamStoreForDb(adminDb),
    isAdminSdkConfigured: () => true
  });

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const teacherDb = testEnv.authenticatedContext('teacher-1', { email: 'teacher1@example.com' }).firestore();
    const adminClientDb = testEnv.authenticatedContext('admin-1', { email: 'admin1@example.com' }).firestore();
    const s1ClientDb = testEnv.authenticatedContext('student-1', { email: 'student1@example.com' }).firestore();

    // 1. Approved Teacher authors a 50-question 'Pending Approval' chunked test via real client Firestore Rules
    const authoredFull: Test = {
      ...makeChunked50QuestionTest('teacher-authored-50'),
      status: 'Pending Approval',
      approvalStatus: 'Pending'
    };
    const split = splitTestForPrivateAnswerKeys(authoredFull, '2026-02-01T00:00:00.000Z');
    const batch = writeBatch(teacherDb);
    batch.set(doc(teacherDb, 'tests', authoredFull.id), split.sanitizedTest);
    batch.set(doc(teacherDb, 'testAnswerKeys', authoredFull.id), split.answerKeyDoc);
    for (const chunk of split.candidateChunks) {
      batch.set(doc(teacherDb, 'tests', authoredFull.id, 'candidateChunks', chunk.chunkId), chunk.doc);
    }
    await assertSucceeds(batch.commit());

    // 2. While Pending Approval: student CANNOT read test/chunks via Rules AND HTTP /start fails with 403
    await assertFails(getDoc(doc(s1ClientDb, 'tests', authoredFull.id)));
    await assertFails(getDoc(doc(s1ClientDb, 'tests', authoredFull.id, 'candidateChunks', '0')));
    const blockedStart = await fetch(`${baseUrl}/api/exams/${authoredFull.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-s1' }
    });
    assert.equal(blockedStart.status, 403);

    // 3. Admin publishes the teacher-authored test via real client Firestore Rules
    await assertSucceeds(
      updateDoc(doc(adminClientDb, 'tests', authoredFull.id), {
        status: 'Published',
        approvalStatus: 'Approved',
        approvedBy: 'admin-1',
        approvedAt: '2026-02-01T01:00:00.000Z'
      })
    );

    // 4. Student reads published chunks via Rules (no secrets), starts & submits exam, gets graded review + leaderboard
    const pubChunk0 = await assertSucceeds(getDoc(doc(s1ClientDb, 'tests', authoredFull.id, 'candidateChunks', '0')));
    assert.equal(JSON.stringify(pubChunk0.data()).includes('correctAnswer'), false);

    const okStart = await fetch(`${baseUrl}/api/exams/${authoredFull.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-s1' }
    });
    assert.equal(okStart.status, 200);
    const started = (await okStart.json()) as { test: { questions: unknown[] } };
    assert.equal(started.test.questions.length, 50);

    const submitRes = await fetch(`${baseUrl}/api/exams/${authoredFull.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
      body: JSON.stringify({
        answers: { 'q-0': 'A', 'q-1': 'B', 'q-2': 'C', 'q-3': 'D', 'q-4': 'E' },
        questionStates: { 'q-0': 'answered', 'q-4': 'not_answered' }
      })
    });
    assert.equal(submitRes.status, 200);
    const submitted = (await submitRes.json()) as { attempt: TestAttempt };
    assert.equal(submitted.attempt.correctCount, 4);
    assert.equal(submitted.attempt.obtainedMarks, 8);

    const s1Review = await fetch(`${baseUrl}/api/exams/${authoredFull.id}/review`, {
      headers: { Authorization: 'Bearer tok-s1' }
    });
    assert.equal(s1Review.status, 200);

    const s2Review = await fetch(`${baseUrl}/api/exams/${authoredFull.id}/review`, {
      headers: { Authorization: 'Bearer tok-s2' }
    });
    assert.equal(s2Review.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  }
});

test('Suspended student is blocked across /start, mid-exam suspension before /submit, and post-submit /review on real Emulator Firestore', async () => {
  const full50 = makeChunked50QuestionTest('emu-susp-test');
  const split = splitTestForPrivateAnswerKeys(full50, '2026-01-01T00:00:00.000Z');

  await Promise.all([
    adminDb.collection('users').doc('student-active').set({
      uid: 'student-active',
      id: 'student-active',
      name: 'Active Candidate',
      email: 'active@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    }),
    adminDb.collection('users').doc('student-suspended').set({
      uid: 'student-suspended',
      id: 'student-suspended',
      name: 'Suspended Candidate',
      email: 'susp@example.com',
      role: 'student',
      accountStatus: 'Suspended',
      teacherApprovalStatus: 'None'
    }),
    adminDb.collection('tests').doc(full50.id).set(split.sanitizedTest),
    adminDb.collection('testAnswerKeys').doc(full50.id).set(split.answerKeyDoc),
    ...split.candidateChunks.map(chunk =>
      adminDb
        .collection('tests')
        .doc(full50.id)
        .collection('candidateChunks')
        .doc(chunk.chunkId)
        .set(chunk.doc)
    )
  ]);

  const tokens: Record<string, VerifiedCallerToken> = {
    'tok-active': { uid: 'student-active', email: 'active@example.com', emailVerified: true, name: 'Active', claims: {} },
    'tok-susp': { uid: 'student-suspended', email: 'susp@example.com', emailVerified: true, name: 'Suspended', claims: {} }
  };

  const app = createApiApp({
    verifyIdToken: async tok => {
      if (!tokens[tok]) throw new Error('Invalid token');
      return tokens[tok];
    },
    createExamStore: () => createAdminExamStoreForDb(adminDb),
    isAdminSdkConfigured: () => true
  });

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Pre-suspended student cannot /start
    const deniedStart = await fetch(`${baseUrl}/api/exams/${full50.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-susp' }
    });
    assert.equal(deniedStart.status, 403);

    // 2. Active student starts exam, then is suspended mid-exam -> /submit fails with 403 and writes nothing
    const okStart = await fetch(`${baseUrl}/api/exams/${full50.id}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-active' }
    });
    assert.equal(okStart.status, 200);

    await adminDb.collection('users').doc('student-active').update({ accountStatus: 'Suspended' });

    const deniedSubmit = await fetch(`${baseUrl}/api/exams/${full50.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-active' },
      body: JSON.stringify({ answers: { 'q-0': 'A' }, questionStates: { 'q-0': 'answered' } })
    });
    assert.equal(deniedSubmit.status, 403);

    const attemptsBeforeReactivate = await adminDb
      .collection('testAttempts')
      .where('studentId', '==', 'student-active')
      .get();
    assert.equal(attemptsBeforeReactivate.size, 0);

    // 3. Reactivated student can submit (200); if suspended afterward, /review is blocked (403)
    await adminDb.collection('users').doc('student-active').update({ accountStatus: 'Active' });
    const okSubmit = await fetch(`${baseUrl}/api/exams/${full50.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-active' },
      body: JSON.stringify({ answers: { 'q-0': 'A' }, questionStates: { 'q-0': 'answered' } })
    });
    assert.equal(okSubmit.status, 200);

    await adminDb.collection('users').doc('student-active').update({ accountStatus: 'Suspended' });
    const deniedReview = await fetch(`${baseUrl}/api/exams/${full50.id}/review`, {
      headers: { Authorization: 'Bearer tok-active' }
    });
    assert.equal(deniedReview.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  }
});


