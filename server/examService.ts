import { randomUUID, createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { LeaderboardEntryDoc, Question, Test, TestAttempt } from '../src/types/quiz.ts';
import { getAdminFirestore, type VerifiedCallerToken } from './firebaseAdmin.ts';

type Data = Record<string, unknown>;
const ANSWERS = new Set(['A', 'B', 'C', 'D', 'E']);
const QUESTION_STATES = new Set([
  'answered',
  'not_answered',
  'not_visited',
  'marked_for_review',
  'answered_and_marked'
]);

export class ExamServiceHttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ExamServiceHttpError';
    this.status = status;
  }
}

function dbOrThrow(): Firestore {
  const db = getAdminFirestore();
  if (!db) {
    throw new ExamServiceHttpError(
      503,
      'Official exams are temporarily unavailable. Server-side Firebase Admin credentials are required.'
    );
  }
  return db;
}

function asRecord(value: unknown): Data | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : null;
}

function removeUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(removeUndefined);
  const record = asRecord(value);
  if (!record) return value;
  return Object.fromEntries(
    Object.entries(record)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, removeUndefined(item)])
  );
}

function safeString(value: unknown, maximum = 500): string | undefined {
  return typeof value === 'string' && value.length <= maximum ? value : undefined;
}

function isoDate(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    return (value.toDate() as Date).toISOString();
  }
  return '';
}

function normalizeQuestion(raw: unknown, testId: string): Question | null {
  const question = asRecord(raw);
  const options = asRecord(question?.options);
  if (!question || !options) return null;
  const questionId = safeString(question.id, 128);
  if (!questionId) return null;
  const answer = question.correctAnswer;
  if (!['A', 'B', 'C', 'D'].includes(String(answer))) return null;
  if (!['A', 'B', 'C', 'D'].every(key => typeof options[key] === 'string')) return null;
  if (typeof question.statement !== 'string' || !question.statement.trim()) return null;
  const marks = Number(question.marks);
  if (!Number.isFinite(marks) || marks <= 0) return null;

  return {
    id: questionId,
    testId,
    statement: question.statement.slice(0, 5000),
    statementHindi: safeString(question.statementHindi, 5000),
    imageURL: safeString(question.imageURL, 2000),
    options: {
      A: String(options.A).slice(0, 2000),
      B: String(options.B).slice(0, 2000),
      C: String(options.C).slice(0, 2000),
      D: String(options.D).slice(0, 2000)
    },
    correctAnswer: answer as Question['correctAnswer'],
    explanation: safeString(question.explanation, 5000) || '',
    subject: safeString(question.subject, 120) || '',
    topic: safeString(question.topic, 120) || '',
    difficulty: ['Easy', 'Medium', 'Hard'].includes(String(question.difficulty))
      ? (question.difficulty as Question['difficulty'])
      : 'Medium',
    marks,
    createdBy: safeString(question.createdBy, 128),
    createdByName: safeString(question.createdByName, 120)
  };
}

export function normalizeTest(id: string, raw: unknown): Test | null {
  const data = asRecord(raw);
  if (!data || data.status !== 'Published' || !Array.isArray(data.questions)) return null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
  if (data.questions.length === 0 || data.questions.length > 200) return null;
  const normalizedQuestions = data.questions.map(question => normalizeQuestion(question, id));
  if (normalizedQuestions.some(question => question === null)) return null;
  const questions = normalizedQuestions as Question[];
  if (new Set(questions.map(question => question.id)).size !== questions.length) return null;

  const durationMinutes = Number(data.durationMinutes);
  const maxMarks = Number(data.maxMarks);
  const marksPerCorrect = Number(data.marksPerCorrect);
  const negativeMarks = Number(data.negativeMarks);
  if (
    !Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 300 ||
    !Number.isFinite(maxMarks) || maxMarks <= 0 || maxMarks > 10000 ||
    !Number.isFinite(marksPerCorrect) || marksPerCorrect <= 0 ||
    !Number.isFinite(negativeMarks) || negativeMarks < 0
  ) return null;

  return {
    id,
    title: safeString(data.title, 200) || 'Assessment',
    description: safeString(data.description, 3000) || '',
    category: (safeString(data.category, 100) || 'Mock Test') as Test['category'],
    subject: safeString(data.subject, 120) || '',
    topic: safeString(data.topic, 120) || '',
    durationMinutes,
    totalQuestions: questions.length,
    maxMarks,
    marksPerCorrect,
    negativeMarkingEnabled: data.negativeMarkingEnabled === true,
    negativeMarks,
    startDate: safeString(data.startDate, 80),
    endDate: safeString(data.endDate, 80),
    status: 'Published',
    createdBy: safeString(data.createdBy, 128) || '',
    teacherName: safeString(data.teacherName, 120),
    createdAt: isoDate(data.createdAt),
    questions
  };
}

function sanitizeQuestion(question: Question): Omit<Question, 'correctAnswer' | 'explanation' | 'createdBy' | 'createdByName'> {
  const { correctAnswer: _answer, explanation: _explanation, createdBy: _createdBy, createdByName: _createdByName, ...safe } = question;
  return safe;
}

export function sanitizeTest(test: Test): unknown {
  const { createdBy: _createdBy, approvedBy: _approvedBy, approvedByName: _approvedByName, ...safe } = test;
  return { ...safe, questions: test.questions.map(sanitizeQuestion) };
}

export function sanitizeTestSummary(test: Test): unknown {
  const { createdBy: _createdBy, approvedBy: _approvedBy, approvedByName: _approvedByName, ...safe } = test;
  return { ...safe, questions: [] };
}

export function gradeExamSubmission(test: Test, answers: Record<string, string>) {
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let obtainedMarks = 0;

  for (const question of test.questions) {
    const choice = answers[question.id];
    if (!choice || choice === 'E') {
      unansweredCount += 1;
    } else if (choice === question.correctAnswer) {
      correctCount += 1;
      obtainedMarks += test.marksPerCorrect;
    } else {
      wrongCount += 1;
      if (test.negativeMarkingEnabled) obtainedMarks -= test.negativeMarks;
    }
  }

  const attemptedQuestions = correctCount + wrongCount;
  obtainedMarks = Math.min(test.maxMarks, Math.max(0, Math.round(obtainedMarks * 100) / 100));
  return {
    correctCount,
    wrongCount,
    unansweredCount,
    obtainedMarks,
    attemptedQuestions,
    accuracy: attemptedQuestions ? Math.round((correctCount / attemptedQuestions) * 1000) / 10 : 0
  };
}

function profileDefaults(uid: string): Data {
  return {
    uid,
    rankTitle: 'Academy Aspirant',
    totalTestsAttempted: 0,
    totalQuestionsSolved: 0,
    averageAccuracy: 0,
    lifetimePoints: 0,
    currentDailyPoints: 0,
    currentWeeklyPoints: 0,
    currentGlobalRank: 0,
    streakDays: 0
  };
}

async function requireActiveStudent(db: Firestore, caller: VerifiedCallerToken): Promise<Data> {
  const userSnapshot = await db.collection('users').doc(caller.uid).get();
  const user = userSnapshot.data();
  if (!userSnapshot.exists || !user) throw new ExamServiceHttpError(403, 'A registered student account is required.');
  if (user.accountStatus === 'Suspended') throw new ExamServiceHttpError(403, 'This account cannot take an exam.');
  if (user.role !== 'student') throw new ExamServiceHttpError(403, 'Only student accounts can take official exams.');
  return user;
}

export async function executeGetPublishedTests(): Promise<unknown[]> {
  const db = dbOrThrow();
  const snapshot = await db.collection('tests').where('status', '==', 'Published').limit(300).get();
  return snapshot.docs
    .map(document => normalizeTest(document.id, document.data()))
    .filter((test): test is Test => test !== null)
    .map(sanitizeTestSummary);
}

export async function executeStartExam(params: {
  caller: VerifiedCallerToken;
  testId: unknown;
}): Promise<{ sessionId: string; test: unknown; startedAt: string; deadlineMs: number; leaderboardPublicId: string }> {
  const db = dbOrThrow();
  const user = await requireActiveStudent(db, params.caller);
  const testId = typeof params.testId === 'string' ? params.testId : '';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(testId)) throw new ExamServiceHttpError(400, 'Invalid assessment ID.');

  const lockId = createHash('sha256').update(`${params.caller.uid}:${testId}`).digest('hex');
  const lockRef = db.collection('examLocks').doc(lockId);
  const testRef = db.collection('tests').doc(testId);
  const profileRef = db.collection('studentProfiles').doc(params.caller.uid);

  return db.runTransaction(async transaction => {
    const lockSnapshot = await transaction.get(lockRef);
    if (lockSnapshot.exists) {
      const lock = lockSnapshot.data() || {};
      if (lock.status === 'submitted') throw new ExamServiceHttpError(409, 'This assessment has already been submitted.');
      if (lock.status !== 'active' || typeof lock.sessionId !== 'string') {
        throw new ExamServiceHttpError(409, 'An exam session already exists and needs administrator review.');
      }
      const sessionRef = db.collection('examSessions').doc(lock.sessionId);
      const sessionSnapshot = await transaction.get(sessionRef);
      if (!sessionSnapshot.exists) throw new ExamServiceHttpError(503, 'The existing exam session could not be recovered.');
      const session = sessionSnapshot.data() || {};
      const test = session.testSnapshot as Test | undefined;
      if (!test || session.studentId !== params.caller.uid) throw new ExamServiceHttpError(403, 'Invalid exam session.');
      const profileSnapshot = await transaction.get(profileRef);
      const profile = profileSnapshot.data() || {};
      const storedPublicId = typeof profile.leaderboardPublicId === 'string' && /^[0-9a-f]{32}$/.test(profile.leaderboardPublicId)
        ? profile.leaderboardPublicId
        : typeof session.leaderboardPublicId === 'string' && /^[0-9a-f]{32}$/.test(session.leaderboardPublicId)
          ? session.leaderboardPublicId
          : randomUUID().replace(/-/g, '');
      if (!profileSnapshot.exists || profile.leaderboardPublicId !== storedPublicId || profile.leaderboardPublicIdVersion !== 2) {
        transaction.set(profileRef, {
          ...profileDefaults(params.caller.uid), ...profile,
          leaderboardPublicId: storedPublicId,
          leaderboardPublicIdVersion: 2
        }, { merge: true });
      }
      if (session.leaderboardPublicId !== storedPublicId) {
        transaction.set(sessionRef, { leaderboardPublicId: storedPublicId }, { merge: true });
      }
      return {
        sessionId: lock.sessionId,
        test: sanitizeTest(test),
        startedAt: String(session.startedAt || ''),
        deadlineMs: Number(session.deadlineMs) || 0,
        leaderboardPublicId: storedPublicId
      };
    }

    const [testSnapshot, profileSnapshot, previousAttempts] = await Promise.all([
      transaction.get(testRef),
      transaction.get(profileRef),
      transaction.get(db.collection('testAttempts').where('testId', '==', testId).where('studentId', '==', params.caller.uid).limit(1))
    ]);
    if (!testSnapshot.exists) throw new ExamServiceHttpError(404, 'Assessment not found.');
    const test = normalizeTest(testSnapshot.id, testSnapshot.data());
    if (!test) throw new ExamServiceHttpError(409, 'This assessment is not ready to take.');
    const now = Date.now();
    if (test.startDate && new Date(test.startDate).getTime() > now) throw new ExamServiceHttpError(409, 'This assessment is not open yet.');
    if (test.endDate && new Date(test.endDate).getTime() < now) throw new ExamServiceHttpError(409, 'This assessment has ended.');
    if (!previousAttempts.empty) throw new ExamServiceHttpError(409, 'This assessment has already been submitted.');

    const profile = profileSnapshot.data() || {};
    const leaderboardPublicId = typeof profile.leaderboardPublicId === 'string' && /^[0-9a-f]{32}$/.test(profile.leaderboardPublicId)
      ? profile.leaderboardPublicId
      : randomUUID().replace(/-/g, '');
    const sessionId = randomUUID();
    const startedAt = new Date(now).toISOString();
    const deadlineMs = now + test.durationMinutes * 60_000;
    const sessionRef = db.collection('examSessions').doc(sessionId);
    transaction.create(sessionRef, {
      id: sessionId,
      lockId,
      testId,
      studentId: params.caller.uid,
      studentName: safeString(user.displayName, 120) || safeString(user.name, 120) || safeString(params.caller.name, 120) || 'Candidate',
      leaderboardPublicId,
      status: 'active',
      startedAt,
      deadlineMs,
      testSnapshot: removeUndefined(test)
    });
    transaction.create(lockRef, { studentId: params.caller.uid, testId, status: 'active', sessionId, createdAt: startedAt });
    transaction.set(profileRef, {
      ...profileDefaults(params.caller.uid), ...profile,
      leaderboardPublicId,
      leaderboardPublicIdVersion: 2
    }, { merge: true });
    return { sessionId, test: sanitizeTest(test), startedAt, deadlineMs, leaderboardPublicId };
  });
}

function normalizeSubmittedAnswers(value: unknown, questionIds: Set<string>): Record<string, string> {
  const answers = asRecord(value);
  if (!answers || Object.keys(answers).length > 200) throw new ExamServiceHttpError(400, 'Invalid answer set.');
  const normalized: Record<string, string> = {};
  for (const [questionId, answer] of Object.entries(answers)) {
    if (!questionIds.has(questionId) || typeof answer !== 'string' || !ANSWERS.has(answer)) {
      throw new ExamServiceHttpError(400, 'The submitted answers do not match this assessment.');
    }
    normalized[questionId] = answer;
  }
  return normalized;
}

export async function executeSubmitExam(params: {
  caller: VerifiedCallerToken;
  sessionId: unknown;
  answers: unknown;
  questionStates: unknown;
}): Promise<{ attempt: TestAttempt; reviewTest: Test; leaderboardPublicId: string }> {
  const db = dbOrThrow();
  await requireActiveStudent(db, params.caller);
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new ExamServiceHttpError(400, 'Invalid exam session.');

  const sessionRef = db.collection('examSessions').doc(sessionId);
  const attemptId = `att_${sessionId.replace(/-/g, '')}`;
  const attemptRef = db.collection('testAttempts').doc(attemptId);

  return db.runTransaction(async transaction => {
    const sessionSnapshot = await transaction.get(sessionRef);
    if (!sessionSnapshot.exists) throw new ExamServiceHttpError(404, 'Exam session not found.');
    const session = sessionSnapshot.data() || {};
    if (session.studentId !== params.caller.uid) throw new ExamServiceHttpError(403, 'This exam session belongs to another account.');
    const test = session.testSnapshot as Test | undefined;
    if (!test || !Array.isArray(test.questions) || !test.questions.length) throw new ExamServiceHttpError(503, 'The assessment data could not be verified.');

    const lockId = String(session.lockId || '');
    if (!/^[0-9a-f]{64}$/.test(lockId)) throw new ExamServiceHttpError(503, 'The exam lock could not be verified.');
    const lockRef = db.collection('examLocks').doc(lockId);
    const [lockSnapshot, profileSnapshot, settingsSnapshot, leaderboardSnapshot, priorAttemptSnapshot] = await Promise.all([
      transaction.get(lockRef),
      transaction.get(db.collection('studentProfiles').doc(params.caller.uid)),
      transaction.get(db.collection('platformSettings').doc('global')),
      transaction.get(db.collection('leaderboardEntries').doc(String(session.leaderboardPublicId || ''))),
      transaction.get(attemptRef)
    ]);

    if (session.status === 'submitted' || lockSnapshot.data()?.status === 'submitted') {
      if (!priorAttemptSnapshot.exists) throw new ExamServiceHttpError(409, 'This assessment has already been submitted.');
      return {
        attempt: priorAttemptSnapshot.data() as TestAttempt,
        reviewTest: test,
        leaderboardPublicId: String(session.leaderboardPublicId || '')
      };
    }
    if (!lockSnapshot.exists || lockSnapshot.data()?.status !== 'active') throw new ExamServiceHttpError(409, 'This exam session cannot be submitted.');

    const questionIds = new Set(test.questions.map(question => question.id));
    const answers = normalizeSubmittedAnswers(params.answers, questionIds);
    const rawStates = asRecord(params.questionStates) || {};
    const questionStates: Record<string, TestAttempt['questionStates'][string]> = {};
    for (const questionId of questionIds) {
      const state = rawStates[questionId];
      questionStates[questionId] = typeof state === 'string' && QUESTION_STATES.has(state)
        ? (state as TestAttempt['questionStates'][string])
        : 'not_visited';
    }

    const nowMs = Date.now();
    const deadlineMs = Number(session.deadlineMs) || 0;
    const afterDeadlineGrace = deadlineMs > 0 && nowMs > deadlineMs + 60_000;
    const effectiveAnswers = afterDeadlineGrace ? {} : answers;
    const grade = gradeExamSubmission(test, effectiveAnswers);
    const { correctCount, wrongCount, unansweredCount, obtainedMarks, attemptedQuestions, accuracy } = grade;
    const startedMs = new Date(String(session.startedAt || '')).getTime();
    const durationSeconds = Math.max(1, Math.floor(test.durationMinutes * 60));
    const timeTakenSeconds = Math.max(1, Math.min(durationSeconds, Math.floor((nowMs - (Number.isFinite(startedMs) ? startedMs : nowMs)) / 1000)));
    const submittedAt = new Date(nowMs).toISOString();
    const attempt: TestAttempt = {
      id: attemptId,
      testId: test.id,
      testTitle: test.title,
      category: test.category,
      subject: test.subject,
      studentId: params.caller.uid,
      studentName: String(session.studentName || 'Candidate'),
      answers: effectiveAnswers as TestAttempt['answers'],
      questionStates,
      correctCount,
      wrongCount,
      unansweredCount,
      obtainedMarks,
      maxMarks: test.maxMarks,
      accuracy,
      timeTakenSeconds,
      startedAt: String(session.startedAt),
      submittedAt
    };

    const profileRef = db.collection('studentProfiles').doc(params.caller.uid);
    const profile = profileSnapshot.data() || profileDefaults(params.caller.uid);
    const pointsEarned = Math.round(obtainedMarks * 10);
    const solvedCount = correctCount + wrongCount;
    const updatedProfile: Data = {
      ...profile,
      uid: params.caller.uid,
      totalTestsAttempted: (Number(profile.totalTestsAttempted) || 0) + 1,
      totalQuestionsSolved: (Number(profile.totalQuestionsSolved) || 0) + solvedCount,
      lifetimePoints: (Number(profile.lifetimePoints) || 0) + pointsEarned,
      currentDailyPoints: (Number(profile.currentDailyPoints) || 0) + pointsEarned,
      currentWeeklyPoints: (Number(profile.currentWeeklyPoints) || 0) + pointsEarned,
      leaderboardPublicId: String(session.leaderboardPublicId || '')
    };

    const existingLeaderboard = leaderboardSnapshot.data() || {};
    const settings = settingsSnapshot.data() || {};
    const dailyAnchor = Math.max(nowMs - 24 * 60 * 60 * 1000, settings.dailyResetAt ? new Date(String(settings.dailyResetAt)).getTime() : 0);
    const weeklyAnchor = Math.max(nowMs - 7 * 24 * 60 * 60 * 1000, settings.weeklyResetAt ? new Date(String(settings.weeklyResetAt)).getTime() : 0);
    const dailyIsCurrent = typeof existingLeaderboard.lastDailyUpdatedAt === 'string' && new Date(existingLeaderboard.lastDailyUpdatedAt).getTime() >= dailyAnchor;
    const weeklyIsCurrent = typeof existingLeaderboard.lastWeeklyUpdatedAt === 'string' && new Date(existingLeaderboard.lastWeeklyUpdatedAt).getTime() >= weeklyAnchor;
    updatedProfile.currentDailyPoints = (dailyIsCurrent ? Number(profile.currentDailyPoints) || 0 : 0) + pointsEarned;
    updatedProfile.currentWeeklyPoints = (weeklyIsCurrent ? Number(profile.currentWeeklyPoints) || 0 : 0) + pointsEarned;
    const publicId = String(session.leaderboardPublicId || '');
    if (!/^[0-9a-f]{32}$/.test(publicId)) throw new ExamServiceHttpError(503, 'The public leaderboard identity could not be verified.');
    const leaderboardEntry: LeaderboardEntryDoc = {
      id: publicId,
      studentId: publicId,
      publicIdVersion: 2 as const,
      name: String(session.studentName || 'Candidate').slice(0, 120),
      avatar: `https://api.dicebear.com/7.x/identicon/svg?seed=${publicId}`,
      lifetimePoints: (Number(existingLeaderboard.lifetimePoints) || 0) + pointsEarned,
      dailyPoints: (dailyIsCurrent ? Number(existingLeaderboard.dailyPoints) || 0 : 0) + pointsEarned,
      weeklyPoints: (weeklyIsCurrent ? Number(existingLeaderboard.weeklyPoints) || 0 : 0) + pointsEarned,
      lastDailyUpdatedAt: submittedAt,
      lastWeeklyUpdatedAt: submittedAt,
      testsAttempted: (Number(existingLeaderboard.testsAttempted) || 0) + 1,
      totalCorrect: (Number(existingLeaderboard.totalCorrect) || 0) + correctCount,
      totalAttemptedQuestions: (Number(existingLeaderboard.totalAttemptedQuestions) || 0) + solvedCount,
      updatedAt: submittedAt
    };

    transaction.create(attemptRef, attempt);
    transaction.set(sessionRef, { status: 'submitted', submittedAt, result: attempt }, { merge: true });
    transaction.set(lockRef, { status: 'submitted', submittedAt, attemptId }, { merge: true });
    transaction.set(profileRef, updatedProfile, { merge: true });
    transaction.set(db.collection('leaderboardEntries').doc(publicId), leaderboardEntry);
    return { attempt, reviewTest: test, leaderboardPublicId: publicId };
  });
}

export async function executeGetLeaderboard(): Promise<LeaderboardEntryDoc[]> {
  const db = dbOrThrow();
  const snapshot = await db.collection('leaderboardEntries').where('publicIdVersion', '==', 2).get();
  return snapshot.docs.flatMap(document => {
    const data = document.data();
    const publicId = /^[0-9a-f]{32}$/.test(document.id) ? document.id : '';
    if (!publicId || data.publicIdVersion !== 2 || data.studentId !== publicId || typeof data.name !== 'string') return [];
    return [{
      id: publicId,
      studentId: publicId,
      publicIdVersion: 2 as const,
      name: data.name.slice(0, 120),
      avatar: typeof data.avatar === 'string' ? data.avatar.slice(0, 500) : '',
      lifetimePoints: Number(data.lifetimePoints) || 0,
      dailyPoints: Number(data.dailyPoints) || 0,
      weeklyPoints: Number(data.weeklyPoints) || 0,
      lastDailyUpdatedAt: typeof data.lastDailyUpdatedAt === 'string' ? data.lastDailyUpdatedAt : undefined,
      lastWeeklyUpdatedAt: typeof data.lastWeeklyUpdatedAt === 'string' ? data.lastWeeklyUpdatedAt : undefined,
      testsAttempted: Number(data.testsAttempted) || 0,
      totalCorrect: Number(data.totalCorrect) || 0,
      totalAttemptedQuestions: Number(data.totalAttemptedQuestions) || 0,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : ''
    }];
  }).sort((a, b) => b.lifetimePoints - a.lifetimePoints).slice(0, 100);
}

export async function executeGetMyLeaderboardId(caller: VerifiedCallerToken): Promise<{ studentId: string | null }> {
  const db = dbOrThrow();
  await requireActiveStudent(db, caller);
  const profile = await db.collection('studentProfiles').doc(caller.uid).get();
  const profileData = profile.data() || {};
  const publicId = profileData.leaderboardPublicId;
  return {
    studentId: profileData.leaderboardPublicIdVersion === 2 && typeof publicId === 'string' && /^[0-9a-f]{32}$/.test(publicId)
      ? publicId
      : null
  };
}
