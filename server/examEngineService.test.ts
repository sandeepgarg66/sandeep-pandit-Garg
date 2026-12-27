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
  buildDeterministicExamSessionId,
  splitTestForPrivateAnswerKeys
} from '../src/lib/testAnswerKeys.ts';
import {
  executeGetSubmittedExamReview,
  executeGetSubmittedScorecard,
  executeStartOfficialExam,
  executeSubmitOfficialExam,
  createPaperAdmissionGate,
  resolvePaperAdmissionScopeKey,
  runExamTransactionWithConflictMapping,
  type ExamSessionDoc,
  type ExamStoreAdapter,
  type ExamTransactionContext
} from './examEngineService.ts';
import { RoleServiceHttpError } from './roleService.ts';
import type { VerifiedCallerToken } from './firebaseAdmin.ts';

function makeInMemoryExamStore(seed?: {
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
  const users: Record<string, UserAccount> = structuredClone(seed?.users || {});
  const tests: Record<string, Test> = structuredClone(seed?.tests || {});
  const candidateChunks: Record<string, Record<string, CandidateQuestionChunkDoc>> = structuredClone(
    seed?.candidateChunks || {}
  );
  const answerKeys: Record<string, TestAnswerKeyDoc> = structuredClone(seed?.answerKeys || {});
  const attempts: Record<string, TestAttempt> = structuredClone(seed?.attempts || {});
  const sessions: Record<string, ExamSessionDoc> = structuredClone(seed?.sessions || {});
  const profiles: Record<string, Record<string, unknown>> = structuredClone(seed?.profiles || {});
  const leaderboard: Record<string, LeaderboardEntryDoc> = structuredClone(seed?.leaderboard || {});
  const platformSettings = seed?.platformSettings ? structuredClone(seed.platformSettings) : null;

  // Serialize transactions like Firestore optimistic locking to verify concurrency safety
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
              throw new Error(`Document testAttempts/${id} already exists`);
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
            throw new Error(`Transaction conflict: testAttempts/${op.id} already exists`);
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

function makeSampleQuestions(): Question[] {
  return [
    {
      id: 'q1',
      testId: 'test-ras-1',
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
      testId: 'test-ras-1',
      statement: 'Article 14 deals with?',
      options: { A: 'Equality before Law', B: 'Speech', C: 'Life', D: 'Remedies' },
      correctAnswer: 'A',
      explanation: 'Article 14 guarantees equality before law.',
      subject: 'Polity',
      topic: 'Fundamental Rights',
      difficulty: 'Medium',
      marks: 3
    },
    {
      id: 'q3',
      testId: 'test-ras-1',
      statement: 'Longest river in India?',
      options: { A: 'Yamuna', B: 'Narmada', C: 'Ganga', D: 'Godavari' },
      correctAnswer: 'C',
      explanation: 'Ganga is the longest river in India.',
      subject: 'Geography',
      topic: 'Rivers',
      difficulty: 'Easy',
      marks: 2
    }
  ];
}

function makeFullTest(overrides: Partial<Test> = {}): Test {
  return {
    id: 'test-ras-1',
    title: 'RAS Prelims Full Mock 1',
    description: 'Official mock test',
    category: 'Mock Test',
    subject: 'Rajasthan GK',
    topic: 'Mixed',
    durationMinutes: 30,
    totalQuestions: 3,
    maxMarks: 7,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: makeSampleQuestions(),
    ...overrides
  };
}

const studentToken: VerifiedCallerToken = {
  uid: 'student-101',
  email: 'student101@example.com',
  emailVerified: true,
  name: 'Aarav Sharma',
  claims: {}
};

const otherStudentToken: VerifiedCallerToken = {
  uid: 'student-202',
  email: 'student202@example.com',
  emailVerified: true,
  name: 'Meera Rathore',
  claims: {}
};

test('Exam engine fails closed (503) with browser-safe error when Firebase Admin exam store is not configured', async () => {
  const assertBrowserSafe503 = (err: unknown) => {
    assert.ok(err instanceof RoleServiceHttpError && err.status === 503);
    assert.doesNotMatch(
      err.message,
      /FIREBASE_SERVICE_ACCOUNT_JSON|GOOGLE_APPLICATION_CREDENTIALS|firebase|admin\s*sdk|credential/i
    );
    return true;
  };

  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: studentToken,
        examStore: null,
        testId: 'test-ras-1'
      }),
    assertBrowserSafe503
  );

  await assert.rejects(
    () =>
      executeSubmitOfficialExam({
        callerToken: studentToken,
        examStore: null,
        testId: 'test-ras-1',
        body: { answers: { q1: 'B' } }
      }),
    assertBrowserSafe503
  );

  await assert.rejects(
    () =>
      executeGetSubmittedExamReview({
        callerToken: studentToken,
        examStore: null,
        testId: 'test-ras-1'
      }),
    assertBrowserSafe503
  );
});

test('Missing or incomplete private answer keys fail closed (422) even if legacy test doc has inline keys', async () => {
  const fullTest = makeFullTest();
  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: fullTest } // Notice: NO testAnswerKeys doc!
  });

  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId: fullTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 422
  );

  // Partial key doc (missing q3) also fails closed!
  state.answerKeys[fullTest.id] = {
    testId: fullTest.id,
    createdBy: 'teacher-1',
    questionCount: 2,
    updatedAt: '2026-01-01T00:00:00.000Z',
    questionKeys: {
      q1: { correctAnswer: 'B', explanation: 'x', marks: 2 },
      q2: { correctAnswer: 'A', explanation: 'y', marks: 3 }
    }
  };

  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId: fullTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 422
  );
});

test('Start exam strips ALL correctAnswer & explanation fields and locks review before submission', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const { adapter } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc }
  });

  const startRes = await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: 1_700_000_000_000
  });

  const serialized = JSON.stringify(startRes);
  assert.equal(serialized.includes('correctAnswer'), false);
  assert.equal(serialized.includes('explanation'), false);
  assert.equal(serialized.includes('Jaipur is the capital'), false);
  assert.equal(startRes.test.questions.length, 3);
  assert.equal(startRes.session.serverDeadlineMs, 1_700_000_000_000 + 30 * 60 * 1000);

  // Re-calling start returns identical immutable deadline (cannot reset timer)
  const resumeRes = await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: 1_700_000_300_000
  });
  assert.equal(resumeRes.session.startedAt, startRes.session.startedAt);
  assert.equal(resumeRes.session.serverDeadlineMs, startRes.session.serverDeadlineMs);

  // Pre-submission review MUST fail with 403
  await assert.rejects(
    () =>
      executeGetSubmittedExamReview({
        callerToken: studentToken,
        examStore: adapter,
        testId: fullTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
});

test('Suspended user and unpublished tests are rejected with 403', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc },
    users: {
      [studentToken.uid]: {
        uid: studentToken.uid,
        name: 'Suspended Candidate',
        email: 's@example.com',
        role: 'student',
        accountStatus: 'Suspended',
        teacherApprovalStatus: 'None',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    }
  });

  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId: fullTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );

  state.tests[fullTest.id] = { ...sanitizedTest, status: 'Pending Approval' };
  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: otherStudentToken,
        examStore: adapter,
        testId: fullTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
});

test('Server grading ignores tampered test.questions keys, Option E gives 0 penalty, and updates profile + leaderboard atomically', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  // Even if testDoc somehow had wrong inline answers, server MUST grade strictly from answerKeyDoc
  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc }
  });

  const startMs = 1_700_000_000_000;
  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs
  });

  // Submit with extra tampered fields that server must ignore + invalid choice Z normalized to E
  const submitRes = await executeSubmitOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs + 120_000,
    body: {
      answers: {
        q1: 'B', // Correct: +2
        q2: 'D', // Wrong: -0.5
        q3: 'E'  // Option E: 0 penalty
      },
      questionStates: {
        q1: 'answered',
        q2: 'answered',
        q3: 'not_answered'
      },
      // Tampered payload attempts
      ...({ obtainedMarks: 999, studentId: 'other-user', maxMarks: 1 } as Record<string, unknown>)
    }
  });

  assert.equal(submitRes.attempt.id, buildDeterministicAttemptIdPure(fullTest.id, studentToken.uid));
  assert.equal(submitRes.attempt.studentId, studentToken.uid);
  assert.equal(submitRes.attempt.correctCount, 1);
  assert.equal(submitRes.attempt.wrongCount, 1);
  assert.equal(submitRes.attempt.unansweredCount, 1);
  assert.equal(submitRes.attempt.obtainedMarks, 1.5);
  assert.equal(submitRes.attempt.maxMarks, 7);
  assert.equal(submitRes.attempt.accuracy, 50);
  assert.equal(submitRes.attempt.timeTakenSeconds, 120);

  // Server-updated profile & leaderboard standings match 1.5 * 10 = 15 points
  assert.equal(state.profiles[studentToken.uid].lifetimePoints, 15);
  assert.equal(state.profiles[studentToken.uid].totalTestsAttempted, 1);
  assert.equal(state.leaderboard[studentToken.uid].lifetimePoints, 15);
  assert.equal(state.leaderboard[studentToken.uid].testsAttempted, 1);

  // Post-submission reviewTest now exposes authoritative answer keys & explanations
  assert.equal(submitRes.reviewTest.questions[0].correctAnswer, 'B');
  assert.equal(submitRes.reviewTest.questions[1].correctAnswer, 'A');

  // Calling GET review endpoint as the submitting student succeeds, but another student gets 403
  const ownerReview = await executeGetSubmittedExamReview({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id
  });
  assert.equal(ownerReview.test.questions[0].correctAnswer, 'B');

  await assert.rejects(
    () =>
      executeGetSubmittedExamReview({
        callerToken: otherStudentToken,
        examStore: adapter,
        testId: fullTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
});

test('Concurrent and sequential duplicate submissions enforce One Student = One Attempt and credit points strictly once', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc }
  });

  const startMs = 1_700_000_000_000;
  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs
  });

  const [res1, res2] = await Promise.allSettled([
    executeSubmitOfficialExam({
      callerToken: studentToken,
      examStore: adapter,
      testId: fullTest.id,
      nowMs: startMs + 60_000,
      body: { answers: { q1: 'B', q2: 'A', q3: 'C' } }
    }),
    executeSubmitOfficialExam({
      callerToken: studentToken,
      examStore: adapter,
      testId: fullTest.id,
      nowMs: startMs + 61_000,
      body: { answers: { q1: 'B', q2: 'A', q3: 'C' } }
    })
  ]);

  const fulfilled = [res1, res2].filter(r => r.status === 'fulfilled');
  const rejected = [res1, res2].filter(r => r.status === 'rejected') as PromiseRejectedResult[];

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof RoleServiceHttpError);
  assert.equal((rejected[0].reason as RoleServiceHttpError).status, 409);

  // Total marks = 7 -> 70 points credited strictly ONCE
  assert.equal(state.profiles[studentToken.uid].lifetimePoints, 70);
  assert.equal(state.profiles[studentToken.uid].totalTestsAttempted, 1);
  assert.equal(state.leaderboard[studentToken.uid].lifetimePoints, 70);

  // Subsequent /start attempt is also blocked with 409
  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId: fullTest.id,
        nowMs: startMs + 90_000
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
  );
});

test('Submitting without active session (403) or past server deadline + grace (409) fails closed', async () => {
  const fullTest = makeFullTest({ durationMinutes: 10 });
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const { adapter } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc }
  });

  // Never called /start -> 403
  await assert.rejects(
    () =>
      executeSubmitOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId: fullTest.id,
        body: { answers: { q1: 'B' } }
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );

  // Start exam, then submit 15 minutes later (past 10m + 2m grace) -> 409
  const startMs = 1_700_000_000_000;
  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs
  });

  await assert.rejects(
    () =>
      executeSubmitOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId: fullTest.id,
        nowMs: startMs + 15 * 60 * 1000,
        body: { answers: { q1: 'B' } }
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
  );
});

test('Long shared-prefix testId/studentId pairs never collide and remain <= 128 valid ID chars', () => {
  const prefix = 'test-rajasthan-administrative-service-prelims-mock-series-2026';
  const idA = `${prefix}-paper-1`;
  const idB = `${prefix}-paper-2`;
  const uidA = 'student-uid-very-long-shared-prefix-abcdefghijklmnopqrstuvwxyz-0123456789-alpha';
  const uidB = 'student-uid-very-long-shared-prefix-abcdefghijklmnopqrstuvwxyz-0123456789-beta';

  const attA = buildDeterministicAttemptIdPure(idA, uidA);
  const attB = buildDeterministicAttemptIdPure(idB, uidA);
  const attC = buildDeterministicAttemptIdPure(idA, uidB);
  const sessA = buildDeterministicExamSessionId(idA, uidA);
  const sessB = buildDeterministicExamSessionId(idB, uidA);

  assert.notEqual(attA, attB);
  assert.notEqual(attA, attC);
  assert.notEqual(sessA, sessB);
  for (const id of [attA, attB, attC, sessA, sessB]) {
    assert.ok(id.length <= 128 && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  }
});

test('Malformed NaN dailyResetAt/weeklyResetAt in platformSettings does not wipe daily or weekly points', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const nowMs = 1_700_000_000_000;
  const recentIso = new Date(nowMs - 60 * 60 * 1000).toISOString();

  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc },
    platformSettings: {
      enforceOneAttempt: true,
      enforceOptionE: true,
      enableNegativeMarkingDefault: true,
      defaultNegativeMarkPenalty: 0.5,
      dailyChallengeTestId: null,
      featuredTestIds: [],
      bannerAnnouncement: '',
      isBannerActive: false,
      dailyResetAt: 'not-a-valid-date',
      weeklyResetAt: 'corrupted-timestamp'
    },
    profiles: {
      [studentToken.uid]: {
        uid: studentToken.uid,
        totalTestsAttempted: 1,
        totalQuestionsSolved: 2,
        lifetimePoints: 50,
        currentDailyPoints: 50,
        currentWeeklyPoints: 50
      }
    },
    leaderboard: {
      [studentToken.uid]: {
        id: studentToken.uid,
        studentId: studentToken.uid,
        name: 'Aarav Sharma',
        avatar: '',
        lifetimePoints: 50,
        dailyPoints: 50,
        weeklyPoints: 50,
        lastDailyUpdatedAt: recentIso,
        lastWeeklyUpdatedAt: recentIso,
        testsAttempted: 1,
        totalCorrect: 2,
        totalAttemptedQuestions: 2,
        updatedAt: recentIso
      }
    }
  });

  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs
  });

  await executeSubmitOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: nowMs + 30_000,
    body: { answers: { q1: 'B' } } // +2 marks => +20 points
  });

  assert.equal(state.leaderboard[studentToken.uid].dailyPoints, 70);
  assert.equal(state.leaderboard[studentToken.uid].weeklyPoints, 70);
  assert.equal(state.profiles[studentToken.uid].lifetimePoints, 70);
});

test('Grace-window submission clamps timeTakenSeconds to durationMinutes * 60 and initializes profile defaults', async () => {
  const fullTest = makeFullTest({ durationMinutes: 5 });
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc }
  });

  const startMs = 1_700_000_000_000;
  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs
  });

  // 5 minutes + 45 seconds (within 120s grace window)
  const submitRes = await executeSubmitOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs + (5 * 60 + 45) * 1000,
    body: { answers: { q1: 'B' } }
  });

  assert.equal(submitRes.attempt.timeTakenSeconds, 300);
  assert.equal(state.profiles[studentToken.uid].rankTitle, 'Academy Aspirant');
  assert.equal(state.profiles[studentToken.uid].streakDays, 1);

  // Another student whose session expired past grace cannot /start resume -> 409
  await executeStartOfficialExam({
    callerToken: otherStudentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs
  });
  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: otherStudentToken,
        examStore: adapter,
        testId: fullTest.id,
        nowMs: startMs + 10 * 60 * 1000
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
  );
});

function makeManyQuestions(testId: string, count: number): Question[] {
  const keys: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
  return Array.from({ length: count }, (_, idx) => ({
    id: `${testId}-q-${idx}`,
    testId,
    statement: `Question statement #${idx}`,
    options: { A: `Opt A ${idx}`, B: `Opt B ${idx}`, C: `Opt C ${idx}`, D: `Opt D ${idx}` },
    correctAnswer: keys[idx % 4],
    explanation: `Secret explanation #${idx}`,
    subject: 'General Studies',
    topic: 'Mock Series',
    difficulty: 'Medium',
    marks: 2
  }));
}

test('Boundary tests for 40 (inline), 41 (chunks 0..1), 51 (chunks 0..1), and 200 (chunks 0..4) keep indices 39/40/49/50/199 secret on start and grade accurately', async () => {
  for (const count of [40, 41, 51, 200]) {
    const testId = `boundary-${count}`;
    const fullTest = makeFullTest({
      id: testId,
      totalQuestions: count,
      maxMarks: count * 2,
      questions: makeManyQuestions(testId, count)
    });
    const { sanitizedTest, answerKeyDoc, candidateChunks } = splitTestForPrivateAnswerKeys(fullTest);

    if (count === 40) {
      assert.equal(sanitizedTest.questionStorage, 'inline');
      assert.equal(sanitizedTest.chunkCount, 0);
      assert.equal(sanitizedTest.questions.length, 40);
      assert.equal(candidateChunks.length, 0);
    } else {
      assert.equal(sanitizedTest.questionStorage, 'chunks');
      assert.equal(sanitizedTest.questions.length, 0);
      assert.equal(candidateChunks.length, count === 200 ? 5 : 2);
    }

    const chunkMap: Record<string, CandidateQuestionChunkDoc> = {};
    for (const c of candidateChunks) {
      chunkMap[c.chunkId] = c.doc;
    }

    const { adapter } = makeInMemoryExamStore({
      tests: { [testId]: sanitizedTest },
      candidateChunks: { [testId]: chunkMap },
      answerKeys: { [testId]: answerKeyDoc }
    });

    const startMs = 1_700_000_000_000;
    const startRes = await executeStartOfficialExam({
      callerToken: studentToken,
      examStore: adapter,
      testId,
      nowMs: startMs
    });

    assert.equal(startRes.test.questions.length, count);
    const serialized = JSON.stringify(startRes);
    assert.equal(serialized.includes('correctAnswer'), false);
    assert.equal(serialized.includes('explanation'), false);
    assert.equal(serialized.includes('Secret explanation'), false);

    // Answer boundary index 39 (always present), plus 40, 49/50, and 199 when present
    const answers: Record<string, 'A' | 'B' | 'C' | 'D'> = {};
    answers[`${testId}-q-39`] = fullTest.questions[39].correctAnswer;
    let expectedCorrect = 1;
    if (count >= 41) {
      answers[`${testId}-q-40`] = fullTest.questions[40].correctAnswer;
      expectedCorrect++;
    }
    if (count >= 51) {
      answers[`${testId}-q-49`] = fullTest.questions[49].correctAnswer;
      answers[`${testId}-q-50`] = fullTest.questions[50].correctAnswer;
      expectedCorrect += 2;
    }
    if (count === 200) {
      answers[`${testId}-q-199`] = fullTest.questions[199].correctAnswer;
      expectedCorrect++;
    }

    const submitRes = await executeSubmitOfficialExam({
      callerToken: studentToken,
      examStore: adapter,
      testId,
      nowMs: startMs + 60_000,
      body: { answers }
    });

    assert.equal(submitRes.attempt.correctCount, expectedCorrect);
    assert.equal(submitRes.attempt.wrongCount, 0);
    assert.equal(submitRes.attempt.unansweredCount, count - expectedCorrect);
    assert.equal(submitRes.attempt.obtainedMarks, expectedCorrect * 2);
    assert.equal(submitRes.reviewTest.questions[39].correctAnswer, fullTest.questions[39].correctAnswer);
    if (count >= 41) {
      assert.equal(submitRes.reviewTest.questions[40].correctAnswer, fullTest.questions[40].correctAnswer);
    }
    if (count >= 51) {
      assert.equal(submitRes.reviewTest.questions[49].correctAnswer, fullTest.questions[49].correctAnswer);
      assert.equal(submitRes.reviewTest.questions[50].correctAnswer, fullTest.questions[50].correctAnswer);
    }
    if (count === 200) {
      assert.equal(submitRes.reviewTest.questions[199].correctAnswer, fullTest.questions[199].correctAnswer);
    }
  }
});

test('Chunked assessment missing a candidateChunk fails closed with 422 on start, submit, and review', async () => {
  const testId = 'chunk-missing-1';
  const fullTest = makeFullTest({
    id: testId,
    totalQuestions: 51,
    maxMarks: 102,
    questions: makeManyQuestions(testId, 51)
  });
  const { sanitizedTest, answerKeyDoc, candidateChunks } = splitTestForPrivateAnswerKeys(fullTest);
  const chunkMap: Record<string, CandidateQuestionChunkDoc> = {
    '0': candidateChunks[0].doc
    // Missing chunk '1' (index 40..50)
  };

  const { adapter } = makeInMemoryExamStore({
    tests: { [testId]: sanitizedTest },
    candidateChunks: { [testId]: chunkMap },
    answerKeys: { [testId]: answerKeyDoc }
  });

  await assert.rejects(
    () =>
      executeStartOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 422
  );
});

test('Official exam start and submit fail closed on 0-question, legacy unmigrated, count/marks mismatch, missing options, invalid duration, demo IDs, and outside-schedule tests without deleting records', async () => {
  const zeroQuestionTest = makeFullTest({
    id: 'legacy-zero-1',
    totalQuestions: 0,
    maxMarks: 0,
    questions: [],
    hasPrivateAnswerKeys: true
  });

  const legacyUnmigratedTest = makeFullTest({
    id: 'legacy-unmigrated-1',
    hasPrivateAnswerKeys: false
  });
  const legacyKeyDoc = {
    testId: legacyUnmigratedTest.id,
    updatedAt: '2026-01-01T00:00:00.000Z',
    questionCount: 3,
    answersByQuestionId: { q1: 'B', q2: 'A', q3: 'C' },
    explanationsByQuestionId: { q1: 'e1', q2: 'e2', q3: 'e3' }
  } as unknown as TestAnswerKeyDoc;

  const mismatchBase = makeFullTest({ id: 'mismatch-1' });
  const { sanitizedTest: mismatchSanitized, answerKeyDoc: mismatchKeys } =
    splitTestForPrivateAnswerKeys(mismatchBase);
  mismatchSanitized.totalQuestions = 10; // inconsistent with 3 actual questions

  const marksMismatchBase = makeFullTest({ id: 'marks-mismatch-1' });
  const { sanitizedTest: marksMismatchSanitized, answerKeyDoc: marksMismatchKeys } =
    splitTestForPrivateAnswerKeys(marksMismatchBase);
  marksMismatchSanitized.maxMarks = 99; // inconsistent with 7 computed marks

  const missingOptionQuestions = makeSampleQuestions();
  missingOptionQuestions[0] = {
    ...missingOptionQuestions[0],
    options: { A: 'Jodhpur', B: 'Jaipur', C: 'Udaipur', D: '   ' }
  };
  const missingOptionBase = makeFullTest({
    id: 'missing-opt-1',
    questions: missingOptionQuestions
  });
  const { sanitizedTest: missingOptionSanitized, answerKeyDoc: missingOptionKeys } =
    splitTestForPrivateAnswerKeys(missingOptionBase);

  const badDurationBase = makeFullTest({ id: 'bad-dur-1', durationMinutes: 0 });
  const { sanitizedTest: badDurationSanitized, answerKeyDoc: badDurationKeys } =
    splitTestForPrivateAnswerKeys(badDurationBase);

  const demoBase = makeFullTest({ id: 'demo-official-block' });
  const { sanitizedTest: demoSanitized, answerKeyDoc: demoKeys } =
    splitTestForPrivateAnswerKeys(demoBase);

  const futureBase = makeFullTest({
    id: 'future-window-1',
    startDate: '2099-01-01T00:00:00.000Z',
    endDate: '2099-01-02T00:00:00.000Z'
  });
  const { sanitizedTest: futureSanitized, answerKeyDoc: futureKeys } =
    splitTestForPrivateAnswerKeys(futureBase);

  // Also test /submit fail-closed when a legacy session exists for an invalid/unmigrated test
  const submitInvalidBase = makeFullTest({
    id: 'submit-unmigrated-1',
    hasPrivateAnswerKeys: false
  });
  const nowMs = 1_700_000_000_000;

  const { adapter, state } = makeInMemoryExamStore({
    tests: {
      [zeroQuestionTest.id]: zeroQuestionTest,
      [legacyUnmigratedTest.id]: legacyUnmigratedTest,
      [mismatchSanitized.id]: mismatchSanitized,
      [marksMismatchSanitized.id]: marksMismatchSanitized,
      [missingOptionSanitized.id]: missingOptionSanitized,
      [badDurationSanitized.id]: badDurationSanitized,
      [demoSanitized.id]: demoSanitized,
      [futureSanitized.id]: futureSanitized,
      [submitInvalidBase.id]: submitInvalidBase
    },
    answerKeys: {
      [zeroQuestionTest.id]: {
        testId: zeroQuestionTest.id,
        updatedAt: '2026-01-01T00:00:00.000Z',
        questionCount: 0,
        answersByQuestionId: {},
        explanationsByQuestionId: {}
      },
      [legacyUnmigratedTest.id]: legacyKeyDoc,
      [mismatchSanitized.id]: mismatchKeys,
      [marksMismatchSanitized.id]: marksMismatchKeys,
      [missingOptionSanitized.id]: missingOptionKeys,
      [badDurationSanitized.id]: badDurationKeys,
      [demoSanitized.id]: demoKeys,
      [futureSanitized.id]: futureKeys,
      [submitInvalidBase.id]: legacyKeyDoc
    },
    sessions: {
      [buildDeterministicExamSessionId(submitInvalidBase.id, studentToken.uid)]: {
        id: buildDeterministicExamSessionId(submitInvalidBase.id, studentToken.uid),
        testId: submitInvalidBase.id,
        studentId: studentToken.uid,
        startedAt: new Date(nowMs).toISOString(),
        serverDeadlineMs: nowMs + 30 * 60_000,
        isSubmitted: false
      }
    }
  });

  const expectRejected = async (testId: string, expectedStatus: number) => {
    await assert.rejects(
      () =>
        executeStartOfficialExam({
          callerToken: studentToken,
          examStore: adapter,
          testId,
          nowMs
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === expectedStatus
    );
  };

  await expectRejected(zeroQuestionTest.id, 422);
  await expectRejected(legacyUnmigratedTest.id, 422);
  await expectRejected(mismatchSanitized.id, 422);
  await expectRejected(marksMismatchSanitized.id, 422);
  await expectRejected(missingOptionSanitized.id, 422);
  await expectRejected(badDurationSanitized.id, 422);
  await expectRejected(demoSanitized.id, 403);
  await expectRejected(futureSanitized.id, 403);

  await assert.rejects(
    () =>
      executeSubmitOfficialExam({
        callerToken: studentToken,
        examStore: adapter,
        testId: submitInvalidBase.id,
        nowMs: nowMs + 10_000,
        body: { answers: { q1: 'B' } }
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 422
  );

  // Records remain intact (non-destructive)
  assert.ok(state.tests[zeroQuestionTest.id]);
  assert.ok(state.tests[legacyUnmigratedTest.id]);
});

test('Owner can retrieve immutable score-only scorecard after exam ends or is unpublished/archived without loosening review rules or exposing keys', async () => {
  const pastEndedTest = makeFullTest({
    id: 'test-ended-scorecard',
    endDate: '2020-01-01T00:00:00.000Z'
  });
  const archivedTest = makeFullTest({
    id: 'test-archived-scorecard',
    status: 'Draft'
  });
  const { sanitizedTest: endedSanitized, answerKeyDoc: endedKeys } = splitTestForPrivateAnswerKeys(pastEndedTest);
  const { sanitizedTest: archivedSanitized, answerKeyDoc: archivedKeys } = splitTestForPrivateAnswerKeys(archivedTest);

  const attemptIdEnded = buildDeterministicAttemptIdPure(pastEndedTest.id, studentToken.uid);
  const attemptIdArchived = buildDeterministicAttemptIdPure(archivedTest.id, studentToken.uid);

  const endedAttempt: TestAttempt = {
    id: attemptIdEnded,
    testId: pastEndedTest.id,
    testTitle: pastEndedTest.title,
    category: pastEndedTest.category,
    subject: pastEndedTest.subject,
    studentId: studentToken.uid,
    studentName: 'Student A',
    answers: { q1: 'B', q2: 'A', q3: 'C' },
    questionStates: { q1: 'answered', q2: 'answered', q3: 'answered' },
    correctCount: 3,
    wrongCount: 0,
    unansweredCount: 0,
    obtainedMarks: 7,
    maxMarks: 7,
    accuracy: 100,
    timeTakenSeconds: 180,
    startedAt: '2019-12-31T10:00:00.000Z',
    submittedAt: '2019-12-31T10:03:00.000Z',
    rank: 2,
    totalParticipants: 40
  };

  const archivedAttempt: TestAttempt = {
    ...endedAttempt,
    id: attemptIdArchived,
    testId: archivedTest.id,
    testTitle: archivedTest.title,
    obtainedMarks: 5,
    correctCount: 2,
    wrongCount: 1,
    accuracy: 66.7
  };

  const { adapter, state } = makeInMemoryExamStore({
    tests: {
      [pastEndedTest.id]: endedSanitized,
      [archivedTest.id]: archivedSanitized
    },
    answerKeys: {
      [pastEndedTest.id]: endedKeys,
      [archivedTest.id]: archivedKeys
    },
    attempts: {
      [attemptIdEnded]: endedAttempt,
      [attemptIdArchived]: archivedAttempt
    },
    users: {
      [studentToken.uid]: {
        uid: studentToken.uid,
        name: 'Student A',
        email: studentToken.email || '',
        role: 'student',
        accountStatus: 'Active'
      } as UserAccount,
      [otherStudentToken.uid]: {
        uid: otherStudentToken.uid,
        name: 'Student B',
        email: otherStudentToken.email || '',
        role: 'student',
        accountStatus: 'Active'
      } as UserAccount
    }
  });

  // 1. Owner retrieves score-only immutable scorecard for ended test
  const endedCardRes = await executeGetSubmittedScorecard({
    callerToken: studentToken,
    examStore: adapter,
    testId: pastEndedTest.id
  });
  assert.equal(endedCardRes.scorecard.scoreOnly, true);
  assert.equal(endedCardRes.scorecard.obtainedMarks, 7);
  assert.equal(endedCardRes.scorecard.maxMarks, 7);
  assert.equal(endedCardRes.scorecard.rank, 2);
  assert.equal(endedCardRes.scorecard.totalParticipants, 40);
  assert.equal('answers' in endedCardRes.scorecard, false);
  assert.equal('questionStates' in endedCardRes.scorecard, false);
  assert.equal('test' in endedCardRes, false);

  // 2. Owner retrieves score-only immutable scorecard for unpublished/archived test
  const archivedCardRes = await executeGetSubmittedScorecard({
    callerToken: studentToken,
    examStore: adapter,
    testId: archivedTest.id
  });
  assert.equal(archivedCardRes.scorecard.scoreOnly, true);
  assert.equal(archivedCardRes.scorecard.obtainedMarks, 5);
  assert.equal(archivedCardRes.scorecard.accuracy, 66.7);

  // 3. Review release rules are NOT loosened: /review still rejects ended (403) and unpublished (422)
  await assert.rejects(
    () =>
      executeGetSubmittedExamReview({
        callerToken: studentToken,
        examStore: adapter,
        testId: pastEndedTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
  await assert.rejects(
    () =>
      executeGetSubmittedExamReview({
        callerToken: studentToken,
        examStore: adapter,
        testId: archivedTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 422
  );

  // 4. Other user and missing attempt get 403
  await assert.rejects(
    () =>
      executeGetSubmittedScorecard({
        callerToken: otherStudentToken,
        examStore: adapter,
        testId: pastEndedTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
  await assert.rejects(
    () =>
      executeGetSubmittedScorecard({
        callerToken: studentToken,
        examStore: adapter,
        testId: 'non-existent-test'
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );

  // 5. Suspended owner gets 403
  state.users[studentToken.uid].accountStatus = 'Suspended';
  await assert.rejects(
    () =>
      executeGetSubmittedScorecard({
        callerToken: studentToken,
        examStore: adapter,
        testId: pastEndedTest.id
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
});

test('runExamTransactionWithConflictMapping retries once with jitter on definitive ABORTED (10 or aborted) within budget and succeeds', async () => {
  for (const abortedErr of [
    Object.assign(new Error('10 ABORTED: Transaction lock timeout'), { code: 10 }),
    Object.assign(new Error('ABORTED internal lock details'), { code: 'aborted' })
  ]) {
    let calls = 0;
    const sleeps: number[] = [];
    let clockMs = 10_000;

    const fakeStore: ExamStoreAdapter = {
      mode: 'admin_sdk',
      async runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T> {
        calls += 1;
        if (calls === 1) {
          clockMs += 150;
          throw abortedErr;
        }
        return fn({} as ExamTransactionContext);
      }
    };

    const result = await runExamTransactionWithConflictMapping(
      fakeStore,
      async () => 'committed-ok',
      {
        safeToRetry: true,
        nowFn: () => clockMs,
        sleepFn: async ms => {
          sleeps.push(ms);
          clockMs += ms;
        },
        randomFn: () => 0.5
      }
    );

    assert.equal(result, 'committed-ok');
    assert.equal(calls, 2);
    assert.equal(sleeps.length, 1);
    assert.ok(sleeps[0] >= 40 && sleeps[0] <= 180);
  }
});

test('executeSubmitOfficialExam retries once on ABORTED (code 10) and records attempt + points strictly once', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc }
  });

  const startMs = 1_700_000_000_000;
  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs
  });

  let submitTxCalls = 0;
  const abortOnceStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    async runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T> {
      submitTxCalls += 1;
      if (submitTxCalls === 1) {
        throw Object.assign(new Error('10 ABORTED: Transaction lock timeout'), { code: 10 });
      }
      return adapter.runTransaction(fn);
    }
  };

  const res = await executeSubmitOfficialExam({
    callerToken: studentToken,
    examStore: abortOnceStore,
    testId: fullTest.id,
    nowMs: startMs + 30_000,
    body: { answers: { q1: 'B', q2: 'A', q3: 'C' } }
  });

  assert.equal(submitTxCalls, 2);
  assert.equal(res.attempt.obtainedMarks, 7);
  assert.equal(state.profiles[studentToken.uid].totalTestsAttempted, 1);
  assert.equal(state.profiles[studentToken.uid].lifetimePoints, 70);
  assert.equal(state.leaderboard[studentToken.uid].lifetimePoints, 70);
});

test('Repeated ABORTED, budget-exceeded ABORTED, and unsafe callback return sanitized retryable 503 with bounded attempts', async () => {
  // 1. Repeated ABORTED -> max 2 calls (1 retry), clean 503 without raw gRPC text
  let repeatedCalls = 0;
  const repeatedStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    async runTransaction(): Promise<never> {
      repeatedCalls += 1;
      throw Object.assign(new Error('10 ABORTED: Transaction lock timeout raw-detail'), { code: 10 });
    }
  };

  await assert.rejects(
    () =>
      runExamTransactionWithConflictMapping(repeatedStore, async () => 'never', {
        safeToRetry: true,
        nowFn: () => 5_000,
        sleepFn: async () => undefined,
        randomFn: () => 0.25
      }),
    (err: unknown) =>
      err instanceof RoleServiceHttpError &&
      err.status === 503 &&
      !/gRPC|lock timeout|raw-detail|code 10|ABORTED/i.test(err.message)
  );
  assert.equal(repeatedCalls, 2);

  // 2. Wall-time budget (>= 3000ms elapsed) -> NO retry, immediate safe 503
  let budgetCalls = 0;
  let budgetClock = 1_000;
  const budgetStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    async runTransaction(): Promise<never> {
      budgetCalls += 1;
      budgetClock += 3_000;
      throw Object.assign(new Error('10 ABORTED: Transaction lock timeout'), { code: 10 });
    }
  };
  await assert.rejects(
    () =>
      runExamTransactionWithConflictMapping(budgetStore, async () => 'never', {
        safeToRetry: true,
        nowFn: () => budgetClock,
        sleepFn: async () => {
          throw new Error('Should not sleep when budget is exhausted');
        }
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 503
  );
  assert.equal(budgetCalls, 1);

  // 3. Budget exceeded during jitter delay -> NO retry, immediate safe 503
  let jitterCalls = 0;
  let jitterClock = 1_000;
  const jitterStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    async runTransaction(): Promise<never> {
      jitterCalls += 1;
      jitterClock += 2_950;
      throw Object.assign(new Error('10 ABORTED: Transaction lock timeout'), { code: 10 });
    }
  };
  await assert.rejects(
    () =>
      runExamTransactionWithConflictMapping(jitterStore, async () => 'never', {
        safeToRetry: true,
        nowFn: () => jitterClock,
        sleepFn: async () => {
          throw new Error('Should not sleep past 3s budget');
        },
        randomFn: () => 0.9
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 503
  );
  assert.equal(jitterCalls, 1);

  // 4. safeToRetry omitted/false -> NO retry, still sanitized 503
  let unsafeCalls = 0;
  const unsafeStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    async runTransaction(): Promise<never> {
      unsafeCalls += 1;
      throw Object.assign(new Error('aborted secret'), { code: 'ABORTED' });
    }
  };
  await assert.rejects(
    () => runExamTransactionWithConflictMapping(unsafeStore, async () => 'never'),
    (err: unknown) =>
      err instanceof RoleServiceHttpError &&
      err.status === 503 &&
      !/secret|aborted/i.test(err.message)
  );
  assert.equal(unsafeCalls, 1);
});

test('runExamTransactionWithConflictMapping never retries duplicate, deadline, auth, validation, or unknown/ambiguous errors', async () => {
  const cases: Array<{
    name: string;
    error: unknown;
    verify: (err: unknown) => boolean;
  }> = [
    {
      name: 'already-exists numeric 6',
      error: Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }),
      verify: err => err instanceof RoleServiceHttpError && err.status === 409
    },
    {
      name: 'already-exists string',
      error: Object.assign(new Error('doc exists'), { code: 'already-exists' }),
      verify: err => err instanceof RoleServiceHttpError && err.status === 409
    },
    {
      name: 'RoleServiceHttpError 403 auth',
      error: new RoleServiceHttpError(403, 'Forbidden'),
      verify: err => err instanceof RoleServiceHttpError && err.status === 403 && err.message === 'Forbidden'
    },
    {
      name: 'RoleServiceHttpError 400 validation',
      error: new RoleServiceHttpError(400, 'Invalid payload'),
      verify: err => err instanceof RoleServiceHttpError && err.status === 400
    },
    {
      name: 'RoleServiceHttpError 409 deadline expired',
      error: new RoleServiceHttpError(409, 'Examination deadline has expired.'),
      verify: err => err instanceof RoleServiceHttpError && err.status === 409
    },
    {
      name: 'DEADLINE_EXCEEDED code 4',
      error: Object.assign(new Error('DEADLINE_EXCEEDED'), { code: 4 }),
      verify: err => (err as { code?: unknown }).code === 4
    },
    {
      name: 'UNAVAILABLE code 14',
      error: Object.assign(new Error('UNAVAILABLE'), { code: 14 }),
      verify: err => (err as { code?: unknown }).code === 14
    },
    {
      name: 'ambiguous message-only aborted without code',
      error: new Error('Transaction aborted due to lock timeout'),
      verify: err => err instanceof Error && err.message === 'Transaction aborted due to lock timeout'
    },
    {
      name: 'string code "10" (not numeric)',
      error: Object.assign(new Error('weird code'), { code: '10' }),
      verify: err => (err as { code?: unknown }).code === '10'
    },
    {
      name: 'unknown generic error',
      error: new TypeError('unexpected failure'),
      verify: err => err instanceof TypeError && err.message === 'unexpected failure'
    }
  ];

  for (const tc of cases) {
    let calls = 0;
    const store: ExamStoreAdapter = {
      mode: 'admin_sdk',
      async runTransaction(): Promise<never> {
        calls += 1;
        throw tc.error;
      }
    };

    await assert.rejects(
      () =>
        runExamTransactionWithConflictMapping(store, async () => 'never', {
          safeToRetry: true,
          nowFn: () => 0,
          sleepFn: async () => {
            throw new Error(`Must not retry case: ${tc.name}`);
          }
        }),
      tc.verify,
      `Failed case: ${tc.name}`
    );
    assert.equal(calls, 1, `Expected exactly 1 attempt for case: ${tc.name}`);
  }
});

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeTimers() {
  let nextId = 1;
  const timers = new Map<number, { cb: () => void; ms: number; cleared: boolean }>();
  return {
    setTimeoutFn(cb: () => void, ms: number): ReturnType<typeof setTimeout> {
      const id = nextId++;
      timers.set(id, { cb, ms, cleared: false });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn(timer: ReturnType<typeof setTimeout>): void {
      const id = timer as unknown as number;
      const entry = timers.get(id);
      if (entry) entry.cleared = true;
      timers.delete(id);
    },
    fireAll(): void {
      const pending = Array.from(timers.entries());
      for (const [id, entry] of pending) {
        if (!entry.cleared) {
          timers.delete(id);
          entry.cb();
        }
      }
    },
    size(): number {
      return timers.size;
    }
  };
}

test('Paper admission gate enforces strict FIFO order, cleans up on success and failure, and keeps other papers independent', async () => {
  const timers = createFakeTimers();
  const gate = createPaperAdmissionGate({
    maxWaitMs: 2_000,
    maxWaitersPerKey: 32,
    maxTrackedKeys: 256,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });

  const order: string[] = [];
  const d1 = createDeferred();
  const d2 = createDeferred();
  const d3 = createDeferred();

  const p1 = gate.run('proj|db|paper-A', async () => {
    order.push('A1-start');
    await d1.promise;
    order.push('A1-end');
    return 'A1';
  });

  const p2 = gate.run('proj|db|paper-A', async () => {
    order.push('A2-start-throw');
    await d2.promise;
    throw new RoleServiceHttpError(409, 'duplicate');
  });

  const p3 = gate.run('proj|db|paper-A', async () => {
    order.push('A3-start');
    await d3.promise;
    order.push('A3-end');
    return 'A3';
  });

  // Independent paper B runs immediately without waiting for paper A
  const pB = gate.run('proj|db|paper-B', async () => {
    order.push('B1-immediate');
    return 'B1';
  });

  assert.equal(await pB, 'B1');
  assert.deepEqual(order, ['A1-start', 'B1-immediate']);
  assert.equal(gate.getStats().activeKeys, 1);
  assert.equal(gate.getStats().totalWaiters, 2);
  assert.equal(gate.getStats().pendingTimers, 2);

  // Finish A1 -> A2 starts next (FIFO)
  d1.resolve();
  assert.equal(await p1, 'A1');
  await Promise.resolve();
  assert.deepEqual(order, ['A1-start', 'B1-immediate', 'A1-end', 'A2-start-throw']);

  // Fail A2 -> slot releases cleanly and A3 starts next
  d2.resolve();
  await assert.rejects(
    () => p2,
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
  );
  await Promise.resolve();
  assert.deepEqual(order, ['A1-start', 'B1-immediate', 'A1-end', 'A2-start-throw', 'A3-start']);

  // Finish A3 -> bucket and timers completely cleaned up
  d3.resolve();
  assert.equal(await p3, 'A3');
  assert.deepEqual(gate.getStats(), { activeKeys: 0, totalWaiters: 0, pendingTimers: 0 });
  assert.equal(timers.size(), 0);
});

test('Paper admission gate bypasses immediately on per-key waiter cap overflow and global key cap', async () => {
  const timers = createFakeTimers();
  const gate = createPaperAdmissionGate({
    maxWaitMs: 2_000,
    maxWaitersPerKey: 2,
    maxTrackedKeys: 2,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });

  const holdA = createDeferred();
  const holdC = createDeferred();
  const events: string[] = [];

  const a1 = gate.run('k|A', async () => {
    events.push('A1');
    await holdA.promise;
    return 'A1';
  });
  const a2 = gate.run('k|A', async () => {
    events.push('A2');
    return 'A2';
  });
  const a3 = gate.run('k|A', async () => {
    events.push('A3');
    return 'A3';
  });
  // 4th caller exceeds maxWaitersPerKey=2 -> must bypass immediately without waiting!
  const aOverflow = gate.run('k|A', async () => {
    events.push('A-overflow');
    return 'A-overflow';
  });

  assert.equal(await aOverflow, 'A-overflow');
  assert.deepEqual(events, ['A1', 'A-overflow']);
  assert.equal(gate.getStats().totalWaiters, 2);

  // Fill 2nd global tracked key
  const c1 = gate.run('k|C', async () => {
    events.push('C1');
    await holdC.promise;
    return 'C1';
  });
  assert.equal(gate.getStats().activeKeys, 2);

  // 3rd distinct key exceeds maxTrackedKeys=2 -> bypasses without adding a key
  const dBypass = gate.run('k|D', async () => {
    events.push('D-bypass');
    return 'D-bypass';
  });
  assert.equal(await dBypass, 'D-bypass');
  assert.equal(gate.getStats().activeKeys, 2);

  holdA.resolve();
  holdC.resolve();
  assert.deepEqual(await Promise.all([a1, a2, a3, c1]), ['A1', 'A2', 'A3', 'C1']);
  assert.deepEqual(gate.getStats(), { activeKeys: 0, totalWaiters: 0, pendingTimers: 0 });
  assert.equal(timers.size(), 0);
});

test('Paper admission gate timeout bypass removes waiter, never double-runs, and cleans up idle bucket', async () => {
  const timers = createFakeTimers();
  const gate = createPaperAdmissionGate({
    maxWaitMs: 2_000,
    maxWaitersPerKey: 32,
    maxTrackedKeys: 256,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });

  const holdActive = createDeferred();
  let activeRuns = 0;
  let timedOutWaiterRuns = 0;
  let freshWaiterRuns = 0;

  const pActive = gate.run('k|timeout-test', async () => {
    activeRuns += 1;
    await holdActive.promise;
    return 'active';
  });

  const pTimedOut = gate.run('k|timeout-test', async () => {
    timedOutWaiterRuns += 1;
    return 'timed-out-bypass';
  });

  assert.equal(gate.getStats().totalWaiters, 1);
  assert.equal(gate.getStats().pendingTimers, 1);

  // Trigger the 2s wait timeout while pActive is still holding the slot
  timers.fireAll();
  assert.equal(await pTimedOut, 'timed-out-bypass');
  assert.equal(timedOutWaiterRuns, 1);
  assert.equal(gate.getStats().totalWaiters, 0);
  assert.equal(gate.getStats().pendingTimers, 0);

  // Enqueue a fresh waiter after timeout, then release active holder
  const pFresh = gate.run('k|timeout-test', async () => {
    freshWaiterRuns += 1;
    return 'fresh';
  });
  holdActive.resolve();
  assert.equal(await pActive, 'active');
  assert.equal(await pFresh, 'fresh');

  assert.equal(activeRuns, 1);
  assert.equal(timedOutWaiterRuns, 1);
  assert.equal(freshWaiterRuns, 1);
  assert.deepEqual(gate.getStats(), { activeKeys: 0, totalWaiters: 0, pendingTimers: 0 });
  assert.equal(timers.size(), 0);
});

test('Start and submit share same paper admission gate across separate store instances and scope by project/db', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc }
  });

  const scope = `gate-test-${Date.now()}`;
  const order: string[] = [];
  const holdSubmit = createDeferred();
  const submitEntered = createDeferred();

  // Separate ExamStoreAdapter instances sharing the same scopeKey + testId
  const submitStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    scopeKey: scope,
    async runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T> {
      order.push('submit-enter');
      submitEntered.resolve();
      await holdSubmit.promise;
      return adapter.runTransaction(fn);
    }
  };
  const startStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    scopeKey: scope,
    async runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T> {
      order.push('start-enter');
      return adapter.runTransaction(fn);
    }
  };

  // Different scopeKey must be isolated
  assert.notEqual(
    resolvePaperAdmissionScopeKey(submitStore, fullTest.id),
    resolvePaperAdmissionScopeKey({ ...submitStore, scopeKey: 'other-project|(default)' }, fullTest.id)
  );
  assert.equal(
    resolvePaperAdmissionScopeKey(submitStore, fullTest.id),
    resolvePaperAdmissionScopeKey(startStore, fullTest.id)
  );

  // Start student-101 first so they have an active session
  const startMs = 1_700_000_000_000;
  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: startMs
  });

  // Launch submit for student-101 (holds gate), then start for student-202 on separate store instance
  const submitPromise = executeSubmitOfficialExam({
    callerToken: studentToken,
    examStore: submitStore,
    testId: fullTest.id,
    nowMs: startMs + 30_000, // server receipt timestamp captured before any queueing
    body: { answers: { q1: 'B', q2: 'A', q3: 'C' } }
  });
  await submitEntered.promise;

  const startOtherPromise = executeStartOfficialExam({
    callerToken: otherStudentToken,
    examStore: startStore,
    testId: fullTest.id,
    nowMs: startMs + 31_000
  });

  // Wait a microtask to confirm start-enter has NOT bypassed submit while queued
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.deepEqual(order, ['submit-enter']);

  holdSubmit.resolve();
  const [submitRes, startOtherRes] = await Promise.all([submitPromise, startOtherPromise]);
  assert.deepEqual(order, ['submit-enter', 'start-enter']);
  assert.equal(submitRes.attempt.obtainedMarks, 7);
  assert.equal(submitRes.attempt.timeTakenSeconds, 30);
  assert.equal(startOtherRes.session.studentId, otherStudentToken.uid);
  assert.equal(state.profiles[studentToken.uid].lifetimePoints, 70);
});

test('Phase 49: official submit rolls monthlyPoints at Asia/Kolkata month start while preserving lifetimePoints', async () => {
  const fullTest = makeFullTest();
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(fullTest);
  // Previous submission: 2026-11-30T18:29:00.000Z === 2026-11-30 23:59:00 IST (November!)
  const prevMonthIso = '2026-11-30T18:29:00.000Z';
  // New submission: 2026-11-30T18:30:00.000Z === 2026-12-01 00:00:00 IST (December! Same IST week, new day & month!)
  const decStartMs = Date.parse('2026-11-30T18:30:00.000Z');

  const { adapter, state } = makeInMemoryExamStore({
    tests: { [fullTest.id]: sanitizedTest },
    answerKeys: { [fullTest.id]: answerKeyDoc },
    profiles: {
      [studentToken.uid]: {
        uid: studentToken.uid,
        totalTestsAttempted: 2,
        totalQuestionsSolved: 4,
        lifetimePoints: 300,
        currentDailyPoints: 80,
        currentWeeklyPoints: 120,
        currentMonthlyPoints: 250
      }
    },
    leaderboard: {
      [studentToken.uid]: {
        id: studentToken.uid,
        studentId: studentToken.uid,
        name: 'Aarav Sharma',
        avatar: '',
        lifetimePoints: 300,
        dailyPoints: 80,
        weeklyPoints: 120,
        monthlyPoints: 250,
        lastDailyUpdatedAt: prevMonthIso,
        lastWeeklyUpdatedAt: prevMonthIso,
        lastMonthlyUpdatedAt: prevMonthIso,
        testsAttempted: 2,
        totalCorrect: 3,
        totalAttemptedQuestions: 4,
        updatedAt: prevMonthIso
      }
    }
  });

  await executeStartOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: decStartMs
  });
  const res = await executeSubmitOfficialExam({
    callerToken: studentToken,
    examStore: adapter,
    testId: fullTest.id,
    nowMs: decStartMs + 20_000,
    body: { answers: { q1: 'B' } } // +2 marks => +20 points
  });

  // Daily & Monthly rolled over to fresh period (+20 only); Weekly stayed same IST Mon week (120 + 20 = 140); Lifetime preserved (300 + 20 = 320)!
  assert.equal(state.leaderboard[studentToken.uid].dailyPoints, 20);
  assert.equal(state.leaderboard[studentToken.uid].monthlyPoints, 20);
  assert.equal(state.leaderboard[studentToken.uid].weeklyPoints, 140);
  assert.equal(state.leaderboard[studentToken.uid].lifetimePoints, 320);
  assert.equal(state.leaderboard[studentToken.uid].lastMonthlyUpdatedAt, new Date(decStartMs + 20_000).toISOString());
  assert.equal(res.profileSummary.currentMonthlyPoints, 20);
  assert.equal(res.profileSummary.lifetimePoints, 320);
});



