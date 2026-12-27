export type ExamServerStatus = 'checking' | 'ready' | 'unavailable';

export interface StoredSessionLike {
  testId: string;
  studentId: string;
  startedAt: string;
  serverDeadlineMs: number;
  isSubmitted?: boolean;
}

export interface ResumableActiveExamSnapshot {
  testId: string | null;
  status: string;
  startedAt: string;
  serverDeadlineMs: number;
}

export function isStoredSessionResumable(
  session: StoredSessionLike | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!session || session.isSubmitted) return false;
  if (typeof session.startedAt !== 'string' || !session.startedAt.trim()) return false;
  const deadline = Number(session.serverDeadlineMs);
  return Number.isFinite(deadline) && deadline > nowMs;
}

export function hasAcknowledgedServerSession(params: {
  startedAt?: string | null;
  serverDeadlineMs?: number | null;
}): boolean {
  const started = typeof params.startedAt === 'string' && params.startedAt.trim().length > 0;
  const deadline = Number(params.serverDeadlineMs);
  return started && Number.isFinite(deadline) && deadline > 0;
}

export function shouldCreateServerSessionInInstructions(params: {
  isDemo: boolean;
  hasStoredResumableSession: boolean;
}): boolean {
  if (params.isDemo) return false;
  return params.hasStoredResumableSession;
}

export function shouldCallStartApiOnBeginExam(params: {
  isDemo: boolean;
  startedAt?: string | null;
  serverDeadlineMs?: number | null;
}): boolean {
  if (params.isDemo) return false;
  return !hasAcknowledgedServerSession({
    startedAt: params.startedAt,
    serverDeadlineMs: params.serverDeadlineMs
  });
}

export function canBeginExamClick(params: {
  agreed: boolean;
  isDemo: boolean;
  officialExamServerStatus: ExamServerStatus;
  isStartingExam: boolean;
}): boolean {
  if (!params.agreed || params.isStartingExam) return false;
  if (!params.isDemo && params.officialExamServerStatus !== 'ready') return false;
  return true;
}

export function resolveBriefingQuestionCount(test: {
  questions?: ReadonlyArray<unknown> | null;
  totalQuestions?: number | null;
}): number {
  if (Array.isArray(test.questions) && test.questions.length > 0) {
    return test.questions.length;
  }
  const declared = Number(test.totalQuestions);
  return Number.isFinite(declared) && declared > 0 ? Math.floor(declared) : 0;
}

export type LastQuestionPrimaryAction = 'save_and_next' | 'open_review_modal' | 'disabled';

export function resolveLastQuestionPrimaryAction(params: {
  isLastQuestion: boolean;
  isSubmitting: boolean;
}): LastQuestionPrimaryAction {
  if (!params.isLastQuestion) return 'save_and_next';
  if (params.isSubmitting) return 'disabled';
  return 'open_review_modal';
}

export function findResumableOfficialTest<T extends { id: string }>(params: {
  tests: ReadonlyArray<T>;
  isEligible: (test: T) => boolean;
  hasAttempted: (testId: string) => boolean;
  getStoredSession: (testId: string) => StoredSessionLike | null;
  activeExam?: ResumableActiveExamSnapshot | null;
  nowMs?: number;
}): T | null {
  const { tests, isEligible, hasAttempted, getStoredSession, activeExam, nowMs = Date.now() } = params;

  if (
    activeExam?.testId &&
    (activeExam.status === 'in_progress' || activeExam.status === 'instructions') &&
    hasAcknowledgedServerSession({
      startedAt: activeExam.startedAt,
      serverDeadlineMs: activeExam.serverDeadlineMs
    }) &&
    activeExam.serverDeadlineMs > nowMs
  ) {
    const activeMatch = tests.find(
      t => t.id === activeExam.testId && isEligible(t) && !hasAttempted(t.id)
    );
    if (activeMatch) return activeMatch;
  }

  for (const test of tests) {
    if (!isEligible(test) || hasAttempted(test.id)) continue;
    const stored = getStoredSession(test.id);
    if (isStoredSessionResumable(stored, nowMs)) {
      return test;
    }
  }

  return null;
}

export interface DashboardPrimaryCta {
  kind: 'resume' | 'browse';
  label: string;
  disabled: boolean;
}

export function resolveDashboardPrimaryCta(params: {
  hasResumableTest: boolean;
  officialExamServerStatus: ExamServerStatus;
}): DashboardPrimaryCta {
  if (!params.hasResumableTest) {
    return {
      kind: 'browse',
      label: 'Browse Tests',
      disabled: false
    };
  }

  if (params.officialExamServerStatus === 'ready') {
    return {
      kind: 'resume',
      label: 'Resume Assessment',
      disabled: false
    };
  }

  if (params.officialExamServerStatus === 'checking') {
    return {
      kind: 'resume',
      label: 'Checking Exam Service…',
      disabled: true
    };
  }

  return {
    kind: 'resume',
    label: 'Exam Service Offline',
    disabled: true
  };
}

export interface PostSubmissionRankNavigation {
  section: 'student-previous-rank';
  path: string;
  target: {
    testId: string;
    attemptId?: string;
  };
}

/**
 * Determines whether to auto-navigate to a submitted test's rank view.
 * - Navigates ONLY after a successful official (non-demo) submission with a valid testId.
 * - Never navigates on failed submissions or demo tests.
 */
export function resolvePostSubmissionNavigation(params: {
  isDemo: boolean;
  submitted: boolean;
  testId?: string | null;
  attemptId?: string | null;
}): PostSubmissionRankNavigation | null {
  if (params.isDemo || !params.submitted) return null;
  const safeId = /^[a-zA-Z0-9_-]{1,128}$/;
  const testId = typeof params.testId === 'string' ? params.testId.trim() : '';
  if (!safeId.test(testId)) return null;
  const rawAttemptId = typeof params.attemptId === 'string' ? params.attemptId.trim() : '';
  const attemptId = safeId.test(rawAttemptId) ? rawAttemptId : undefined;
  const query = new URLSearchParams({ testId });
  if (attemptId) {
    query.set('attemptId', attemptId);
  }
  return {
    section: 'student-previous-rank',
    path: `/student/rank?${query.toString()}`,
    target: attemptId ? { testId, attemptId } : { testId }
  };
}
