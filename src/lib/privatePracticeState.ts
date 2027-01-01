import type {
  BookmarkedQuestion,
  ImmutableAttemptScorecard,
  Question,
  Test,
  TestAttempt
} from '../types/quiz.ts';
import { isStudentFacingQuestionTextUsable } from './studentMetrics.ts';

export type VerifiedAccountRole = 'student' | 'teacher' | 'admin' | null;
export type VerifiedAccountStatus = 'Active' | 'Suspended' | null;
export type VerifiedTeacherStatus = 'Approved' | 'Pending' | 'Rejected' | 'Suspended' | null;

export interface PrivatePracticeScope {
  ownerKey: string | null;
  canAccessPrivateRecords: boolean;
  canAccessEducatorBank: boolean;
}

export interface OwnerScopedReviewCache {
  ownerKey: string | null;
  testsById: Record<string, Test>;
}

export function hasPracticeAuthoritativeAnswerKey(q: Partial<Question> | null | undefined): q is Question {
  if (!q) return false;
  return (
    q.correctAnswer === 'A' ||
    q.correctAnswer === 'B' ||
    q.correctAnswer === 'C' ||
    q.correctAnswer === 'D'
  );
}

/**
 * Computes whether private student/educator records (completed attempts, private reviewed exams,
 * bookmarks, educator question bank) may be surfaced for the current session.
 * Fails closed on sign-out, missing verified role, or account suspension.
 */
export function computePrivatePracticeScope(params: {
  isAuthenticated: boolean;
  uid?: string | null;
  verifiedRole: VerifiedAccountRole;
  accountStatus: VerifiedAccountStatus;
  teacherStatus?: VerifiedTeacherStatus;
}): PrivatePracticeScope {
  const uid = typeof params.uid === 'string' && params.uid.trim().length > 0 ? params.uid.trim() : null;
  const canAccessPrivateRecords = Boolean(
    params.isAuthenticated &&
    uid &&
    params.verifiedRole !== null &&
    params.accountStatus !== 'Suspended'
  );

  const canAccessEducatorBank = Boolean(
    canAccessPrivateRecords &&
    (params.verifiedRole === 'admin' ||
      (params.verifiedRole === 'teacher' && params.teacherStatus === 'Approved'))
  );

  return {
    ownerKey: canAccessPrivateRecords ? uid : null,
    canAccessPrivateRecords,
    canAccessEducatorBank
  };
}

export function createEmptyReviewCache(ownerKey: string | null = null): OwnerScopedReviewCache {
  return {
    ownerKey,
    testsById: {}
  };
}

/**
 * Synchronously resolves visible reviewed tests at render time.
 * Guarantees zero 1-frame leak across sign-out, account switch (even with shared testIds),
 * role loss, suspension, or attempt shrinkage/revocation before any useEffect runs.
 */
export function resolveVisibleReviewedTests(params: {
  cache: OwnerScopedReviewCache;
  expectedOwnerKey: string | null;
  allowedTestIds: ReadonlySet<string>;
}): Record<string, Test> {
  const { cache, expectedOwnerKey, allowedTestIds } = params;
  if (!expectedOwnerKey || cache.ownerKey !== expectedOwnerKey || allowedTestIds.size === 0) {
    return {};
  }
  const visible: Record<string, Test> = {};
  for (const [testId, test] of Object.entries(cache.testsById)) {
    if (allowedTestIds.has(testId) && test) {
      visible[testId] = test;
    }
  }
  return visible;
}

/**
 * Rebuilds/prunes cached reviewed exams strictly to the current owner and currently permitted attempt testIds.
 */
export function pruneReviewCacheForOwner(
  cache: OwnerScopedReviewCache,
  ownerKey: string | null,
  allowedTestIds: ReadonlySet<string>
): OwnerScopedReviewCache {
  if (!ownerKey || allowedTestIds.size === 0) {
    return createEmptyReviewCache(ownerKey);
  }
  if (cache.ownerKey !== ownerKey) {
    return createEmptyReviewCache(ownerKey);
  }
  const nextTestsById: Record<string, Test> = {};
  for (const [testId, test] of Object.entries(cache.testsById)) {
    if (allowedTestIds.has(testId) && test) {
      nextTestsById[testId] = test;
    }
  }
  return {
    ownerKey,
    testsById: nextTestsById
  };
}

/**
 * Rejects stale/in-flight async official exam review results if epoch, ownerKey, role/status,
 * or allowed attempt set changed while the network call was pending.
 */
export function shouldCommitAsyncReviewResult(params: {
  requestEpoch: number;
  activeEpoch: number;
  requestOwnerKey: string | null;
  activeOwnerKey: string | null;
  testId: string;
  currentAllowedTestIds: ReadonlySet<string>;
}): boolean {
  if (params.requestEpoch !== params.activeEpoch) return false;
  if (!params.requestOwnerKey || !params.activeOwnerKey) return false;
  if (params.requestOwnerKey !== params.activeOwnerKey) return false;
  return params.currentAllowedTestIds.has(params.testId);
}

/**
 * Merges newly fetched reviewed tests into an owner-scoped cache only if owner matches.
 */
export function commitReviewCacheUpdates(params: {
  cache: OwnerScopedReviewCache;
  expectedOwnerKey: string | null;
  allowedTestIds: ReadonlySet<string>;
  updates: Record<string, Test>;
}): OwnerScopedReviewCache {
  if (!params.expectedOwnerKey || params.allowedTestIds.size === 0) {
    return createEmptyReviewCache(null);
  }
  const base = pruneReviewCacheForOwner(params.cache, params.expectedOwnerKey, params.allowedTestIds);
  const merged: Record<string, Test> = { ...base.testsById };
  for (const [testId, test] of Object.entries(params.updates)) {
    if (params.allowedTestIds.has(testId) && test) {
      merged[testId] = test;
    }
  }
  return {
    ownerKey: params.expectedOwnerKey,
    testsById: merged
  };
}

export interface OfficialReviewFetchPlan {
  shouldFetch: boolean;
  missingTestIds: string[];
  reason: 'ready' | 'server_offline' | 'server_checking' | 'no_owner' | 'no_attempts' | 'all_cached';
}

/**
 * Determines whether official exam review network requests should be dispatched for missing attempts.
 * Prevents unnecessary network calls when the official exam server is checking or unavailable,
 * avoids duplicate requests for already cached tests, and enables clean recovery when the server becomes ready.
 */
export function resolveOfficialReviewFetchPlan(params: {
  ownerKey: string | null;
  serverStatus: 'checking' | 'ready' | 'unavailable';
  allowedAttemptTestIds: ReadonlySet<string>;
  cachedReviewedTestIds: ReadonlySet<string>;
}): OfficialReviewFetchPlan {
  if (!params.ownerKey) {
    return { shouldFetch: false, missingTestIds: [], reason: 'no_owner' };
  }
  if (params.allowedAttemptTestIds.size === 0) {
    return { shouldFetch: false, missingTestIds: [], reason: 'no_attempts' };
  }
  if (params.serverStatus === 'checking') {
    return { shouldFetch: false, missingTestIds: [], reason: 'server_checking' };
  }
  if (params.serverStatus === 'unavailable') {
    return { shouldFetch: false, missingTestIds: [], reason: 'server_offline' };
  }
  const missingTestIds = Array.from(params.allowedAttemptTestIds).filter(
    id => !params.cachedReviewedTestIds.has(id)
  );
  if (missingTestIds.length === 0) {
    return { shouldFetch: false, missingTestIds: [], reason: 'all_cached' };
  }
  return {
    shouldFetch: true,
    missingTestIds,
    reason: 'ready'
  };
}

/**
 * Filters completed attempts synchronously to the active verified non-suspended owner.
 */
export function resolveOwnerCompletedAttempts(params: {
  canAccessPrivateRecords: boolean;
  ownerUid: string | null;
  completedAttempts: ReadonlyArray<TestAttempt>;
}): TestAttempt[] {
  if (!params.canAccessPrivateRecords || !params.ownerUid) {
    return [];
  }
  return params.completedAttempts.filter(
    att => att && typeof att.studentId === 'string' && att.studentId === params.ownerUid && !att.isDemo
  );
}

/**
 * Filters bookmarks to owned, non-suspended session records and splits them into
 * immediately practiceable bookmarks (with authoritative keys) vs withheld-key bookmarks
 * so badge counts match the displayed question list 1-to-1.
 */
export function resolveVisibleBookmarks(params: {
  canAccessPrivateRecords: boolean;
  ownerUid: string | null;
  bookmarks: ReadonlyArray<BookmarkedQuestion>;
}): {
  ownedBookmarks: BookmarkedQuestion[];
  practiceableBookmarks: BookmarkedQuestion[];
  withheldKeyBookmarksCount: number;
} {
  if (!params.canAccessPrivateRecords || !params.ownerUid) {
    return {
      ownedBookmarks: [],
      practiceableBookmarks: [],
      withheldKeyBookmarksCount: 0
    };
  }

  const ownedBookmarks = params.bookmarks.filter(b => {
    if (!b || !b.question) return false;
    if (typeof b.userId === 'string' && b.userId.length > 0 && b.userId !== params.ownerUid) {
      return false;
    }
    return isStudentFacingQuestionTextUsable(b.question.statement);
  });

  const practiceableBookmarks = ownedBookmarks.filter(b => hasPracticeAuthoritativeAnswerKey(b.question));

  return {
    ownedBookmarks,
    practiceableBookmarks,
    withheldKeyBookmarksCount: Math.max(0, ownedBookmarks.length - practiceableBookmarks.length)
  };
}

/**
 * Ensures practice explanation drawer never renders blank when `explanation` is missing or whitespace.
 */
export function resolveSafeExplanationDisplay(question: Partial<Question> | null | undefined): {
  correctOption: 'A' | 'B' | 'C' | 'D' | null;
  correctOptionText: string;
  explanationText: string;
  isFallback: boolean;
} {
  const correctOption = hasPracticeAuthoritativeAnswerKey(question) ? question.correctAnswer : null;
  const correctOptionText =
    correctOption && question?.options && typeof question.options[correctOption] === 'string'
      ? question.options[correctOption].trim()
      : '';
  const rawExplanation = typeof question?.explanation === 'string' ? question.explanation.trim() : '';

  if (rawExplanation.length > 0) {
    return {
      correctOption,
      correctOptionText,
      explanationText: rawExplanation,
      isFallback: false
    };
  }

  return {
    correctOption,
    correctOptionText,
    explanationText: correctOption
      ? `Verified Answer: Option ${correctOption}${correctOptionText ? ` (${correctOptionText})` : ''}. No additional written explanation was provided for this question.`
      : 'No additional written explanation was provided for this question.',
    isFallback: true
  };
}

/**
 * Reconciles active modal selection and subject/topic filters against the currently visible pool,
 * hiding stale selections synchronously on mode/user/bookmark/filter transitions.
 */
export function reconcileActivePracticeSelection(params: {
  activeQuestion: Question | null;
  visibleQuestions: ReadonlyArray<Question>;
  selectedSubject: string;
  availableSubjects: ReadonlyArray<string>;
  selectedTopic: string;
  availableTopics: ReadonlyArray<string>;
}): {
  visibleActiveQuestion: Question | null;
  activeSelectionInvalidated: boolean;
  safeSelectedSubject: string;
  safeSelectedTopic: string;
} {
  const {
    activeQuestion,
    visibleQuestions,
    selectedSubject,
    availableSubjects,
    selectedTopic,
    availableTopics
  } = params;

  const matched = activeQuestion
    ? visibleQuestions.find(q => q.id === activeQuestion.id) || null
    : null;

  return {
    visibleActiveQuestion: matched,
    activeSelectionInvalidated: Boolean(activeQuestion && !matched),
    safeSelectedSubject: availableSubjects.includes(selectedSubject) ? selectedSubject : 'All',
    safeSelectedTopic: availableTopics.includes(selectedTopic) ? selectedTopic : 'All'
  };
}

/**
 * Builds an owner-only, strictly immutable score-only scorecard from saved `TestAttempt` fields.
 * Never includes `answers`, `questionStates`, questions, answer keys, or explanations, and never
 * leaks attempts belonging to another student or a suspended account.
 */
function toFiniteNonNegative(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function toOptionalFiniteNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    return undefined;
  }
  return value;
}

function toOptionalFiniteSigned(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value === 0 || Object.is(value, -0) ? 0 : value;
}

function toOptionalFiniteNonNegative(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return value === 0 || Object.is(value, -0) ? 0 : value;
}

export function buildImmutableAttemptScorecard(
  attempt: (TestAttempt & { totalQuestions?: number }) | null | undefined,
  viewerUid: string | null | undefined,
  isSuspended: boolean
): ImmutableAttemptScorecard | null {
  if (!attempt || !viewerUid || isSuspended) return null;
  if (typeof attempt.studentId !== 'string' || attempt.studentId !== viewerUid) return null;

  const correctCount = toOptionalFiniteNonNegativeInt(attempt.correctCount);
  const wrongCount = toOptionalFiniteNonNegativeInt(attempt.wrongCount);
  const unansweredCount = toOptionalFiniteNonNegativeInt(attempt.unansweredCount);
  const totalQuestions = toOptionalFiniteNonNegativeInt(attempt.totalQuestions);
  const obtainedMarks = toOptionalFiniteSigned(attempt.obtainedMarks);
  const maxMarks = toOptionalFiniteNonNegative(attempt.maxMarks);
  const accuracy = toOptionalFiniteNonNegative(attempt.accuracy);

  return {
    attemptId: attempt.id,
    testId: attempt.testId,
    testTitle: attempt.testTitle,
    category: attempt.category,
    subject: attempt.subject,
    studentId: attempt.studentId,
    studentName: attempt.studentName,
    ...(correctCount !== undefined ? { correctCount } : {}),
    ...(wrongCount !== undefined ? { wrongCount } : {}),
    ...(unansweredCount !== undefined ? { unansweredCount } : {}),
    ...(totalQuestions !== undefined && totalQuestions > 0 ? { totalQuestions } : {}),
    ...(obtainedMarks !== undefined ? { obtainedMarks } : {}),
    ...(maxMarks !== undefined ? { maxMarks } : {}),
    ...(accuracy !== undefined ? { accuracy } : {}),
    timeTakenSeconds: toFiniteNonNegative(attempt.timeTakenSeconds),
    startedAt: attempt.startedAt,
    submittedAt: attempt.submittedAt,
    ...(typeof attempt.rank === 'number' && attempt.rank > 0 ? { rank: attempt.rank } : {}),
    ...(typeof attempt.totalParticipants === 'number' && attempt.totalParticipants > 0
      ? { totalParticipants: attempt.totalParticipants }
      : {}),
    ...(attempt.isDemo ? { isDemo: true } : {}),
    scoreOnly: true
  };
}
