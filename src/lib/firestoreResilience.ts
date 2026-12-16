import type { FirestoreSettings } from 'firebase/firestore';
import type {
  ActiveExamTest,
  Question,
  QuestionState,
  StudentResponseKey,
  Test,
  TestAttempt,
  UserRole
} from '../types/quiz';
import { sanitizeQuestionsForCandidatePure } from './testAnswerKeys';
import { isEligibleCandidatePublishedTest } from './testEligibility';
import { PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE } from './studentMetrics';

/**
 * Returns Firestore initialization settings tailored for browser iframe/proxy
 * environments where streaming WebChannel connections can be buffered indefinitely
 * until Firestore's 10-second offline timeout triggers.
 */
export function getFirestoreInitSettings(isBrowser: boolean): FirestoreSettings {
  return isBrowser ? { experimentalForceLongPolling: true } : {};
}

/**
 * Detects authentication or security-rule permission failures so they are never
 * disguised or retried as transient offline/network errors.
 */
export function isFirestorePermissionOrAuthError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'string') {
    return /permission-denied|permission_denied|unauthenticated|auth\/|missing or insufficient permissions/i.test(
      error
    );
  }
  if (typeof error !== 'object') return false;

  const record = error as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code.toLowerCase() : '';
  const message = typeof record.message === 'string' ? record.message.toLowerCase() : '';

  return (
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    code.startsWith('auth/') ||
    message.includes('missing or insufficient permissions') ||
    message.includes('permission-denied') ||
    message.includes('permission_denied')
  );
}

/**
 * Detects transient Firestore network/offline errors (such as 10s backend
 * connection timeouts or `getDocsFromServer` offline rejections) without
 * masking permission, auth, schema, or validation errors.
 */
export function isFirestoreUnavailableError(error: unknown): boolean {
  if (isFirestorePermissionOrAuthError(error)) {
    return false;
  }

  if (!error || typeof error !== 'object') {
    if (typeof error === 'string') {
      return /offline|unavailable|failed to get documents? from server|could not reach cloud firestore/i.test(
        error
      );
    }
    return false;
  }

  const record = error as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code.toLowerCase() : '';
  const message = typeof record.message === 'string' ? record.message.toLowerCase() : '';

  if (code === 'unavailable' || code === 'failed-precondition') {
    return code === 'unavailable' || message.includes('offline');
  }

  return (
    message.includes('the client is offline') ||
    message.includes('failed to get documents from server') ||
    message.includes('failed to get document from server') ||
    message.includes('could not reach cloud firestore backend') ||
    message.includes('backend didn\'t respond')
  );
}

/**
 * Attempts a fresh server query first, falling back to non-empty cached
 * documents only when the server is unreachable/offline, and explicitly returns
 * whether the returned snapshot came from offline cache.
 */
export async function fetchQueryWithCacheFallbackWithMeta<
  TSnap extends { empty: boolean; metadata?: { fromCache?: boolean } }
>(
  fetchFromServer: () => Promise<TSnap>,
  fetchFromCache: () => Promise<TSnap>
): Promise<{ snapshot: TSnap; fromCache: boolean }> {
  try {
    const serverSnap = await fetchFromServer();
    return {
      snapshot: serverSnap,
      fromCache: Boolean(serverSnap?.metadata?.fromCache)
    };
  } catch (error) {
    if (isFirestoreUnavailableError(error)) {
      try {
        const cached = await fetchFromCache();
        if (cached && !cached.empty) {
          return { snapshot: cached, fromCache: true };
        }
      } catch {
        // Ignore secondary cache read failure and preserve the original error
      }
    }
    throw error;
  }
}

/**
 * Attempts a fresh server query first, and falls back to non-empty cached
 * documents only when the server is unreachable/offline. Empty-cache failures
 * still throw so UI callers can distinguish unavailable backends from empty collections.
 */
export async function fetchQueryWithCacheFallback<
  TSnap extends { empty: boolean; metadata?: { fromCache?: boolean } }
>(
  fetchFromServer: () => Promise<TSnap>,
  fetchFromCache: () => Promise<TSnap>
): Promise<TSnap> {
  const result = await fetchQueryWithCacheFallbackWithMeta(fetchFromServer, fetchFromCache);
  return result.snapshot;
}

export const PERMISSION_OR_AUTH_CATALOG_ERROR_MESSAGE =
  'You do not have permission to view these assessments, or your session expired. Please sign in again.';

export function canAccessPrivateEducatorState(params: {
  verifiedRole: UserRole | null;
  accountStatus: 'Active' | 'Suspended' | null;
  teacherStatus: 'Approved' | 'Pending' | 'Rejected' | 'Suspended' | null;
  uid?: string | null;
}): boolean {
  const { verifiedRole, accountStatus, teacherStatus, uid } = params;
  if (accountStatus === 'Suspended') return false;
  if (verifiedRole === 'admin') return true;
  return verifiedRole === 'teacher' && teacherStatus === 'Approved' && Boolean(uid);
}

/**
 * Retains only Published, migrated, non-empty, count/marks-consistent candidate-eligible tests
 * and strips any stray inline answer-key or explanation fields before exposing them in public/student state.
 */
export function sanitizeRetainedPublicTests(tests: ReadonlyArray<Test>): Test[] {
  return (Array.isArray(tests) ? tests : [])
    .filter(t => isEligibleCandidatePublishedTest(t))
    .map(t => ({
      ...t,
      questions: sanitizeQuestionsForCandidatePure(t.questions || []) as unknown as Question[]
    }));
}

export function resolveCatalogLoadFailure(params: {
  error: unknown;
  existingTests: ReadonlyArray<Test>;
}): {
  errorType: 'permission_or_auth' | 'unavailable' | 'unknown';
  tests: Test[];
  isCatalogFromCache: boolean;
  errorMessage: string;
} {
  const { error, existingTests } = params;
  if (isFirestorePermissionOrAuthError(error)) {
    return {
      errorType: 'permission_or_auth',
      tests: [],
      isCatalogFromCache: false,
      errorMessage: PERMISSION_OR_AUTH_CATALOG_ERROR_MESSAGE
    };
  }
  if (isFirestoreUnavailableError(error)) {
    const retained = sanitizeRetainedPublicTests(existingTests);
    return {
      errorType: 'unavailable',
      tests: retained,
      isCatalogFromCache: retained.length > 0,
      errorMessage: PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE
    };
  }
  return {
    errorType: 'unknown',
    tests: sanitizeRetainedPublicTests(existingTests),
    isCatalogFromCache: false,
    errorMessage: PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE
  };
}

export function createIdleActiveExamState(): {
  test: ActiveExamTest | null;
  status: 'idle' | 'instructions' | 'in_progress' | 'submitted' | 'review';
  currentQuestionIndex: number;
  answers: Record<string, StudentResponseKey>;
  questionStates: Record<string, QuestionState>;
  remainingSeconds: number;
  lastAttemptResult: TestAttempt | null;
  serverDeadlineMs: number;
  startedAt: string;
} {
  return {
    test: null,
    status: 'idle',
    currentQuestionIndex: 0,
    answers: {},
    questionStates: {},
    remainingSeconds: 0,
    lastAttemptResult: null,
    serverDeadlineMs: 0,
    startedAt: ''
  };
}

