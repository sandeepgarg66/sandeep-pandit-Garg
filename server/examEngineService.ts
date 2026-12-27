import type {
  ActiveExamTest,
  ExamSessionMetadata,
  ImmutableAttemptScorecard,
  LeaderboardEntryDoc,
  PlatformSettings,
  QuestionState,
  StudentResponseKey,
  Test,
  TestAnswerKeyDoc,
  TestAttempt,
  UserAccount
} from '../src/types/quiz.ts';
import {
  buildDeterministicAttemptIdPure,
  buildDeterministicExamSessionId,
  evaluateTestWithPrivateKeys,
  hydrateTestWithPrivateAnswerKeys,
  sanitizeTestForCandidatePure,
  validateCompletePrivateAnswerKeys
} from '../src/lib/testAnswerKeys.ts';
import { evaluateCandidateTestEligibility } from '../src/lib/testEligibility.ts';
import { buildImmutableAttemptScorecard } from '../src/lib/privatePracticeState.ts';
import { computeLeaderboardPeriodCutoffs } from '../src/lib/leaderboardFetch.ts';
import type { VerifiedCallerToken } from './firebaseAdmin.ts';
import { RoleServiceHttpError } from './roleService.ts';

const VALID_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const SUBMISSION_GRACE_MS = 120_000; // 2 minutes grace for end-of-timer auto-submit network latency
const MAX_SUBMISSION_PAYLOAD_KEYS = 1000;

const VALID_QUESTION_STATES = new Set<QuestionState>([
  'answered',
  'not_answered',
  'not_visited',
  'marked_for_review',
  'answered_and_marked'
]);

export interface ExamSessionDoc {
  id: string;
  testId: string;
  studentId: string;
  startedAt: string;
  serverDeadlineMs: number;
  isSubmitted: boolean;
  submittedAt?: string;
  attemptId?: string;
}

export interface ExamTransactionContext {
  getUser(uid: string): Promise<UserAccount | null>;
  getTest(testId: string): Promise<Test | null>;
  getTestAnswerKeys(testId: string): Promise<TestAnswerKeyDoc | null>;
  getAttemptById(attemptId: string): Promise<TestAttempt | null>;
  findExistingAttemptForStudent(testId: string, studentId: string): Promise<TestAttempt | null>;
  getExamSession(sessionId: string): Promise<ExamSessionDoc | null>;
  getPlatformSettings(): Promise<PlatformSettings | null>;
  getStudentProfileRaw(uid: string): Promise<Record<string, unknown> | null>;
  getLeaderboardEntryRaw(uid: string): Promise<LeaderboardEntryDoc | null>;
  setExamSession(sessionId: string, data: ExamSessionDoc, merge?: boolean): void;
  createAttempt(attemptId: string, data: TestAttempt): void;
  setStudentProfile(uid: string, data: Record<string, unknown>, merge?: boolean): void;
  setLeaderboardEntry(uid: string, data: LeaderboardEntryDoc, merge?: boolean): void;
}

export interface AttemptStandingQueryRow {
  docId?: string;
  studentId: string;
  obtainedMarks: number;
  isDemo?: boolean;
  standingKey?: string;
}

export interface AttemptStandingPageResult {
  rows: AttemptStandingQueryRow[];
  nextCursor: unknown | null;
  hasMore: boolean;
}

export interface ExamStoreAdapter {
  readonly mode: 'admin_sdk';
  /** Optional project/database scope identifier for process-local admission smoothing. */
  readonly scopeKey?: string;
  runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T>;
  countAttemptsForTest?(testId: string): Promise<{
    testTotal: number;
    keyedTotal: number;
  }>;
  countAttemptsStrictlyHigherByStandingKey?(
    testId: string,
    callerMarks: number
  ): Promise<number>;
  listAttemptStandingProjectionPage?(params: {
    testId: string;
    pageSize: number;
    cursor?: unknown;
  }): Promise<AttemptStandingPageResult>;
  listAttemptScoresForTest?(
    testId: string,
    maxDocs: number
  ): Promise<Array<{ studentId: string; obtainedMarks: number; isDemo?: boolean }>>;
}

function assertValidTestId(testId: unknown): string {
  if (typeof testId !== 'string' || !VALID_DOC_ID_REGEX.test(testId)) {
    throw new RoleServiceHttpError(400, 'Invalid assessment identifier.');
  }
  return testId;
}

function requireAdminExamStore(examStore: ExamStoreAdapter | null | undefined): ExamStoreAdapter {
  if (!examStore) {
    console.warn('[examEngine] Official exam request rejected: server Admin SDK exam store is not ready.');
    throw new RoleServiceHttpError(
      503,
      'Official examination service is temporarily unavailable. Please try again later or contact the site owner.'
    );
  }
  return examStore;
}

function assertCompleteAssembledTestAndKeys(
  testDoc: Test,
  answerKeyDoc: TestAnswerKeyDoc | null | undefined,
  options?: { nowMs?: number; enforceScheduleWindow?: boolean }
): TestAnswerKeyDoc {
  const assembledQuestions = Array.isArray(testDoc.questions) ? testDoc.questions : [];
  if (
    testDoc.questionStorage === 'chunks' &&
    assembledQuestions.length !== Number(testDoc.totalQuestions)
  ) {
    throw new RoleServiceHttpError(
      422,
      'Assessment question chunks are missing or incomplete. Official delivery is blocked.'
    );
  }

  const eligibility = evaluateCandidateTestEligibility(testDoc, {
    allowDemo: false,
    nowMs: options?.nowMs ?? Date.now()
  });
  const blockingReasons = options?.enforceScheduleWindow === false
    ? eligibility.reasons.filter(r => r !== 'outside_schedule_window')
    : eligibility.reasons;

  if (blockingReasons.length > 0) {
    if (blockingReasons.includes('unmigrated_legacy_keys')) {
      throw new RoleServiceHttpError(
        422,
        'Assessment answer keys have not been migrated to server storage. Official delivery is blocked.'
      );
    }
    if (blockingReasons.includes('empty_questions')) {
      throw new RoleServiceHttpError(
        422,
        'Assessment contains zero valid questions. Official delivery is blocked.'
      );
    }
    if (blockingReasons.includes('outside_schedule_window')) {
      throw new RoleServiceHttpError(
        403,
        'This assessment is currently outside its scheduled availability window.'
      );
    }
    if (blockingReasons.includes('demo_record')) {
      throw new RoleServiceHttpError(
        403,
        'Demo assessments cannot be started or submitted as official exams.'
      );
    }
    throw new RoleServiceHttpError(
      422,
      'Assessment configuration, question count, or marks are inconsistent. Official delivery is blocked.'
    );
  }

  const keyCheck = validateCompletePrivateAnswerKeys(testDoc, answerKeyDoc);
  if (!keyCheck.valid || !answerKeyDoc) {
    throw new RoleServiceHttpError(
      422,
      'Assessment private answer keys are missing or incomplete. Official delivery is blocked.'
    );
  }
  if (
    typeof answerKeyDoc.questionCount === 'number' &&
    answerKeyDoc.questionCount !== assembledQuestions.length
  ) {
    throw new RoleServiceHttpError(
      422,
      'Assessment private answer key count does not match assessment questions. Official delivery is blocked.'
    );
  }
  return answerKeyDoc;
}

function normalizeAnswersPayload(raw: unknown): Record<string, StudentResponseKey> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RoleServiceHttpError(400, 'Invalid answers payload: expected an object mapping question IDs to choices.');
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_SUBMISSION_PAYLOAD_KEYS) {
    throw new RoleServiceHttpError(400, 'Answers payload exceeds maximum allowed question entry count.');
  }
  const clean: Record<string, StudentResponseKey> = {};
  for (const [qId, val] of entries) {
    if (!VALID_DOC_ID_REGEX.test(qId)) continue;
    if (val === 'A' || val === 'B' || val === 'C' || val === 'D' || val === 'E') {
      clean[qId] = val;
    }
  }
  return clean;
}

function normalizeQuestionStatesPayload(raw: unknown): Record<string, QuestionState> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RoleServiceHttpError(400, 'Invalid questionStates payload.');
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_SUBMISSION_PAYLOAD_KEYS) {
    throw new RoleServiceHttpError(400, 'Question states payload exceeds maximum allowed question entry count.');
  }
  const clean: Record<string, QuestionState> = {};
  for (const [qId, val] of entries) {
    if (!VALID_DOC_ID_REGEX.test(qId)) continue;
    if (typeof val === 'string' && VALID_QUESTION_STATES.has(val as QuestionState)) {
      clean[qId] = val as QuestionState;
    }
  }
  return clean;
}

function isFirestoreAlreadyExistsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const message = err instanceof Error ? err.message : '';
  return code === 6 || code === 'already-exists' || /ALREADY_EXISTS/i.test(message);
}

const TX_ABORT_RETRY_MAX_RETRIES = 1;
const TX_ABORT_RETRY_BUDGET_MS = 3_000;
const TX_ABORT_RETRY_MIN_JITTER_MS = 40;
const TX_ABORT_RETRY_MAX_JITTER_MS = 180;
const TX_ABORT_BUSY_MESSAGE =
  'The examination service is temporarily busy. Your answers are preserved locally; please retry shortly.';

const PAPER_GATE_MAX_WAIT_MS = 2_000;
const PAPER_GATE_MAX_WAITERS_PER_KEY = 32;
const PAPER_GATE_MAX_TRACKED_KEYS = 256;

interface PaperGateWaiter {
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (acquired: boolean) => void;
}

interface PaperGateBucket {
  active: boolean;
  waiters: PaperGateWaiter[];
}

export interface PaperAdmissionGateOptions {
  maxWaitMs?: number;
  maxWaitersPerKey?: number;
  maxTrackedKeys?: number;
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface PaperAdmissionGate {
  run<T>(key: string, fn: () => Promise<T>): Promise<T>;
  getStats(): {
    activeKeys: number;
    totalWaiters: number;
    pendingTimers: number;
  };
}

/**
 * Process-local FIFO admission smoother for same-paper exam mutations.
 * This is strictly a contention smoother — NEVER a correctness lock.
 * Overflow (per-key waiter cap or global key cap) and wait timeouts (>= 2s)
 * bypass immediately to the real atomic Firestore transaction.
 */
export function createPaperAdmissionGate(options?: PaperAdmissionGateOptions): PaperAdmissionGate {
  const maxWaitMs = options?.maxWaitMs ?? PAPER_GATE_MAX_WAIT_MS;
  const maxWaitersPerKey = options?.maxWaitersPerKey ?? PAPER_GATE_MAX_WAITERS_PER_KEY;
  const maxTrackedKeys = options?.maxTrackedKeys ?? PAPER_GATE_MAX_TRACKED_KEYS;
  const setTimeoutFn = options?.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimeoutFn = options?.clearTimeoutFn ?? (timer => clearTimeout(timer));

  const buckets = new Map<string, PaperGateBucket>();
  let pendingTimers = 0;

  const clearWaiterTimer = (waiter: PaperGateWaiter): void => {
    if (waiter.timer !== null) {
      const timer = waiter.timer;
      waiter.timer = null;
      pendingTimers = Math.max(0, pendingTimers - 1);
      clearTimeoutFn(timer);
    }
  };

  const releaseBucket = (key: string, bucket: PaperGateBucket): void => {
    while (bucket.waiters.length > 0) {
      const next = bucket.waiters.shift()!;
      if (next.settled) {
        continue;
      }
      next.settled = true;
      clearWaiterTimer(next);
      // Direct handoff: bucket.active stays true for the next FIFO waiter.
      next.resolve(true);
      return;
    }
    bucket.active = false;
    if (buckets.get(key) === bucket) {
      buckets.delete(key);
    }
  };

  return {
    async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      let bucket = buckets.get(key);
      if (!bucket) {
        if (buckets.size >= maxTrackedKeys) {
          // Global key cap reached: fall through immediately without tracking.
          return fn();
        }
        bucket = { active: true, waiters: [] };
        buckets.set(key, bucket);
        try {
          return await fn();
        } finally {
          releaseBucket(key, bucket);
        }
      }

      if (!bucket.active) {
        bucket.active = true;
        try {
          return await fn();
        } finally {
          releaseBucket(key, bucket);
        }
      }

      if (bucket.waiters.length >= maxWaitersPerKey) {
        // Per-key waiter cap reached: overflow falls through immediately.
        return fn();
      }

      const activeBucket = bucket;
      const acquired = await new Promise<boolean>(resolve => {
        const waiter: PaperGateWaiter = {
          settled: false,
          timer: null,
          resolve
        };
        pendingTimers += 1;
        waiter.timer = setTimeoutFn(() => {
          if (waiter.settled) return;
          waiter.settled = true;
          waiter.timer = null;
          pendingTimers = Math.max(0, pendingTimers - 1);
          const idx = activeBucket.waiters.indexOf(waiter);
          if (idx !== -1) {
            activeBucket.waiters.splice(idx, 1);
          }
          resolve(false);
        }, maxWaitMs);
        activeBucket.waiters.push(waiter);
      });

      if (!acquired) {
        // Timed out before entering Firestore: fall through without holding slot.
        return fn();
      }

      try {
        return await fn();
      } finally {
        releaseBucket(key, activeBucket);
      }
    },
    getStats() {
      let totalWaiters = 0;
      for (const bucket of buckets.values()) {
        totalWaiters += bucket.waiters.length;
      }
      return {
        activeKeys: buckets.size,
        totalWaiters,
        pendingTimers
      };
    }
  };
}

const defaultPaperAdmissionGate = createPaperAdmissionGate();

export function resolvePaperAdmissionScopeKey(store: ExamStoreAdapter, testId: string): string {
  if (typeof store.scopeKey === 'string' && store.scopeKey.trim()) {
    return `${store.scopeKey.trim().slice(0, 200)}|${testId}`;
  }
  const record = store as unknown as {
    projectId?: unknown;
    databaseId?: unknown;
    db?: { projectId?: unknown; databaseId?: unknown } | null;
  };
  const projectRaw =
    typeof record.projectId === 'string' && record.projectId.trim()
      ? record.projectId.trim()
      : typeof record.db?.projectId === 'string' && record.db.projectId.trim()
      ? record.db.projectId.trim()
      : typeof process.env.GOOGLE_CLOUD_PROJECT === 'string' && process.env.GOOGLE_CLOUD_PROJECT.trim()
      ? process.env.GOOGLE_CLOUD_PROJECT.trim()
      : typeof process.env.GCLOUD_PROJECT === 'string' && process.env.GCLOUD_PROJECT.trim()
      ? process.env.GCLOUD_PROJECT.trim()
      : 'default';
  const dbRaw =
    typeof record.databaseId === 'string' && record.databaseId.trim()
      ? record.databaseId.trim()
      : typeof record.db?.databaseId === 'string' && record.db.databaseId.trim()
      ? record.db.databaseId.trim()
      : '(default)';
  return `${projectRaw.slice(0, 128)}|${dbRaw.slice(0, 128)}|${testId}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isDefinitiveFirestoreAbortedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === 10) return true;
  if (typeof code === 'string') {
    return code.trim().toLowerCase() === 'aborted';
  }
  return false;
}

export interface ExamTransactionRetryOptions {
  /** Enable only for pure transaction callbacks with zero external side effects. */
  safeToRetry?: boolean;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
}

export async function runExamTransactionWithConflictMapping<T>(
  store: ExamStoreAdapter,
  fn: (tx: ExamTransactionContext) => Promise<T>,
  options?: ExamTransactionRetryOptions
): Promise<T> {
  const safeToRetry = options?.safeToRetry === true;
  const nowFn = options?.nowFn ?? Date.now;
  const sleepFn = options?.sleepFn ?? defaultSleep;
  const randomFn = options?.randomFn ?? Math.random;
  const startedAtMs = nowFn();

  for (let attempt = 0; attempt <= TX_ABORT_RETRY_MAX_RETRIES; attempt += 1) {
    try {
      return await store.runTransaction(fn);
    } catch (err) {
      if (err instanceof RoleServiceHttpError) {
        throw err;
      }
      if (isFirestoreAlreadyExistsError(err)) {
        throw new RoleServiceHttpError(
          409,
          'One Student = One Attempt Policy: This assessment attempt has already been recorded.'
        );
      }
      if (!isDefinitiveFirestoreAbortedError(err)) {
        throw err;
      }

      const elapsedMs = nowFn() - startedAtMs;
      if (
        !safeToRetry ||
        attempt >= TX_ABORT_RETRY_MAX_RETRIES ||
        elapsedMs >= TX_ABORT_RETRY_BUDGET_MS
      ) {
        throw new RoleServiceHttpError(503, TX_ABORT_BUSY_MESSAGE);
      }

      const jitterRange = TX_ABORT_RETRY_MAX_JITTER_MS - TX_ABORT_RETRY_MIN_JITTER_MS;
      const rand = Math.max(0, Math.min(1, randomFn()));
      const delayMs = Math.min(
        TX_ABORT_RETRY_MAX_JITTER_MS,
        TX_ABORT_RETRY_MIN_JITTER_MS + Math.floor(rand * (jitterRange + 1))
      );
      if (elapsedMs + delayMs >= TX_ABORT_RETRY_BUDGET_MS) {
        throw new RoleServiceHttpError(503, TX_ABORT_BUSY_MESSAGE);
      }

      await sleepFn(delayMs);
      if (nowFn() - startedAtMs >= TX_ABORT_RETRY_BUDGET_MS) {
        throw new RoleServiceHttpError(503, TX_ABORT_BUSY_MESSAGE);
      }
    }
  }

  throw new RoleServiceHttpError(503, TX_ABORT_BUSY_MESSAGE);
}

function resolveCandidateName(userDoc: UserAccount | null, callerToken: VerifiedCallerToken): string {
  const candidate =
    userDoc?.displayName?.trim() ||
    userDoc?.name?.trim() ||
    callerToken.name?.trim() ||
    'Candidate Aspirant';
  return candidate.slice(0, 120);
}

export async function executeStartOfficialExam(params: {
  callerToken: VerifiedCallerToken;
  examStore: ExamStoreAdapter | null | undefined;
  testId: string;
  nowMs?: number;
}): Promise<{
  success: true;
  test: ActiveExamTest;
  session: ExamSessionMetadata;
}> {
  const store = requireAdminExamStore(params.examStore);
  const testId = assertValidTestId(params.testId);
  const nowMs = params.nowMs ?? Date.now();
  const uid = params.callerToken.uid;
  const attemptId = buildDeterministicAttemptIdPure(testId, uid);
  const sessionId = buildDeterministicExamSessionId(testId, uid);

  const paperGateKey = resolvePaperAdmissionScopeKey(store, testId);

  return defaultPaperAdmissionGate.run(paperGateKey, () =>
    runExamTransactionWithConflictMapping(store, async tx => {
    const [userDoc, testDoc, answerKeyDoc, existingAttemptById, existingAttemptQuery, existingSession] =
      await Promise.all([
        tx.getUser(uid),
        tx.getTest(testId),
        tx.getTestAnswerKeys(testId),
        tx.getAttemptById(attemptId),
        tx.findExistingAttemptForStudent(testId, uid),
        tx.getExamSession(sessionId)
      ]);

    if (userDoc?.accountStatus === 'Suspended') {
      throw new RoleServiceHttpError(403, 'Your account is suspended and cannot enter an official examination.');
    }
    if (!testDoc) {
      throw new RoleServiceHttpError(404, 'Assessment not found.');
    }
    if (testDoc.status !== 'Published') {
      throw new RoleServiceHttpError(403, 'This assessment is not currently published for candidates.');
    }

    assertCompleteAssembledTestAndKeys(testDoc, answerKeyDoc, {
      nowMs,
      enforceScheduleWindow: true
    });

    if (existingAttemptById || existingAttemptQuery || existingSession?.isSubmitted) {
      throw new RoleServiceHttpError(
        409,
        `One Student = One Attempt Policy: You have already submitted '${testDoc.title}'.`
      );
    }

    let sessionToReturn: ExamSessionDoc;
    if (existingSession && !existingSession.isSubmitted) {
      if (nowMs > existingSession.serverDeadlineMs + SUBMISSION_GRACE_MS) {
        throw new RoleServiceHttpError(
          409,
          'Your previous examination session timer has expired and can no longer be resumed.'
        );
      }
      sessionToReturn = existingSession;
    } else {
      const durationMs = Math.max(1, Number(testDoc.durationMinutes) || 1) * 60 * 1000;
      sessionToReturn = {
        id: sessionId,
        testId,
        studentId: uid,
        startedAt: new Date(nowMs).toISOString(),
        serverDeadlineMs: nowMs + durationMs,
        isSubmitted: false
      };
      tx.setExamSession(sessionId, sessionToReturn, false);
    }

    const sanitizedTest = sanitizeTestForCandidatePure(testDoc);

    return {
      success: true,
      test: sanitizedTest,
      session: {
        sessionId: sessionToReturn.id,
        testId,
        studentId: uid,
        startedAt: sessionToReturn.startedAt,
        serverDeadlineMs: sessionToReturn.serverDeadlineMs
      }
    };
  }, { safeToRetry: true })
  );
}

export interface ExamProfileSummary {
  totalTestsAttempted: number;
  totalQuestionsSolved: number;
  averageAccuracy: number;
  lifetimePoints: number;
  currentDailyPoints: number;
  currentWeeklyPoints: number;
  currentMonthlyPoints?: number;
}

export async function executeSubmitOfficialExam(params: {
  callerToken: VerifiedCallerToken;
  examStore: ExamStoreAdapter | null | undefined;
  testId: string;
  body: {
    answers?: unknown;
    questionStates?: unknown;
  };
  nowMs?: number;
}): Promise<{
  success: true;
  attempt: TestAttempt;
  reviewTest: Test;
  profileSummary: ExamProfileSummary;
}> {
  const store = requireAdminExamStore(params.examStore);
  const testId = assertValidTestId(params.testId);
  const nowMs = params.nowMs ?? Date.now();
  const uid = params.callerToken.uid;

  if (!params.body || typeof params.body !== 'object' || Array.isArray(params.body)) {
    throw new RoleServiceHttpError(400, 'Submission body must be a JSON object.');
  }

  const cleanAnswers = normalizeAnswersPayload(params.body.answers);
  const cleanStates = normalizeQuestionStatesPayload(params.body.questionStates);
  const attemptId = buildDeterministicAttemptIdPure(testId, uid);
  const sessionId = buildDeterministicExamSessionId(testId, uid);

  const paperGateKey = resolvePaperAdmissionScopeKey(store, testId);

  return defaultPaperAdmissionGate.run(paperGateKey, () =>
    runExamTransactionWithConflictMapping(store, async tx => {
    const [
      userDoc,
      testDoc,
      answerKeyDoc,
      existingAttemptById,
      existingAttemptQuery,
      existingSession,
      platformSettings,
      existingProfile,
      existingLb
    ] = await Promise.all([
      tx.getUser(uid),
      tx.getTest(testId),
      tx.getTestAnswerKeys(testId),
      tx.getAttemptById(attemptId),
      tx.findExistingAttemptForStudent(testId, uid),
      tx.getExamSession(sessionId),
      tx.getPlatformSettings(),
      tx.getStudentProfileRaw(uid),
      tx.getLeaderboardEntryRaw(uid)
    ]);

    if (userDoc?.accountStatus === 'Suspended') {
      throw new RoleServiceHttpError(403, 'Your account is suspended and cannot submit official tests.');
    }
    if (!testDoc) {
      throw new RoleServiceHttpError(404, 'Assessment not found.');
    }
    if (testDoc.status !== 'Published') {
      throw new RoleServiceHttpError(403, 'This assessment is no longer open for submission.');
    }

    const verifiedKeyDoc = assertCompleteAssembledTestAndKeys(testDoc, answerKeyDoc, {
      nowMs,
      enforceScheduleWindow: false
    });

    if (existingAttemptById || existingAttemptQuery || existingSession?.isSubmitted) {
      throw new RoleServiceHttpError(
        409,
        `One Student = One Attempt Policy: '${testDoc.title}' has already been submitted.`
      );
    }

    if (!existingSession) {
      throw new RoleServiceHttpError(
        403,
        'No active server examination session found. Please start the assessment before submitting.'
      );
    }

    if (nowMs > existingSession.serverDeadlineMs + SUBMISSION_GRACE_MS) {
      throw new RoleServiceHttpError(
        409,
        'Examination deadline has expired. Late submissions cannot be recorded.'
      );
    }

    const candidateName = resolveCandidateName(userDoc, params.callerToken);
    const attemptResult = evaluateTestWithPrivateKeys({
      test: testDoc,
      answerKeyDoc: verifiedKeyDoc,
      studentId: uid,
      studentName: candidateName,
      answers: cleanAnswers,
      questionStates: cleanStates,
      startedAt: existingSession.startedAt,
      nowMs
    });

    const pointsEarned = Math.round(attemptResult.obtainedMarks * 10);
    const solvedCount = attemptResult.correctCount + attemptResult.wrongCount;

    const periodCutoffs = computeLeaderboardPeriodCutoffs(platformSettings ?? undefined, nowMs);
    const dailyAnchorMs = periodCutoffs.dailyCutoff;
    const weeklyAnchorMs = periodCutoffs.weeklyCutoff;
    const monthlyAnchorMs = periodCutoffs.monthlyCutoff;

    const baseLifetimePoints = Math.max(Number(existingProfile?.lifetimePoints) || 0, 0);
    const baseTotalTests = Math.max(Number(existingProfile?.totalTestsAttempted) || 0, 0);
    const baseTotalSolved = Math.max(Number(existingProfile?.totalQuestionsSolved) || 0, 0);

    const prevDailyMs =
      typeof existingLb?.lastDailyUpdatedAt === 'string' ? Date.parse(existingLb.lastDailyUpdatedAt) : NaN;
    const prevWeeklyMs =
      typeof existingLb?.lastWeeklyUpdatedAt === 'string' ? Date.parse(existingLb.lastWeeklyUpdatedAt) : NaN;
    const prevMonthlyMs =
      typeof existingLb?.lastMonthlyUpdatedAt === 'string' ? Date.parse(existingLb.lastMonthlyUpdatedAt) : NaN;
    const prevDailyValid = Number.isFinite(prevDailyMs) && prevDailyMs >= dailyAnchorMs;
    const prevWeeklyValid = Number.isFinite(prevWeeklyMs) && prevWeeklyMs >= weeklyAnchorMs;
    const prevMonthlyValid = Number.isFinite(prevMonthlyMs) && prevMonthlyMs >= monthlyAnchorMs;

    const prevLbLifetime = Number(existingLb?.lifetimePoints) || 0;
    const prevLbTests = Number(existingLb?.testsAttempted) || 0;
    const prevLbCorrect = Number(existingLb?.totalCorrect) || 0;
    const prevLbAttempted = Number(existingLb?.totalAttemptedQuestions) || 0;

    const newLifetimePoints = Math.max(baseLifetimePoints, prevLbLifetime) + pointsEarned;
    const newTotalTests = Math.max(baseTotalTests, prevLbTests) + 1;
    const newTotalSolved = Math.max(baseTotalSolved, prevLbAttempted) + solvedCount;
    const newTotalCorrect = prevLbCorrect + attemptResult.correctCount;
    const updatedDailyPoints = (prevDailyValid ? Number(existingLb?.dailyPoints) || 0 : 0) + pointsEarned;
    const updatedWeeklyPoints = (prevWeeklyValid ? Number(existingLb?.weeklyPoints) || 0 : 0) + pointsEarned;
    const updatedMonthlyPoints = (prevMonthlyValid ? Number(existingLb?.monthlyPoints) || 0 : 0) + pointsEarned;
    const updatedAverageAccuracy =
      newTotalSolved > 0 ? Math.round((newTotalCorrect / newTotalSolved) * 1000) / 10 : 0;

    const nowIso = new Date(nowMs).toISOString();

    tx.createAttempt(attemptResult.id, attemptResult);
    tx.setExamSession(
      sessionId,
      {
        ...existingSession,
        isSubmitted: true,
        submittedAt: attemptResult.submittedAt,
        attemptId: attemptResult.id
      },
      true
    );
    tx.setStudentProfile(
      uid,
      {
        uid,
        ...(existingProfile ? {} : { rankTitle: 'Academy Aspirant', streakDays: 1 }),
        totalTestsAttempted: newTotalTests,
        totalQuestionsSolved: newTotalSolved,
        averageAccuracy: updatedAverageAccuracy,
        lifetimePoints: newLifetimePoints,
        currentDailyPoints: updatedDailyPoints,
        currentWeeklyPoints: updatedWeeklyPoints,
        currentMonthlyPoints: updatedMonthlyPoints
      },
      true
    );

    const avatar =
      userDoc?.photoURL ||
      `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(uid)}`;
    const lbPayload: LeaderboardEntryDoc = {
      id: uid,
      studentId: uid,
      name: candidateName,
      avatar,
      lifetimePoints: newLifetimePoints,
      dailyPoints: updatedDailyPoints,
      weeklyPoints: updatedWeeklyPoints,
      monthlyPoints: updatedMonthlyPoints,
      lastDailyUpdatedAt: nowIso,
      lastWeeklyUpdatedAt: nowIso,
      lastMonthlyUpdatedAt: nowIso,
      testsAttempted: newTotalTests,
      totalCorrect: newTotalCorrect,
      totalAttemptedQuestions: newTotalSolved,
      updatedAt: nowIso
    };
    tx.setLeaderboardEntry(uid, lbPayload, true);

    const reviewTest = hydrateTestWithPrivateAnswerKeys(testDoc, answerKeyDoc);
    if (!reviewTest) {
      throw new RoleServiceHttpError(500, 'Failed to construct post-submission review.');
    }

    return {
      success: true,
      attempt: attemptResult,
      reviewTest,
      profileSummary: {
        totalTestsAttempted: newTotalTests,
        totalQuestionsSolved: newTotalSolved,
        averageAccuracy: updatedAverageAccuracy,
        lifetimePoints: newLifetimePoints,
        currentDailyPoints: updatedDailyPoints,
        currentWeeklyPoints: updatedWeeklyPoints,
        currentMonthlyPoints: updatedMonthlyPoints
      }
    };
  }, { safeToRetry: true })
  );
}

export async function executeGetSubmittedExamReview(params: {
  callerToken: VerifiedCallerToken;
  examStore: ExamStoreAdapter | null | undefined;
  testId: string;
}): Promise<{
  success: true;
  attempt: TestAttempt;
  test: Test;
}> {
  const store = requireAdminExamStore(params.examStore);
  const testId = assertValidTestId(params.testId);
  const uid = params.callerToken.uid;
  const attemptId = buildDeterministicAttemptIdPure(testId, uid);

  return store.runTransaction(async tx => {
    const [userDoc, existingAttemptById, existingAttemptQuery, testDoc, answerKeyDoc] = await Promise.all([
      tx.getUser(uid),
      tx.getAttemptById(attemptId),
      tx.findExistingAttemptForStudent(testId, uid),
      tx.getTest(testId),
      tx.getTestAnswerKeys(testId)
    ]);

    if (userDoc?.accountStatus === 'Suspended') {
      throw new RoleServiceHttpError(403, 'Account is suspended.');
    }

    const attempt = existingAttemptById || existingAttemptQuery;
    if (!attempt || attempt.studentId !== uid) {
      throw new RoleServiceHttpError(
        403,
        'Answer keys and explanations remain locked until you submit this examination.'
      );
    }

    if (!testDoc) {
      throw new RoleServiceHttpError(404, 'Assessment not found.');
    }

    const verifiedKeyDoc = assertCompleteAssembledTestAndKeys(testDoc, answerKeyDoc);
    const hydrated = hydrateTestWithPrivateAnswerKeys(testDoc, verifiedKeyDoc);
    if (!hydrated) {
      throw new RoleServiceHttpError(
        422,
        'Assessment private answer keys are unavailable for review.'
      );
    }

    return {
      success: true,
      attempt,
      test: hydrated
    };
  });
}

/**
 * Returns ONLY the attempt owner's immutable score-only scorecard from saved `testAttempts` fields.
 * Never loosens review release rules, exposes answer keys/questions, allows new attempts,
 * or reopens access to ended, unpublished, or archived test content.
 */
export async function executeGetSubmittedScorecard(params: {
  callerToken: VerifiedCallerToken;
  examStore: ExamStoreAdapter | null | undefined;
  testId: string;
}): Promise<{
  success: true;
  scorecard: ImmutableAttemptScorecard;
}> {
  const store = requireAdminExamStore(params.examStore);
  const testId = assertValidTestId(params.testId);
  const uid = params.callerToken.uid;
  const attemptId = buildDeterministicAttemptIdPure(testId, uid);

  return store.runTransaction(async tx => {
    const [userDoc, existingAttemptById, existingAttemptQuery] = await Promise.all([
      tx.getUser(uid),
      tx.getAttemptById(attemptId),
      tx.findExistingAttemptForStudent(testId, uid)
    ]);

    if (userDoc?.accountStatus === 'Suspended') {
      throw new RoleServiceHttpError(403, 'Account is suspended.');
    }

    const attempt = existingAttemptById || existingAttemptQuery;
    const scorecard = buildImmutableAttemptScorecard(attempt, uid, false);
    if (!scorecard) {
      throw new RoleServiceHttpError(
        403,
        'No submitted scorecard was found for your account or access is denied.'
      );
    }

    return {
      success: true,
      scorecard
    };
  });
}
