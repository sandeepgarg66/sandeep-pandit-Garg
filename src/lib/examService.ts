import {
  collection,
  getDocs,
  query,
  where,
  limit
} from 'firebase/firestore';
import { db, auth, firebaseProjectScope } from './firebase';
import {
  Test,
  Question,
  TestAttempt,
  StudentResponseKey,
  QuestionState,
  StudentProfile,
  SanitizedExamQuestion,
  ActiveExamTest,
  ExamSessionMetadata,
  ImmutableAttemptScorecard,
  PlatformSettings
} from '../types/quiz';
import {
  DEFAULT_QUESTION_MARKS,
  resolveQuestionMarks,
  calculateTestTotalMarks,
  roundMarks
} from './questionMarks';
import { isDemoTestRecord } from './demoMode';
import { buildDeterministicAttemptIdPure } from './testAnswerKeys';
import {
  PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE,
  sanitizeStudentFacingError
} from './studentMetrics';
import {
  ExamApiError,
  executeAuthenticatedExamRequest,
  type ExamApiErrorCode
} from './examLifecycleResilience';
import type {
  OfficialTestStanding,
  OfficialTestStandingsPage
} from './testStanding';

const ATTEMPTS_COLLECTION = 'testAttempts';

export type { SanitizedExamQuestion, ExamApiErrorCode };
export { ExamApiError };

export type OfficialExamServerStatus = 'checking' | 'ready' | 'unavailable';

export interface OfficialExamReadinessResult {
  status: 'ready' | 'unavailable';
  checkedAtMs: number;
}

export const SPARK_PROJECT_ID = 'sanskar-x-narutoquiz';
const SPARK_DEFAULT_DATABASE_ID = '(default)';

export interface ExamSessionProjectScope {
  projectId: string;
  databaseId?: string;
}

export interface ActiveExamSession {
  testId: string;
  studentId: string;
  startedAt: string;
  serverDeadlineMs: number;
  answers: Record<string, StudentResponseKey>;
  questionStates: Record<string, QuestionState>;
  currentQuestionIndex: number;
  isSubmitted?: boolean;
  lastSavedAt?: string;
  projectId?: string;
  databaseId?: string;
}

/**
 * Strips answer keys and explanations from questions before sending to candidate examination view.
 * Security Invariant: Students must NEVER receive correctAnswer or explanation during an active examination.
 */
export function sanitizeQuestionsForCandidate(questions: Question[]): SanitizedExamQuestion[] {
  return questions.map(q => ({
    id: q.id,
    testId: q.testId,
    statement: q.statement,
    statementHindi: q.statementHindi,
    imageURL: q.imageURL,
    options: {
      A: q.options.A,
      B: q.options.B,
      C: q.options.C,
      D: q.options.D
    },
    subject: q.subject,
    topic: q.topic,
    difficulty: q.difficulty,
    marks: resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS)
  }));
}

export function sanitizeTestForCandidate(test: Test): ActiveExamTest {
  return {
    ...test,
    questions: sanitizeQuestionsForCandidate(test.questions)
  };
}

/**
 * Deterministic Firestore document ID enforcing One Student + One Test = One Attempt
 * while staying within Firestore Rules `isValidId` (`^[a-zA-Z0-9_-]{1,128}$`).
 */
export function buildDeterministicAttemptId(testId: string, studentId: string): string {
  return buildDeterministicAttemptIdPure(testId, studentId);
}

/**
 * Pure grading calculation obeying 5-option OMR Option E protocol.
 * Used exclusively for local Demo Mode and unit verification — official tests are graded server-side.
 */
export function evaluateTestAttempt(params: {
  test: Test;
  studentId: string;
  studentName: string;
  answers: Record<string, StudentResponseKey>;
  questionStates: Record<string, QuestionState>;
  startedAt: string;
  nowMs?: number;
}): TestAttempt {
  const {
    test,
    studentId,
    studentName,
    answers,
    questionStates,
    startedAt,
    nowMs = Date.now()
  } = params;

  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let obtainedMarks = 0;

  test.questions.forEach(q => {
    const userChoice = answers[q.id];

    // OPTION E MANDATE:
    // Option E represents leaving question unanswered in OMR format.
    // Treated strictly as unanswered with 0 marks and 0 negative deduction.
    if (!userChoice || userChoice === 'E') {
      unansweredCount++;
    } else if (userChoice === q.correctAnswer) {
      correctCount++;
      obtainedMarks += resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS);
    } else {
      wrongCount++;
      if (test.negativeMarkingEnabled) {
        const negPenalty = Number(test.negativeMarks);
        if (Number.isFinite(negPenalty) && negPenalty > 0) {
          obtainedMarks -= negPenalty;
        }
      }
    }
  });

  obtainedMarks = Math.max(0, roundMarks(obtainedMarks));
  const totalAttempted = correctCount + wrongCount;
  const accuracy =
    totalAttempted > 0 ? Math.round((correctCount / totalAttempted) * 1000) / 10 : 0;

  const startMs = startedAt ? new Date(startedAt).getTime() : nowMs;
  const validStartMs = Number.isFinite(startMs) ? startMs : nowMs;
  const elapsedSeconds = Math.max(
    1,
    Math.min(test.durationMinutes * 60, Math.floor((nowMs - validStartMs) / 1000))
  );

  const attemptId = buildDeterministicAttemptId(test.id, studentId);
  const computedMaxMarks = calculateTestTotalMarks(test.questions, test.maxMarks);

  return {
    id: attemptId,
    testId: test.id,
    testTitle: test.title,
    category: test.category,
    subject: test.subject,
    studentId,
    studentName,
    answers: { ...answers },
    questionStates: { ...questionStates },
    correctCount,
    wrongCount,
    unansweredCount,
    obtainedMarks,
    maxMarks: computedMaxMarks,
    accuracy,
    timeTakenSeconds: elapsedSeconds,
    startedAt: startedAt || new Date(validStartMs).toISOString(),
    submittedAt: new Date(nowMs).toISOString()
  };
}

/**
 * Checks if a candidate has already attempted a test.
 * One Student + One Test = One Attempt.
 */
export async function checkStudentAttempted(testId: string, studentId: string): Promise<TestAttempt | null> {
  if (!studentId || !testId) return null;

  try {
    const q = query(
      collection(db, ATTEMPTS_COLLECTION),
      where('testId', '==', testId),
      where('studentId', '==', studentId),
      limit(1)
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const docData = snap.docs[0].data();
      return docData as TestAttempt;
    }
    return null;
  } catch (error) {
    console.warn('Attempt check error:', error);
    return null;
  }
}

/**
 * Fetch all official submissions made by a candidate for performance records.
 */
export async function fetchCandidateSubmissions(studentId: string): Promise<TestAttempt[]> {
  if (!studentId) return [];

  const q = query(
    collection(db, ATTEMPTS_COLLECTION),
    where('studentId', '==', studentId)
  );
  const snap = await getDocs(q);
  const results: TestAttempt[] = [];
  snap.forEach(d => {
    results.push(d.data() as TestAttempt);
  });
  results.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
  return results;
}

function safeStorageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or private-mode errors so in-memory answers remain responsive
  }
}

function safeStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors
  }
}

function normalizeSessionDatabaseId(databaseId?: string): string {
  const trimmed = typeof databaseId === 'string' ? databaseId.trim() : '';
  return trimmed || SPARK_DEFAULT_DATABASE_ID;
}

export function isSparkProjectScope(scope?: ExamSessionProjectScope | null): boolean {
  return Boolean(scope && scope.projectId === SPARK_PROJECT_ID);
}

/**
 * Builds the localStorage key for an active exam session draft.
 * - Legacy/non-Spark projects preserve the exact historical key: `active_session_${testId}_${studentId}`.
 * - Spark (`sanskar-x-narutoquiz`) uses a disjoint, encoded, project+database-scoped key so drafts
 *   never collide with, read, merge, or delete legacy keys on the same origin even for identical UIDs.
 */
export function buildExamSessionStorageKey(
  testId: string,
  studentId: string,
  scope: ExamSessionProjectScope = firebaseProjectScope
): string {
  if (isSparkProjectScope(scope)) {
    const dbId = normalizeSessionDatabaseId(scope.databaseId);
    return `active_session:${encodeURIComponent(scope.projectId)}:${encodeURIComponent(dbId)}:${encodeURIComponent(testId)}:${encodeURIComponent(studentId)}`;
  }
  return `active_session_${testId}_${studentId}`;
}

function parseStoredExamSession(
  raw: string | null,
  studentId: string,
  testId: string,
  scope: ExamSessionProjectScope
): ActiveExamSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const candidate = parsed as ActiveExamSession;
    if (isSparkProjectScope(scope)) {
      const expectedDbId = normalizeSessionDatabaseId(scope.databaseId);
      if (candidate.projectId !== scope.projectId || candidate.databaseId !== expectedDbId) {
        return null;
      }
      if (candidate.testId !== testId || candidate.studentId !== studentId) {
        return null;
      }
      return candidate;
    }
    if (candidate.studentId && candidate.studentId !== studentId) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

function stampSessionScope(
  session: ActiveExamSession,
  scope: ExamSessionProjectScope
): ActiveExamSession {
  if (!isSparkProjectScope(scope)) {
    return session;
  }
  return {
    ...session,
    projectId: scope.projectId,
    databaseId: normalizeSessionDatabaseId(scope.databaseId)
  };
}

/**
 * Reads a stored active exam session draft strictly within the current project+database scope
 * and student UID without modifying or migrating any storage entry.
 */
export function readStoredActiveExamSession(
  testId: string,
  studentId: string,
  scope: ExamSessionProjectScope = firebaseProjectScope
): ActiveExamSession | null {
  if (!testId || !studentId) return null;
  const sessionKey = buildExamSessionStorageKey(testId, studentId, scope);
  return parseStoredExamSession(safeStorageGet(sessionKey), studentId, testId, scope);
}

/**
 * Initializes a local Demo exam session.
 * Never writes questions, correctAnswer, or explanations to localStorage.
 */
export function initializeExamSession(
  test: ActiveExamTest,
  studentId: string,
  scope: ExamSessionProjectScope = firebaseProjectScope
): ActiveExamSession {
  const sessionKey = buildExamSessionStorageKey(test.id, studentId, scope);
  const now = Date.now();
  const parsed = parseStoredExamSession(safeStorageGet(sessionKey), studentId, test.id, scope);

  if (parsed && !parsed.isSubmitted && parsed.serverDeadlineMs > now) {
    return parsed;
  }

  const durationMs = test.durationMinutes * 60 * 1000;
  const deadlineMs = now + durationMs;

  const initialStates: Record<string, QuestionState> = {};
  test.questions.forEach((q, idx) => {
    initialStates[q.id] = idx === 0 ? 'not_answered' : 'not_visited';
  });

  const session: ActiveExamSession = stampSessionScope(
    {
      testId: test.id,
      studentId,
      startedAt: new Date(now).toISOString(),
      serverDeadlineMs: deadlineMs,
      answers: {},
      questionStates: initialStates,
      currentQuestionIndex: 0,
      isSubmitted: false
    },
    scope
  );

  safeStorageSet(sessionKey, JSON.stringify(session));
  return session;
}

/**
 * Synchronizes local UI draft answers/states against the authoritative server exam session.
 * Server `startedAt` and `serverDeadlineMs` are strictly immutable from the client.
 */
export function syncSessionWithServerMetadata(
  test: ActiveExamTest,
  studentId: string,
  serverSession: ExamSessionMetadata,
  scope: ExamSessionProjectScope = firebaseProjectScope
): ActiveExamSession {
  const sessionKey = buildExamSessionStorageKey(test.id, studentId, scope);
  const initialStates: Record<string, QuestionState> = {};
  test.questions.forEach((q, idx) => {
    initialStates[q.id] = idx === 0 ? 'not_answered' : 'not_visited';
  });

  let restoredAnswers: Record<string, StudentResponseKey> = {};
  let restoredStates: Record<string, QuestionState> = initialStates;
  let restoredIdx = 0;

  const parsed = parseStoredExamSession(safeStorageGet(sessionKey), studentId, test.id, scope);
  if (
    parsed &&
    !parsed.isSubmitted &&
    parsed.startedAt === serverSession.startedAt &&
    parsed.serverDeadlineMs === serverSession.serverDeadlineMs
  ) {
    restoredAnswers = parsed.answers || {};
    restoredStates = { ...initialStates, ...(parsed.questionStates || {}) };
    restoredIdx = Math.max(
      0,
      Math.min(test.questions.length - 1, Number(parsed.currentQuestionIndex) || 0)
    );
  }

  const synced: ActiveExamSession = stampSessionScope(
    {
      testId: test.id,
      studentId,
      startedAt: serverSession.startedAt,
      serverDeadlineMs: serverSession.serverDeadlineMs,
      answers: restoredAnswers,
      questionStates: restoredStates,
      currentQuestionIndex: restoredIdx,
      isSubmitted: false
    },
    scope
  );

  safeStorageSet(sessionKey, JSON.stringify(synced));
  return synced;
}

export function persistExamSession(
  sessionOrTestId: ActiveExamSession | string,
  studentId?: string,
  data?: Partial<ActiveExamSession>,
  scope: ExamSessionProjectScope = firebaseProjectScope
): void {
  if (typeof sessionOrTestId === 'string') {
    const sId = studentId || 'anonymous';
    const sessionKey = buildExamSessionStorageKey(sessionOrTestId, sId, scope);
    const parsedExisting = parseStoredExamSession(
      safeStorageGet(sessionKey),
      sId,
      sessionOrTestId,
      scope
    );
    const existingObj: Partial<ActiveExamSession> = parsedExisting ?? {};
    const merged: ActiveExamSession = stampSessionScope(
      {
        testId: sessionOrTestId,
        studentId: sId,
        startedAt: String(data?.startedAt ?? existingObj.startedAt ?? ''),
        serverDeadlineMs: Number(data?.serverDeadlineMs ?? existingObj.serverDeadlineMs ?? 0),
        answers: (data?.answers ?? existingObj.answers ?? {}) as Record<string, StudentResponseKey>,
        questionStates: (data?.questionStates ?? existingObj.questionStates ?? {}) as Record<string, QuestionState>,
        currentQuestionIndex: Number(data?.currentQuestionIndex ?? existingObj.currentQuestionIndex ?? 0),
        isSubmitted: Boolean(data?.isSubmitted ?? existingObj.isSubmitted ?? false),
        lastSavedAt: data?.lastSavedAt
      },
      scope
    );
    safeStorageSet(sessionKey, JSON.stringify(merged));
  } else {
    const sessionKey = buildExamSessionStorageKey(
      sessionOrTestId.testId,
      sessionOrTestId.studentId,
      scope
    );
    const sanitizedSession: ActiveExamSession = stampSessionScope(
      {
        testId: sessionOrTestId.testId,
        studentId: sessionOrTestId.studentId,
        startedAt: sessionOrTestId.startedAt,
        serverDeadlineMs: sessionOrTestId.serverDeadlineMs,
        answers: sessionOrTestId.answers,
        questionStates: sessionOrTestId.questionStates,
        currentQuestionIndex: sessionOrTestId.currentQuestionIndex,
        isSubmitted: sessionOrTestId.isSubmitted,
        lastSavedAt: sessionOrTestId.lastSavedAt
      },
      scope
    );
    safeStorageSet(sessionKey, JSON.stringify(sanitizedSession));
  }
}

/**
 * Clears the active exam session upon confirmed finality or cancellation.
 */
export function clearExamSession(
  testId: string,
  studentId: string,
  scope: ExamSessionProjectScope = firebaseProjectScope
): void {
  const sessionKey = buildExamSessionStorageKey(testId, studentId, scope);
  safeStorageRemove(sessionKey);
}

export const OFFICIAL_EXAM_READINESS_FRESH_TTL_MS = 30_000;

export async function fetchOfficialExamServerReadiness(
  timeoutMs: number = 8000
): Promise<OfficialExamReadinessResult> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    const response = await fetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal
    });
    if (!response.ok) {
      return { status: 'unavailable', checkedAtMs: Date.now() };
    }
    const data = (await response.json().catch(() => null)) as {
      ok?: unknown;
      adminSdkConfigured?: unknown;
    } | null;
    return {
      status: data?.ok === true && data?.adminSdkConfigured === true ? 'ready' : 'unavailable',
      checkedAtMs: Date.now()
    };
  } catch {
    return { status: 'unavailable', checkedAtMs: Date.now() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Starts or resumes an official examination session via authenticated backend route.
 * Returns sanitized questions WITHOUT answer keys or explanations, plus server deadline.
 */
export async function startOfficialExamViaApi(
  testId: string,
  options?: { expectedUid?: string }
): Promise<{
  test: ActiveExamTest;
  session: ExamSessionMetadata;
}> {
  return executeAuthenticatedExamRequest({
    url: `/api/exams/${encodeURIComponent(testId)}/start`,
    method: 'POST',
    expectedUid: options?.expectedUid,
    getCurrentUser: () => auth.currentUser,
    operation: 'start',
    fallbackMessage: PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE,
    validatePayload: raw => {
      const obj = raw as { test?: unknown; session?: unknown } | null;
      if (!obj?.test || !obj?.session) return null;
      return {
        test: obj.test as ActiveExamTest,
        session: obj.session as ExamSessionMetadata
      };
    }
  });
}

/**
 * Submits official candidate answers to the server for authoritative transactional grading.
 * Returns official graded attempt + full post-submission reviewTest (with answer keys & explanations).
 */
export interface OfficialExamProfileSummary {
  totalTestsAttempted: number;
  totalQuestionsSolved: number;
  averageAccuracy: number;
  lifetimePoints: number;
  currentDailyPoints: number;
  currentWeeklyPoints: number;
  currentMonthlyPoints?: number;
}

export async function submitOfficialExamViaApi(
  testId: string,
  payload: {
    answers: Record<string, StudentResponseKey>;
    questionStates: Record<string, QuestionState>;
  },
  options?: { expectedUid?: string }
): Promise<{
  attempt: TestAttempt;
  reviewTest: Test;
  profileSummary?: OfficialExamProfileSummary;
}> {
  return executeAuthenticatedExamRequest({
    url: `/api/exams/${encodeURIComponent(testId)}/submit`,
    method: 'POST',
    body: payload,
    expectedUid: options?.expectedUid,
    getCurrentUser: () => auth.currentUser,
    operation: 'submit',
    fallbackMessage:
      'परीक्षा सबमिट करने में अस्थायी समस्या हुई। आपके उत्तर सुरक्षित सहेजे गए हैं, कृपया पुनः प्रयास करें। (Unable to submit official assessment right now. Your answers are preserved locally; please retry shortly.)',
    validatePayload: raw => {
      const obj = raw as {
        attempt?: unknown;
        reviewTest?: unknown;
        profileSummary?: unknown;
      } | null;
      if (!obj?.attempt || !obj?.reviewTest) return null;
      return {
        attempt: obj.attempt as TestAttempt,
        reviewTest: obj.reviewTest as Test,
        profileSummary: obj.profileSummary as OfficialExamProfileSummary | undefined
      };
    }
  });
}

/**
 * Retrieves full answer keys & explanations ONLY for an assessment already submitted by the caller.
 */
export async function fetchOfficialExamReviewViaApi(
  testId: string,
  options?: { expectedUid?: string }
): Promise<{
  attempt: TestAttempt;
  test: Test;
}> {
  return executeAuthenticatedExamRequest({
    url: `/api/exams/${encodeURIComponent(testId)}/review`,
    method: 'GET',
    expectedUid: options?.expectedUid,
    getCurrentUser: () => auth.currentUser,
    operation: 'review',
    fallbackMessage: 'Assessment review is temporarily unavailable. Please try again later.',
    validatePayload: raw => {
      const obj = raw as { attempt?: unknown; test?: unknown } | null;
      if (!obj?.attempt || !obj?.test) return null;
      return {
        attempt: obj.attempt as TestAttempt,
        test: obj.test as Test
      };
    }
  });
}

/**
 * Retrieves strictly score-only immutable scorecard for an assessment already submitted by the caller.
 */
export async function fetchOfficialAttemptScorecardViaApi(
  testId: string,
  options?: { expectedUid?: string }
): Promise<ImmutableAttemptScorecard> {
  return executeAuthenticatedExamRequest({
    url: `/api/exams/${encodeURIComponent(testId)}/scorecard`,
    method: 'GET',
    expectedUid: options?.expectedUid,
    getCurrentUser: () => auth.currentUser,
    operation: 'scorecard',
    fallbackMessage: 'Scorecard is temporarily unavailable. Please try again later.',
    validatePayload: raw => {
      const obj = raw as { scorecard?: unknown } | null;
      if (!obj?.scorecard) return null;
      return obj.scorecard as ImmutableAttemptScorecard;
    }
  });
}

/**
 * Retrieves live provisional per-test standing (rank, participant count, percentile)
 * strictly for an official assessment already submitted by the authenticated caller.
 * Never returns peer PII or substitutes global rank.
 */
export async function fetchOfficialTestStandingViaApi(
  testId: string,
  options?: { expectedUid?: string }
): Promise<OfficialTestStanding> {
  return executeAuthenticatedExamRequest({
    url: `/api/exams/${encodeURIComponent(testId)}/standing`,
    method: 'GET',
    expectedUid: options?.expectedUid,
    getCurrentUser: () => auth.currentUser,
    operation: 'standing',
    fallbackMessage: 'लाइव रैंक अभी लोड नहीं हो सकी। (Unable to load live standing right now.)',
    validatePayload: raw => {
      const obj = raw as { standing?: unknown } | null;
      const standing = obj?.standing as Partial<OfficialTestStanding> | undefined;
      if (
        !standing ||
        typeof standing.testId !== 'string' ||
        typeof standing.available !== 'boolean' ||
        standing.provisional !== true
      ) {
        return null;
      }
      return standing as OfficialTestStanding;
    }
  });
}

/**
 * Retrieves paginated, strictly anonymous same-test standings for all eligible
 * submitted candidates on a single official assessment already submitted by the caller.
 * Exposes only safe score/rank fields — no emails, IDs, answers, or private data.
 */
export async function fetchOfficialTestStandingsPageViaApi(
  testId: string,
  options?: { page?: number; pageSize?: number; expectedUid?: string }
): Promise<OfficialTestStandingsPage> {
  const params = new URLSearchParams();
  if (typeof options?.page === 'number' && Number.isFinite(options.page) && options.page > 0) {
    params.set('page', String(Math.floor(options.page)));
  }
  if (typeof options?.pageSize === 'number' && Number.isFinite(options.pageSize) && options.pageSize > 0) {
    params.set('pageSize', String(Math.floor(options.pageSize)));
  }
  const query = params.toString();
  const url = `/api/exams/${encodeURIComponent(testId)}/standings${query ? `?${query}` : ''}`;

  return executeAuthenticatedExamRequest({
    url,
    method: 'GET',
    expectedUid: options?.expectedUid,
    getCurrentUser: () => auth.currentUser,
    operation: 'standing',
    fallbackMessage: 'इस टेस्ट की रैंक सूची अभी लोड नहीं हो सकी। (Unable to load test standings right now.)',
    validatePayload: raw => {
      const obj = raw as { standings?: unknown } | null;
      const page = obj?.standings as Partial<OfficialTestStandingsPage> | undefined;
      if (
        !page ||
        typeof page.testId !== 'string' ||
        page.provisional !== true ||
        page.displayMode !== 'anonymous' ||
        !Array.isArray(page.entries)
      ) {
        return null;
      }
      return page as OfficialTestStandingsPage;
    }
  });
}

/**
 * Fail-closed guard: official client-side grading & Firestore score writes are disabled.
 */
export async function calculateAndPersistTestResult(
  test: Test,
  _studentProfile: StudentProfile,
  _answers: Record<string, StudentResponseKey>,
  _questionStates: Record<string, QuestionState>,
  _startedAt: string,
  _serverDeadlineMs: number,
  _platformSettings?: PlatformSettings
): Promise<TestAttempt> {
  if (isDemoTestRecord(test)) {
    throw new Error('DEMO — scores are not official and are not saved');
  }
  throw new Error(
    'Official test grading and persistence are enforced exclusively by the authenticated server endpoint (/api/exams/:testId/submit).'
  );
}
