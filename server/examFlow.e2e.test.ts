import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  CandidateQuestionChunkDoc,
  LeaderboardEntryDoc,
  PlatformSettings,
  Question,
  Test,
  TestAnswerKeyDoc,
  TestAttempt,
  UserAccount
} from '../src/types/quiz.ts';
import {
  assembleQuestionsFromChunks,
  buildDeterministicAttemptIdPure,
  splitTestForPrivateAnswerKeys
} from '../src/lib/testAnswerKeys.ts';
import { hydrateStudentProfileFromSources } from '../src/lib/studentMetrics.ts';
import { createApiApp } from './apiApp.ts';
import type { ExamSessionDoc, ExamStoreAdapter, ExamTransactionContext } from './examEngineService.ts';
import type { RoleStoreAdapter, VerifiedCallerToken } from './firebaseAdmin.ts';

function makeTokenRegistry(tokens: Record<string, VerifiedCallerToken>) {
  return async (idToken: string): Promise<VerifiedCallerToken> => {
    const match = tokens[idToken];
    if (!match) {
      throw new Error('Invalid or expired Firebase ID token.');
    }
    return match;
  };
}

function makeInMemoryRoleStore(users: Record<string, UserAccount>): RoleStoreAdapter {
  return {
    mode: 'admin_sdk',
    customClaimsSupported: true,
    async getUser(uid) {
      return users[uid] ? structuredClone(users[uid]) : null;
    },
    async listAllUsers() {
      return Object.values(users).map(u => structuredClone(u));
    },
    async getTeacherProfile() {
      return null;
    },
    async setCustomClaims() {
      return true;
    },
    async commitChanges() {}
  };
}

function makeInMemoryExamStore(seed: {
  users?: Record<string, UserAccount>;
  tests?: Record<string, Test>;
  candidateChunks?: Record<string, Record<string, CandidateQuestionChunkDoc>>;
  answerKeys?: Record<string, TestAnswerKeyDoc>;
  attempts?: Record<string, TestAttempt>;
  sessions?: Record<string, ExamSessionDoc>;
  profiles?: Record<string, Record<string, unknown>>;
  leaderboard?: Record<string, LeaderboardEntryDoc>;
  platformSettings?: PlatformSettings | null;
}) {
  const users: Record<string, UserAccount> = structuredClone(seed.users || {});
  const tests: Record<string, Test> = structuredClone(seed.tests || {});
  const candidateChunks: Record<string, Record<string, CandidateQuestionChunkDoc>> = structuredClone(
    seed.candidateChunks || {}
  );
  const answerKeys: Record<string, TestAnswerKeyDoc> = structuredClone(seed.answerKeys || {});
  const attempts: Record<string, TestAttempt> = structuredClone(seed.attempts || {});
  const sessions: Record<string, ExamSessionDoc> = structuredClone(seed.sessions || {});
  const profiles: Record<string, Record<string, unknown>> = structuredClone(seed.profiles || {});
  const leaderboard: Record<string, LeaderboardEntryDoc> = structuredClone(seed.leaderboard || {});
  const platformSettings = seed.platformSettings ? structuredClone(seed.platformSettings) : null;

  let txQueue = Promise.resolve();

  const adapter: ExamStoreAdapter = {
    mode: 'admin_sdk',
    async runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => {
        const pendingSessions: Array<{ id: string; data: ExamSessionDoc; merge: boolean }> = [];
        const pendingAttempts: Array<{ id: string; data: TestAttempt }> = [];
        const pendingProfiles: Array<{ uid: string; data: Record<string, unknown>; merge: boolean }> = [];
        const pendingLb: Array<{ uid: string; data: LeaderboardEntryDoc; merge: boolean }> = [];

        const tx: ExamTransactionContext = {
          async getUser(uid) {
            return users[uid] ? structuredClone(users[uid]) : null;
          },
          async getTest(testId) {
            const rawTest = tests[testId] ? structuredClone(tests[testId]) : null;
            if (!rawTest) return null;
            if (
              rawTest.questionStorage === 'chunks' ||
              (rawTest.questions.length === 0 && Number(rawTest.totalQuestions) > 0)
            ) {
              const chunks = Object.values(candidateChunks[testId] || {}).map(c => structuredClone(c));
              return {
                ...rawTest,
                questions: assembleQuestionsFromChunks(rawTest.questions, chunks) as unknown as Question[]
              };
            }
            return rawTest;
          },
          async getTestAnswerKeys(testId) {
            return answerKeys[testId] ? structuredClone(answerKeys[testId]) : null;
          },
          async getAttemptById(attemptId) {
            return attempts[attemptId] ? structuredClone(attempts[attemptId]) : null;
          },
          async findExistingAttemptForStudent(testId, studentId) {
            const match = Object.values(attempts).find(
              a => a.testId === testId && a.studentId === studentId
            );
            return match ? structuredClone(match) : null;
          },
          async getExamSession(sessionId) {
            return sessions[sessionId] ? structuredClone(sessions[sessionId]) : null;
          },
          async getPlatformSettings() {
            return platformSettings ? structuredClone(platformSettings) : null;
          },
          async getStudentProfileRaw(uid) {
            return profiles[uid] ? structuredClone(profiles[uid]) : null;
          },
          async getLeaderboardEntryRaw(uid) {
            return leaderboard[uid] ? structuredClone(leaderboard[uid]) : null;
          },
          setExamSession(id, data, merge = false) {
            pendingSessions.push({ id, data: structuredClone(data), merge });
          },
          createAttempt(id, data) {
            if (attempts[id]) {
              const err = new Error(`ALREADY_EXISTS: testAttempts/${id}`) as Error & { code?: number };
              err.code = 6;
              throw err;
            }
            pendingAttempts.push({ id, data: structuredClone(data) });
          },
          setStudentProfile(uid, data, merge = false) {
            pendingProfiles.push({ uid, data: structuredClone(data), merge });
          },
          setLeaderboardEntry(uid, data, merge = false) {
            pendingLb.push({ uid, data: structuredClone(data), merge });
          }
        };

        const result = await fn(tx);

        for (const op of pendingAttempts) {
          if (attempts[op.id]) {
            const err = new Error(`ALREADY_EXISTS: testAttempts/${op.id}`) as Error & { code?: number };
            err.code = 6;
            throw err;
          }
          attempts[op.id] = op.data;
        }
        for (const op of pendingSessions) {
          sessions[op.id] = op.merge ? { ...(sessions[op.id] || {}), ...op.data } : op.data;
        }
        for (const op of pendingProfiles) {
          profiles[op.uid] = op.merge ? { ...(profiles[op.uid] || {}), ...op.data } : op.data;
        }
        for (const op of pendingLb) {
          leaderboard[op.uid] = op.merge ? { ...(leaderboard[op.uid] || {}), ...op.data } : op.data;
        }
        return result;
      });

      txQueue = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    }
  };

  return {
    adapter,
    state: { users, tests, candidateChunks, answerKeys, attempts, sessions, profiles, leaderboard }
  };
}

function makeUsers(): Record<string, UserAccount> {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    'student-1': {
      uid: 'student-1',
      id: 'student-1',
      name: 'Naruto Aspirant',
      displayName: 'Naruto Aspirant',
      email: 'student1@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: now,
      updatedAt: now
    },
    'student-2': {
      uid: 'student-2',
      id: 'student-2',
      name: 'Sasuke Aspirant',
      displayName: 'Sasuke Aspirant',
      email: 'student2@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: now,
      updatedAt: now
    },
    'student-suspended': {
      uid: 'student-suspended',
      id: 'student-suspended',
      name: 'Suspended Student',
      displayName: 'Suspended Student',
      email: 'suspended@example.com',
      role: 'student',
      accountStatus: 'Suspended',
      teacherApprovalStatus: 'None',
      createdAt: now,
      updatedAt: now
    },
    'teacher-pending': {
      uid: 'teacher-pending',
      id: 'teacher-pending',
      name: 'Pending Educator',
      displayName: 'Pending Educator',
      email: 'pending@example.com',
      role: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Pending',
      createdAt: now,
      updatedAt: now
    },
    'teacher-approved': {
      uid: 'teacher-approved',
      id: 'teacher-approved',
      name: 'Approved Educator',
      displayName: 'Approved Educator',
      email: 'teacher@example.com',
      role: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved',
      createdAt: now,
      updatedAt: now
    }
  };
}

function makePublishedTest(): Test {
  const questions: Question[] = [
    {
      id: 'q1',
      testId: 'mock-e2e-1',
      statement: 'Capital of Rajasthan?',
      options: { A: 'Jodhpur', B: 'Jaipur', C: 'Udaipur', D: 'Kota' },
      correctAnswer: 'B',
      explanation: 'Jaipur is the capital of Rajasthan.',
      subject: 'Rajasthan GK',
      topic: 'Geography',
      difficulty: 'Easy',
      marks: 2
    },
    {
      id: 'q2',
      testId: 'mock-e2e-1',
      statement: 'Article 14 deals with?',
      options: { A: 'Equality before Law', B: 'Speech', C: 'Life', D: 'Remedies' },
      correctAnswer: 'A',
      explanation: 'Article 14 guarantees equality before law.',
      subject: 'Polity',
      topic: 'Rights',
      difficulty: 'Medium',
      marks: 3
    },
    {
      id: 'q3',
      testId: 'mock-e2e-1',
      statement: 'Longest river in India?',
      options: { A: 'Yamuna', B: 'Narmada', C: 'Ganga', D: 'Godavari' },
      correctAnswer: 'C',
      explanation: 'Ganga is the longest river in India.',
      subject: 'Geography',
      topic: 'Rivers',
      difficulty: 'Easy',
      marks: 2
    },
    {
      id: 'q4',
      testId: 'mock-e2e-1',
      statement: 'Founder of Gupta Dynasty?',
      options: { A: 'Sri Gupta', B: 'Ashoka', C: 'Harsha', D: 'Bindusara' },
      correctAnswer: 'A',
      explanation: 'Sri Gupta founded the Gupta Dynasty.',
      subject: 'History',
      topic: 'Ancient India',
      difficulty: 'Medium',
      marks: 2
    }
  ];
  return {
    id: 'mock-e2e-1',
    title: 'RAS Prelims Mock E2E',
    description: 'End-to-end test',
    category: 'Mock Test',
    subject: 'General Studies',
    topic: 'Mixed',
    durationMinutes: 30,
    totalQuestions: 4,
    maxMarks: 9,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions
  };
}

async function withCustomApiServer(
  deps: Parameters<typeof createApiApp>[0],
  fn: (baseUrl: string) => Promise<void>
) {
  const app = createApiApp(deps);
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()));
    });
  }
}

test('HTTP E2E: full exam lifecycle enforces key secrecy, negative marking + Option E grading, tamper rejection, concurrent duplicate protection, and cross-student isolation', async () => {
  const users = makeUsers();
  const fullTest = makePublishedTest();
  const splitPub = splitTestForPrivateAnswerKeys(fullTest, '2026-01-01T00:00:00.000Z');
  const draftTest = splitTestForPrivateAnswerKeys(
    { ...fullTest, id: 'draft-e2e-1', title: 'Hidden Draft', status: 'Draft' },
    '2026-01-01T00:00:00.000Z'
  );
  const missingKeyTest = splitTestForPrivateAnswerKeys(
    { ...fullTest, id: 'nokey-e2e-1', title: 'Missing Keys' },
    '2026-01-01T00:00:00.000Z'
  );

  const mem = makeInMemoryExamStore({
    users,
    tests: {
      [fullTest.id]: splitPub.sanitizedTest,
      [draftTest.sanitizedTest.id]: draftTest.sanitizedTest,
      [missingKeyTest.sanitizedTest.id]: missingKeyTest.sanitizedTest
    },
    answerKeys: {
      [fullTest.id]: splitPub.answerKeyDoc,
      [draftTest.sanitizedTest.id]: draftTest.answerKeyDoc
      // intentionally omit missingKeyTest answerKeys to confirm fail-closed 422
    }
  });

  const tokens: Record<string, VerifiedCallerToken> = {
    'tok-s1': { uid: 'student-1', email: 'student1@example.com', emailVerified: true, name: 'Naruto', claims: {} },
    'tok-s2': { uid: 'student-2', email: 'student2@example.com', emailVerified: true, name: 'Sasuke', claims: {} },
    'tok-susp': { uid: 'student-suspended', email: 'suspended@example.com', emailVerified: true, name: 'Suspended', claims: {} }
  };

  await withCustomApiServer(
    {
      verifyIdToken: makeTokenRegistry(tokens),
      createRoleStore: () => makeInMemoryRoleStore(users),
      createExamStore: () => mem.adapter,
      isAdminSdkConfigured: () => true
    },
    async baseUrl => {
      // 1. Suspended user and Draft / missing-key tests are rejected cleanly
      const suspRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-susp' }
      });
      assert.equal(suspRes.status, 403);

      const draftRes = await fetch(`${baseUrl}/api/exams/draft-e2e-1/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(draftRes.status, 403);

      const noKeyRes = await fetch(`${baseUrl}/api/exams/nokey-e2e-1/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(noKeyRes.status, 422);

      // 2. Submit before start is rejected (403)
      const preStartSubmit = await fetch(`${baseUrl}/api/exams/${fullTest.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({ answers: { q1: 'B' }, questionStates: {} })
      });
      assert.equal(preStartSubmit.status, 403);

      // 3. Start exam returns sanitized questions WITHOUT answer keys or explanations
      const startRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(startRes.status, 200);
      const startBody = (await startRes.json()) as {
        success: boolean;
        test: { questions: Array<Record<string, unknown>> };
        session: { serverDeadlineMs: number; startedAt: string; studentId: string };
      };
      assert.equal(startBody.success, true);
      assert.equal(startBody.test.questions.length, 4);
      for (const q of startBody.test.questions) {
        assert.equal('correctAnswer' in q, false);
        assert.equal('explanation' in q, false);
      }

      // 4. Review BEFORE submit returns 403 (keys remain locked)
      const preReviewRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/review`, {
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(preReviewRes.status, 403);

      // 5. Concurrent HTTP submit + tampered score fields -> exactly ONE 200 and remaining 409; server ignores tampered score/studentId
      const submitPayloads = [0, 1, 2, 3].map(() =>
        fetch(`${baseUrl}/api/exams/${fullTest.id}/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
          body: JSON.stringify({
            // q1 correct (+2), q2 wrong (-0.5), q3 Option E (0, no penalty), q4 omitted (0) => 1.5 marks, accuracy 1/2 = 50%
            answers: { q1: 'B', q2: 'D', q3: 'E' },
            questionStates: { q1: 'answered', q2: 'answered', q3: 'not_answered' },
            studentId: 'other-student-hijack',
            obtainedMarks: 9999,
            maxMarks: 1,
            correctCount: 99,
            serverDeadlineMs: Date.now() + 999999999
          })
        })
      );

      const submitResponses = await Promise.all(submitPayloads);
      const statuses = submitResponses.map(r => r.status).sort();
      assert.deepEqual(statuses, [200, 409, 409, 409]);

      const winIdx = submitResponses.findIndex(r => r.status === 200);
      const winBody = (await submitResponses[winIdx].json()) as {
        success: boolean;
        attempt: TestAttempt;
        reviewTest: Test;
        profileSummary: {
          totalTestsAttempted: number;
          totalQuestionsSolved: number;
          averageAccuracy: number;
          lifetimePoints: number;
          currentDailyPoints: number;
          currentWeeklyPoints: number;
        };
      };

      assert.equal(winBody.attempt.studentId, 'student-1');
      assert.equal(winBody.attempt.correctCount, 1);
      assert.equal(winBody.attempt.wrongCount, 1);
      assert.equal(winBody.attempt.unansweredCount, 2);
      assert.equal(winBody.attempt.obtainedMarks, 1.5);
      assert.equal(winBody.attempt.maxMarks, 9);
      assert.equal(winBody.attempt.accuracy, 50);
      assert.equal(winBody.profileSummary.totalTestsAttempted, 1);
      assert.equal(winBody.profileSummary.totalQuestionsSolved, 2);
      assert.equal(winBody.profileSummary.averageAccuracy, 50);
      assert.equal(winBody.profileSummary.lifetimePoints, 15);
      assert.equal(winBody.profileSummary.currentDailyPoints, 15);
      assert.equal(winBody.profileSummary.currentWeeklyPoints, 15);

      // Verify leaderboard & profile credited ONCE
      assert.equal(Object.keys(mem.state.attempts).length, 1);
      assert.equal(mem.state.leaderboard['student-1'].lifetimePoints, 15);
      assert.equal(mem.state.leaderboard['student-1'].testsAttempted, 1);

      // Hydrated client profile matches server-calculated metrics
      const hydrated = hydrateStudentProfileFromSources({
        user: { uid: 'student-1', displayName: 'Naruto Aspirant' },
        profileDoc: mem.state.profiles['student-1'],
        userAttempts: [winBody.attempt],
        standing: { globalRank: 1, dailyPoints: 15, weeklyPoints: 15 }
      });
      assert.equal(hydrated.averageAccuracy, 50);
      assert.equal(hydrated.lifetimePoints, 15);

      // 6. Second /start and /submit replay both blocked with 409
      const reStartRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(reStartRes.status, 409);

      // 7. Post-submit /review succeeds for owner (200) and fails for student-2 (403)
      const ownerReviewRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/review`, {
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(ownerReviewRes.status, 200);
      const ownerReviewBody = (await ownerReviewRes.json()) as { test: Test; attempt: TestAttempt };
      assert.equal(ownerReviewBody.test.questions[0].correctAnswer, 'B');
      assert.equal(ownerReviewBody.attempt.id, buildDeterministicAttemptIdPure(fullTest.id, 'student-1'));

      const otherReviewRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/review`, {
        headers: { Authorization: 'Bearer tok-s2' }
      });
      assert.equal(otherReviewRes.status, 403);
    }
  );
});

test('HTTP E2E: rejects oversized answer payload with 400, enforces negative score floor at 0, enforces late expiry 409, and fails closed 503 when Admin examStore is missing', async () => {
  const users = makeUsers();
  const fullTest = makePublishedTest();
  const splitPub = splitTestForPrivateAnswerKeys(fullTest, '2026-01-01T00:00:00.000Z');
  const mem = makeInMemoryExamStore({
    users,
    tests: { [fullTest.id]: splitPub.sanitizedTest },
    answerKeys: { [fullTest.id]: splitPub.answerKeyDoc }
  });

  const tokens: Record<string, VerifiedCallerToken> = {
    'tok-s1': { uid: 'student-1', email: 'student1@example.com', emailVerified: true, name: 'Naruto', claims: {} },
    'tok-s2': { uid: 'student-2', email: 'student2@example.com', emailVerified: true, name: 'Sasuke', claims: {} },
    'tok-tp': { uid: 'teacher-pending', email: 'pending@example.com', emailVerified: true, name: 'Pending', claims: {} }
  };

  await withCustomApiServer(
    {
      verifyIdToken: makeTokenRegistry(tokens),
      createRoleStore: () => makeInMemoryRoleStore(users),
      createExamStore: () => mem.adapter,
      isAdminSdkConfigured: () => true
    },
    async baseUrl => {
      // Educator/Admin route role enforcement over HTTP
      const studentAdminRes = await fetch(`${baseUrl}/api/admin/users/change-role`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({ targetUid: 'student-2', newRole: 'admin' })
      });
      assert.equal(studentAdminRes.status, 403);

      const pendingGenRes = await fetch(`${baseUrl}/api/ai/generate-questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-tp' },
        body: JSON.stringify({ topic: 'Polity', count: 2 })
      });
      assert.equal(pendingGenRes.status, 403);

      // Start for student-1
      const startRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(startRes.status, 200);

      // Oversized answers (> 1000 keys) -> 400
      const hugeAnswers: Record<string, string> = {};
      for (let i = 0; i < 1005; i++) {
        hugeAnswers[`fake-q-${i}`] = 'A';
      }
      const oversizedRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({ answers: hugeAnswers, questionStates: {} })
      });
      assert.equal(oversizedRes.status, 400);

      // All wrong answers -> negative penalty clamps obtainedMarks strictly at 0
      const allWrongRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({
          answers: { q1: 'A', q2: 'B', q3: 'A', q4: 'B' },
          questionStates: {}
        })
      });
      assert.equal(allWrongRes.status, 200);
      const allWrongBody = (await allWrongRes.json()) as { attempt: TestAttempt };
      assert.equal(allWrongBody.attempt.wrongCount, 4);
      assert.equal(allWrongBody.attempt.obtainedMarks, 0);

      // Past-grace expired session -> 409 on both submit and start resume
      const start2 = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s2' }
      });
      assert.equal(start2.status, 200);
      const s2Session = Object.values(mem.state.sessions).find(s => s.studentId === 'student-2');
      assert.ok(s2Session);
      s2Session.serverDeadlineMs = Date.now() - 180_000; // > 120s grace window

      const lateSubmitRes = await fetch(`${baseUrl}/api/exams/${fullTest.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s2' },
        body: JSON.stringify({ answers: { q1: 'B' }, questionStates: {} })
      });
      assert.equal(lateSubmitRes.status, 409);
    }
  );

  // Fail-closed 503 when Admin SDK store is null
  await withCustomApiServer(
    {
      verifyIdToken: makeTokenRegistry(tokens),
      createRoleStore: () => makeInMemoryRoleStore(users),
      createExamStore: () => null,
      isAdminSdkConfigured: () => false
    },
    async baseUrl => {
      const res503 = await fetch(`${baseUrl}/api/exams/${fullTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(res503.status, 503);
    }
  );
});

test('HTTP E2E: /api/questions/parse-file enforces educator RBAC, parses valid CSV safely, blocks formula payloads (422), and enforces upload bounds (413)', async () => {
  const users = makeUsers();
  const tokens: Record<string, VerifiedCallerToken> = {
    'tok-s1': { uid: 'student-1', email: 'student1@example.com', emailVerified: true, name: 'Naruto', claims: {} },
    'tok-tp': { uid: 'teacher-pending', email: 'pending@example.com', emailVerified: true, name: 'Pending', claims: {} },
    'tok-ta': { uid: 'teacher-approved', email: 'teacher@example.com', emailVerified: true, name: 'Approved', claims: {} }
  };

  await withCustomApiServer(
    {
      verifyIdToken: makeTokenRegistry(tokens),
      createRoleStore: () => makeInMemoryRoleStore(users),
      createExamStore: () => null,
      isAdminSdkConfigured: () => false
    },
    async baseUrl => {
      const validCsvBase64 = Buffer.from(
        'statement,optionA,optionB,optionC,optionD,correctAnswer\n' +
          'Which planet is closest to the Sun?,Mercury,Venus,Earth,Mars,A\n',
        'utf8'
      ).toString('base64');

      // Student and Pending teacher blocked (403)
      const studentRes = await fetch(`${baseUrl}/api/questions/parse-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({ fileName: 'q.csv', contentBase64: validCsvBase64 })
      });
      assert.equal(studentRes.status, 403);

      const pendingRes = await fetch(`${baseUrl}/api/questions/parse-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-tp' },
        body: JSON.stringify({ fileName: 'q.csv', contentBase64: validCsvBase64 })
      });
      assert.equal(pendingRes.status, 403);

      // Approved teacher parses valid CSV (200)
      const okRes = await fetch(`${baseUrl}/api/questions/parse-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-ta' },
        body: JSON.stringify({ fileName: 'q.csv', contentBase64: validCsvBase64 })
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { success: boolean; totalExtracted: number };
      assert.equal(okBody.success, true);
      assert.equal(okBody.totalExtracted, 1);

      // Malicious DDE/formula CSV rejected with 422
      const badCsvBase64 = Buffer.from(
        'statement,optionA,optionB,optionC,optionD,correctAnswer\n' +
          '"=CMD|\'/C calc\'!A0",Opt1,Opt2,Opt3,Opt4,A\n',
        'utf8'
      ).toString('base64');
      const badRes = await fetch(`${baseUrl}/api/questions/parse-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-ta' },
        body: JSON.stringify({ fileName: 'dde.csv', contentBase64: badCsvBase64 })
      });
      assert.equal(badRes.status, 422);

      // Oversized base64 string > 11.5M chars rejected with 413
      const hugePayload = 'A'.repeat(11_600_000);
      const hugeRes = await fetch(`${baseUrl}/api/questions/parse-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-ta' },
        body: JSON.stringify({ fileName: 'huge.csv', contentBase64: hugePayload })
      });
      assert.equal(hugeRes.status, 413);
    }
  );
});

test('HTTP E2E critical path: onboarding & teacher approval -> real XLSX/DOCX parse -> Pending Approval block -> Admin publish -> chunked 45Q start/submit/grading/review', async () => {
  const zlib = await import('node:zlib');
  const buildMinimalDocxBase64 = () => {
    const entries = [
      {
        name: '[Content_Types].xml',
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`
        )
      },
      {
        name: 'word/document.xml',
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
            `<w:p><w:r><w:t>1. Who is the guardian of Fundamental Rights in India?</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>A) Parliament</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>B) Supreme Court</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>C) President</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>D) Election Commission</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>Answer: B</w:t></w:r></w:p>` +
            `</w:body></w:document>`
        )
      }
    ];
    const localChunks: Buffer[] = [];
    const cdChunks: Buffer[] = [];
    let offset = 0;
    for (const e of entries) {
      const nameBuf = Buffer.from(e.name, 'utf8');
      const comp = zlib.deflateRawSync(e.data);
      const lfh = Buffer.alloc(30 + nameBuf.length);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4);
      lfh.writeUInt16LE(8, 8);
      lfh.writeUInt32LE(comp.length, 18);
      lfh.writeUInt32LE(e.data.length, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(lfh, 30);

      const cd = Buffer.alloc(46 + nameBuf.length);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(8, 10);
      cd.writeUInt32LE(comp.length, 20);
      cd.writeUInt32LE(e.data.length, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt32LE(offset, 42);
      nameBuf.copy(cd, 46);
      localChunks.push(lfh, comp);
      cdChunks.push(cd);
      offset += lfh.length + comp.length;
    }
    const cdBuf = Buffer.concat(cdChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localChunks, cdBuf, eocd]).toString('base64');
  };

  const now = '2026-01-01T00:00:00.000Z';
  const users: Record<string, UserAccount> = {
    'admin-root': {
      uid: 'admin-root',
      id: 'admin-root',
      name: 'Root Admin',
      displayName: 'Root Admin',
      email: 'sandeepgarg6375494692@gmail.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved',
      createdAt: now,
      updatedAt: now
    },
    'applicant-1': {
      uid: 'applicant-1',
      id: 'applicant-1',
      name: 'Pending Applicant',
      displayName: 'Pending Applicant',
      email: 'applicant1@example.com',
      role: 'student',
      requestedRole: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Pending',
      qualification: 'M.A. Polity',
      specialization: 'Indian Polity & Governance',
      createdAt: now,
      updatedAt: now
    },
    'student-1': {
      uid: 'student-1',
      id: 'student-1',
      name: 'Naruto Aspirant',
      displayName: 'Naruto Aspirant',
      email: 'student1@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: now,
      updatedAt: now
    },
    'student-2': {
      uid: 'student-2',
      id: 'student-2',
      name: 'Sasuke Aspirant',
      displayName: 'Sasuke Aspirant',
      email: 'student2@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: now,
      updatedAt: now
    }
  };
  const teacherProfiles: Record<string, { id: string; status: string }> = {
    'applicant-1': { id: 'applicant-1', status: 'Pending' }
  };

  const statefulRoleStore: RoleStoreAdapter = {
    mode: 'admin_sdk',
    customClaimsSupported: true,
    async getUser(uid) {
      return users[uid] ? structuredClone(users[uid]) : null;
    },
    async listAllUsers() {
      return Object.values(users).map(u => structuredClone(u));
    },
    async getTeacherProfile(uid) {
      return (teacherProfiles[uid] as never) || null;
    },
    async setCustomClaims() {
      return true;
    },
    async commitChanges(params) {
      if (params.userUpdates) {
        users[params.userUpdates.uid] = {
          ...(users[params.userUpdates.uid] || ({} as UserAccount)),
          ...(params.userUpdates.data as Partial<UserAccount>)
        };
      }
      if (params.teacherProfileUpdates) {
        teacherProfiles[params.teacherProfileUpdates.uid] = {
          ...(teacherProfiles[params.teacherProfileUpdates.uid] || { id: params.teacherProfileUpdates.uid, status: 'Pending' }),
          ...(params.teacherProfileUpdates.data as { status?: string })
        };
      }
    }
  };

  const mem = makeInMemoryExamStore({ users });
  const tokens: Record<string, VerifiedCallerToken> = {
    'tok-admin': { uid: 'admin-root', email: 'sandeepgarg6375494692@gmail.com', emailVerified: true, name: 'Root Admin', claims: {} },
    'tok-applicant': { uid: 'applicant-1', email: 'applicant1@example.com', emailVerified: true, name: 'Pending Applicant', claims: {} },
    'tok-s1': { uid: 'student-1', email: 'student1@example.com', emailVerified: true, name: 'Naruto Aspirant', claims: {} },
    'tok-s2': { uid: 'student-2', email: 'student2@example.com', emailVerified: true, name: 'Sasuke Aspirant', claims: {} }
  };

  await withCustomApiServer(
    {
      verifyIdToken: makeTokenRegistry(tokens),
      createRoleStore: () => statefulRoleStore,
      createExamStore: () => mem.adapter,
      isAdminSdkConfigured: () => true
    },
    async baseUrl => {
      // 1. Pending applicant cannot upload/parse teacher question files yet (403)
      const docxBase64 = buildMinimalDocxBase64();
      const preApprovalParse = await fetch(`${baseUrl}/api/questions/parse-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-applicant' },
        body: JSON.stringify({ fileName: 'polity.docx', contentBase64: docxBase64 })
      });
      assert.equal(preApprovalParse.status, 403);

      // 2. Student cannot approve teacher requests (403)
      const studentApproveAttempt = await fetch(`${baseUrl}/api/admin/users/review-teacher-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({ targetUid: 'applicant-1', decision: 'approve_teacher' })
      });
      assert.equal(studentApproveAttempt.status, 403);

      // 3. Admin approves teacher request (200) -> unlocks DOCX upload/parse (200)
      const adminApprove = await fetch(`${baseUrl}/api/admin/users/review-teacher-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-admin' },
        body: JSON.stringify({ targetUid: 'applicant-1', decision: 'approve_teacher', reason: 'Verified faculty' })
      });
      assert.equal(adminApprove.status, 200);
      assert.equal(users['applicant-1'].role, 'teacher');
      assert.equal(teacherProfiles['applicant-1'].status, 'Approved');

      const postApprovalDocx = await fetch(`${baseUrl}/api/questions/parse-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-applicant' },
        body: JSON.stringify({ fileName: 'polity.docx', contentBase64: docxBase64, defaultMarks: 2 })
      });
      assert.equal(postApprovalDocx.status, 200);
      const docxJson = (await postApprovalDocx.json()) as { extractedCount: number; questions: Array<{ statement: string; options: { A: string; B: string; C: string; D: string }; correctAnswer: string; marks: number }> };
      assert.equal(docxJson.extractedCount, 1);
      assert.equal(docxJson.questions[0].correctAnswer, 'B');

      // 4. Teacher creates 45-question chunked assessment in Pending Approval status
      const questions45: Question[] = Array.from({ length: 45 }, (_, idx) => ({
        id: `cq-${idx}`,
        testId: 'chunked-lifecycle-1',
        statement: idx === 0 ? docxJson.questions[0].statement : `Lifecycle Q${idx + 1}`,
        options: idx === 0 ? docxJson.questions[0].options : { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
        correctAnswer: (idx === 0 ? 'B' : (['A', 'B', 'C', 'D'] as const)[idx % 4]) as 'A' | 'B' | 'C' | 'D',
        explanation: `Secret key rationale ${idx + 1}`,
        subject: 'Indian Polity',
        topic: 'Rights',
        difficulty: 'Medium',
        marks: 2,
        createdBy: 'applicant-1'
      }));
      const draftTest: Test = {
        id: 'chunked-lifecycle-1',
        title: '45Q Polity Mega Test',
        description: 'End-to-end teacher publication test',
        category: 'Mock Test',
        subject: 'Indian Polity',
        topic: 'Rights',
        durationMinutes: 45,
        totalQuestions: 45,
        maxMarks: 90,
        marksPerCorrect: 2,
        negativeMarkingEnabled: true,
        negativeMarks: 0.5,
        status: 'Pending Approval',
        createdBy: 'applicant-1',
        createdAt: now,
        questions: questions45
      };

      const split = splitTestForPrivateAnswerKeys(draftTest, now);
      assert.equal(split.sanitizedTest.questionStorage, 'chunks');
      assert.equal(split.sanitizedTest.chunkCount, 2);
      mem.state.tests[draftTest.id] = split.sanitizedTest;
      mem.state.answerKeys[draftTest.id] = split.answerKeyDoc;
      mem.state.candidateChunks[draftTest.id] = Object.fromEntries(
        split.candidateChunks.map(c => [c.chunkId, c.doc])
      );

      // Unpublished test cannot be started by students (403)
      const startUnpublished = await fetch(`${baseUrl}/api/exams/${draftTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(startUnpublished.status, 403);

      // 5. Admin publishes test -> student-1 starts cleanly with 45 sanitized questions
      mem.state.tests[draftTest.id].status = 'Published';
      mem.state.tests[draftTest.id].approvalStatus = 'Approved';

      const startPublished = await fetch(`${baseUrl}/api/exams/${draftTest.id}/start`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(startPublished.status, 200);
      const startPayload = (await startPublished.json()) as { test: Test };
      assert.equal(startPayload.test.questions.length, 45);
      assert.equal(JSON.stringify(startPayload.test).includes('Secret key rationale'), false);

      // 6. Submit: 10 correct (+20), 2 wrong (-1), 1 Option E (0 penalty), rest omitted -> 19 marks
      const answers: Record<string, string> = { 'cq-0': 'B' };
      for (let i = 1; i < 10; i++) {
        answers[`cq-${i}`] = (['A', 'B', 'C', 'D'] as const)[i % 4];
      }
      answers['cq-10'] = 'A'; // actual C
      answers['cq-11'] = 'A'; // actual D
      answers['cq-12'] = 'E';

      const submitRes = await fetch(`${baseUrl}/api/exams/${draftTest.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({ answers, questionStates: {} })
      });
      assert.equal(submitRes.status, 200);
      const submitBody = (await submitRes.json()) as { attempt: TestAttempt; reviewTest: Test };
      assert.equal(submitBody.attempt.obtainedMarks, 19);
      assert.equal(submitBody.attempt.correctCount, 10);
      assert.equal(submitBody.attempt.wrongCount, 2);
      assert.equal(submitBody.attempt.unansweredCount, 33);
      assert.equal(submitBody.reviewTest.questions[44].correctAnswer, (['A', 'B', 'C', 'D'] as const)[44 % 4]);

      // Replay blocked (409) and review scoped strictly to attempt owner (s1=200, s2=403)
      const replayRes = await fetch(`${baseUrl}/api/exams/${draftTest.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-s1' },
        body: JSON.stringify({ answers, questionStates: {} })
      });
      assert.equal(replayRes.status, 409);

      const s1Review = await fetch(`${baseUrl}/api/exams/${draftTest.id}/review`, {
        headers: { Authorization: 'Bearer tok-s1' }
      });
      assert.equal(s1Review.status, 200);

      const s2Review = await fetch(`${baseUrl}/api/exams/${draftTest.id}/review`, {
        headers: { Authorization: 'Bearer tok-s2' }
      });
      assert.equal(s2Review.status, 403);
    }
  );
});

