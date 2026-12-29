import {
  OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE,
  PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE,
  sanitizeStudentFacingError
} from './studentMetrics.ts';

export const OFFICIAL_SUBMISSION_GRACE_MS = 120_000;

export type ExamApiErrorCode =
  | 'auth_required'
  | 'auth_expired'
  | 'auth_mismatch'
  | 'already_submitted'
  | 'deadline_expired'
  | 'server_unavailable'
  | 'rate_limited'
  | 'network_error'
  | 'timeout'
  | 'forbidden'
  | 'not_found'
  | 'bad_request'
  | 'conflict'
  | 'server_error';

export type ExamOperationKind = 'start' | 'submit' | 'review' | 'scorecard' | 'standing';

export interface ExamHttpClassification {
  status: number;
  code: ExamApiErrorCode;
  message: string;
  retryable: boolean;
  preserveLocalSession: boolean;
  reconciledFinality: 'submitted' | 'expired' | 'none';
}

export class ExamApiError extends Error {
  status: number;
  code: ExamApiErrorCode;
  retryable: boolean;
  preserveLocalSession: boolean;
  reconciledFinality: 'submitted' | 'expired' | 'none';

  constructor(statusOrClassification: number | ExamHttpClassification, message?: string) {
    const classification: ExamHttpClassification =
      typeof statusOrClassification === 'number'
        ? classifyExamHttpError({
            status: statusOrClassification,
            rawError: message
          })
        : statusOrClassification;
    super(typeof statusOrClassification === 'number' && message ? message : classification.message);
    this.name = 'ExamApiError';
    this.status = classification.status;
    this.code = classification.code;
    this.retryable = classification.retryable;
    this.preserveLocalSession = classification.preserveLocalSession;
    this.reconciledFinality = classification.reconciledFinality;
  }
}

export const StructuredExamRequestError = ExamApiError;

export interface ExamCallerUser {
  uid: string;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

const DEFAULT_NETWORK_DISCONNECT_MESSAGE =
  'इंटरनेट कनेक्शन बाधित हुआ है। आपके सभी उत्तर सुरक्षित सहेजे गए हैं — कनेक्शन ठीक होने पर पुनः प्रयास करें। (Network connection interrupted. All your answers are safely preserved locally; please retry once connected.)';

const DEFAULT_TIMEOUT_MESSAGE =
  'सर्वर से उत्तर मिलने में अधिक समय लग रहा है। आपके उत्तर सुरक्षित हैं — कृपया पुनः प्रयास करें। (Request timed out while contacting the exam server. Your answers remain saved locally; please retry.)';

const DEFAULT_AUTH_REQUIRED_MESSAGE =
  'आधिकारिक परीक्षा के लिए आपका लॉगिन होना आवश्यक है। कृपया साइन इन करें। (Please sign in to continue your official examination.)';

const DEFAULT_AUTH_EXPIRED_MESSAGE =
  'आपका लॉगिन सत्र समाप्त हो गया है। कृपया पुनः साइन इन करें — आपके उत्तर सुरक्षित हैं। (Your sign-in session has expired. Please sign in again; your local answers are preserved.)';

const DEFAULT_AUTH_MISMATCH_MESSAGE =
  'खाता बदल जाने के कारण पिछली परीक्षा कार्रवाई रद्द कर दी गई है। (Account changed during exam request; stale response discarded safely.)';

export function classifyExamHttpError(params: {
  status: number;
  rawError?: unknown;
  fallbackMessage?: string;
  operation?: ExamOperationKind;
  retryAfterSeconds?: number | null;
}): ExamHttpClassification {
  const { status, rawError, fallbackMessage, operation = 'submit', retryAfterSeconds } = params;
  const rawText = typeof rawError === 'string' ? rawError.trim() : '';
  const safeDefault =
    fallbackMessage ||
    (operation === 'start'
      ? PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE
      : 'परीक्षा सबमिट करने में अस्थायी समस्या आई है। आपके उत्तर सुरक्षित हैं, कृपया पुनः प्रयास करें। (Unable to reach the exam server right now. Your answers remain saved; please retry.)');

  if (status === 0) {
    return {
      status: 0,
      code: 'network_error',
      message: DEFAULT_NETWORK_DISCONNECT_MESSAGE,
      retryable: true,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  if (status === 408) {
    return {
      status: 408,
      code: 'timeout',
      message: DEFAULT_TIMEOUT_MESSAGE,
      retryable: true,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  if (status === 401) {
    return {
      status: 401,
      code: 'auth_expired',
      message: DEFAULT_AUTH_EXPIRED_MESSAGE,
      retryable: true,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  if (status === 429) {
    const secs =
      typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? Math.max(1, Math.ceil(retryAfterSeconds))
        : null;
    const waitHi = secs ? `${secs} सेकंड` : 'कुछ क्षण';
    const waitEn = secs ? `${secs} second(s)` : 'a moment';
    return {
      status: 429,
      code: 'rate_limited',
      message: `बहुत अधिक प्रयास हुए हैं। कृपया ${waitHi} प्रतीक्षा कर पुनः प्रयास करें — आपके उत्तर सुरक्षित हैं। (Too many requests. Please wait ${waitEn} and retry; your local answers are preserved.)`,
      retryable: true,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  if (status === 503) {
    return {
      status: 503,
      code: 'server_unavailable',
      message: OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE,
      retryable: true,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  if (status === 409) {
    if (/already been (submitted|recorded)|one attempt/i.test(rawText)) {
      return {
        status: 409,
        code: 'already_submitted',
        message: sanitizeStudentFacingError(
          rawText,
          'आप यह परीक्षा पहले ही सबमिट कर चुके हैं। (This assessment has already been submitted.)'
        ),
        retryable: false,
        preserveLocalSession: false,
        reconciledFinality: 'submitted'
      };
    }

    if (/expired|deadline|grace|no longer be resumed/i.test(rawText)) {
      return {
        status: 409,
        code: 'deadline_expired',
        message: sanitizeStudentFacingError(
          rawText,
          'परीक्षा की समय-सीमा समाप्त हो चुकी है। (Examination deadline and grace window have expired.)'
        ),
        retryable: false,
        preserveLocalSession: false,
        reconciledFinality: 'expired'
      };
    }

    return {
      status: 409,
      code: 'conflict',
      message: sanitizeStudentFacingError(rawText, safeDefault),
      retryable: true,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  if (status === 404) {
    return {
      status: 404,
      code: 'not_found',
      message: sanitizeStudentFacingError(rawText, 'Assessment not found.'),
      retryable: false,
      preserveLocalSession: false,
      reconciledFinality: 'none'
    };
  }

  if (status === 403) {
    return {
      status: 403,
      code: 'forbidden',
      message: sanitizeStudentFacingError(rawText, safeDefault),
      retryable: false,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  if (status === 400 || status === 413 || status === 422) {
    return {
      status,
      code: 'bad_request',
      message: sanitizeStudentFacingError(rawText, safeDefault),
      retryable: false,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    };
  }

  return {
    status: status || 500,
    code: 'server_error',
    message: sanitizeStudentFacingError(rawText, safeDefault),
    retryable: true,
    preserveLocalSession: true,
    reconciledFinality: 'none'
  };
}

function isLikelyTokenNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const code =
    typeof err === 'object' && err !== null && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  return (
    code === 'auth/network-request-failed' ||
    /network-request-failed|failed to fetch|networkerror|offline|timeout|econn/i.test(msg)
  );
}

export const DEFAULT_START_TIMEOUT_MS = 20_000;
export const DEFAULT_SUBMIT_TIMEOUT_MS = 20_000;
export const DEFAULT_EXAM_READ_TIMEOUT_MS = 15_000;
export const MAX_START_RECOVERY_RETRIES = 1;
export const DEFAULT_START_RECOVERY_DELAY_MS = 350;
export const DEFAULT_START_RECOVERY_MAX_TOTAL_MS = 35_000;

export function getDefaultExamRequestTimeoutMs(operation: ExamOperationKind): number {
  if (operation === 'submit') return DEFAULT_SUBMIT_TIMEOUT_MS;
  if (operation === 'start') return DEFAULT_START_TIMEOUT_MS;
  return DEFAULT_EXAM_READ_TIMEOUT_MS;
}

/**
 * Only strictly transient statuses where server-side /start is idempotent on deterministic sessionId
 * are eligible for bounded same-session start recovery. Never retries 401/403/404/409/429/500/502.
 */
export function isTransientStartRecoveryStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 503;
}

export async function executeAuthenticatedExamRequest<T>(params: {
  url: string;
  method: 'GET' | 'POST';
  body?: unknown;
  expectedUid?: string;
  getCurrentUser: () => ExamCallerUser | null | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxStartRetries?: number;
  retryDelayMs?: number;
  maxRecoveryTotalMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  operation: ExamOperationKind;
  fallbackMessage: string;
  validatePayload: (data: unknown) => T | null;
}): Promise<T> {
  const {
    url,
    method,
    body,
    expectedUid,
    getCurrentUser,
    fetchImpl = fetch,
    operation,
    timeoutMs = getDefaultExamRequestTimeoutMs(operation),
    retryDelayMs = DEFAULT_START_RECOVERY_DELAY_MS,
    maxRecoveryTotalMs = DEFAULT_START_RECOVERY_MAX_TOTAL_MS,
    sleepFn = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
    nowFn = () => Date.now(),
    fallbackMessage,
    validatePayload
  } = params;

  // Bounded recovery is strictly restricted to idempotent /start; NEVER blindly retry /submit or reads.
  const allowedStartRetries =
    operation === 'start'
      ? Math.max(0, Math.min(MAX_START_RECOVERY_RETRIES, Math.floor(params.maxStartRetries ?? MAX_START_RECOVERY_RETRIES)))
      : 0;
  const startedAtMs = nowFn();

  const assertActiveExpectedUser = (): ExamCallerUser => {
    const user = getCurrentUser();
    if (!user) {
      throw new StructuredExamRequestError({
        status: 401,
        code: 'auth_required',
        message: DEFAULT_AUTH_REQUIRED_MESSAGE,
        retryable: true,
        preserveLocalSession: true,
        reconciledFinality: 'none'
      });
    }
    if (expectedUid && user.uid !== expectedUid) {
      throw new StructuredExamRequestError({
        status: 401,
        code: 'auth_mismatch',
        message: DEFAULT_AUTH_MISMATCH_MESSAGE,
        retryable: false,
        preserveLocalSession: true,
        reconciledFinality: 'none'
      });
    }
    return user;
  };

  const obtainToken = async (user: ExamCallerUser, forceRefresh: boolean): Promise<string> => {
    try {
      const token = await user.getIdToken(forceRefresh);
      if (!token) {
        throw new Error('Empty ID token returned.');
      }
      return token;
    } catch (err) {
      if (isLikelyTokenNetworkError(err)) {
        throw new StructuredExamRequestError(
          classifyExamHttpError({ status: 0, operation, fallbackMessage })
        );
      }
      throw new StructuredExamRequestError(
        classifyExamHttpError({ status: 401, operation, fallbackMessage })
      );
    }
  };

  const sendWithTimeout = async (
    token: string,
    attemptTimeoutMs: number
  ): Promise<{ response: Response; data: Record<string, unknown> }> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timedOut = false;
    const timer = controller
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, Math.max(1, attemptTimeoutMs))
      : undefined;

    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`
      };
      if (method === 'POST') {
        headers['Content-Type'] = 'application/json';
      }

      const response = await fetchImpl(url, {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        cache: 'no-store',
        signal: controller?.signal
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      return { response, data };
    } catch (err) {
      const isAbort =
        timedOut ||
        Boolean(controller?.signal.aborted) ||
        (err instanceof Error && err.name === 'AbortError');
      throw new StructuredExamRequestError(
        classifyExamHttpError({
          status: isAbort ? 408 : 0,
          operation,
          fallbackMessage
        })
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  let transientRetriesUsed = 0;
  let authRefreshUsed = false;
  let response: Response;
  let data: Record<string, unknown>;

  while (true) {
    const activeUser = assertActiveExpectedUser();
    const forceRefreshNow = false;
    const remainingBudgetMs = maxRecoveryTotalMs - (nowFn() - startedAtMs);
    const attemptTimeoutMs =
      operation === 'start' && transientRetriesUsed > 0
        ? Math.min(timeoutMs, Math.max(1, remainingBudgetMs))
        : timeoutMs;

    try {
      const token = await obtainToken(activeUser, forceRefreshNow);
      let attemptResult = await sendWithTimeout(token, attemptTimeoutMs);
      response = attemptResult.response;
      data = attemptResult.data;

      if (response.status === 401 && !authRefreshUsed) {
        authRefreshUsed = true;
        const retryUser = assertActiveExpectedUser();
        const refreshedToken = await obtainToken(retryUser, true);
        attemptResult = await sendWithTimeout(refreshedToken, attemptTimeoutMs);
        response = attemptResult.response;
        data = attemptResult.data;
      }

      // Ensure account did not switch while the HTTP call was in flight
      if (expectedUid) {
        const currentAfter = getCurrentUser();
        if (!currentAfter || currentAfter.uid !== expectedUid) {
          throw new StructuredExamRequestError({
            status: 401,
            code: 'auth_mismatch',
            message: DEFAULT_AUTH_MISMATCH_MESSAGE,
            retryable: false,
            preserveLocalSession: true,
            reconciledFinality: 'none'
          });
        }
      }

      if (
        !response.ok &&
        operation === 'start' &&
        transientRetriesUsed < allowedStartRetries &&
        isTransientStartRecoveryStatus(response.status)
      ) {
        const elapsedMs = nowFn() - startedAtMs;
        if (elapsedMs + retryDelayMs < maxRecoveryTotalMs) {
          assertActiveExpectedUser();
          transientRetriesUsed += 1;
          await sleepFn(Math.max(0, retryDelayMs));
          assertActiveExpectedUser();
          if (nowFn() - startedAtMs < maxRecoveryTotalMs) {
            continue;
          }
        }
      }
      break;
    } catch (err) {
      if (
        err instanceof StructuredExamRequestError &&
        operation === 'start' &&
        transientRetriesUsed < allowedStartRetries &&
        isTransientStartRecoveryStatus(err.status)
      ) {
        const elapsedMs = nowFn() - startedAtMs;
        if (elapsedMs + retryDelayMs < maxRecoveryTotalMs) {
          assertActiveExpectedUser();
          transientRetriesUsed += 1;
          await sleepFn(Math.max(0, retryDelayMs));
          assertActiveExpectedUser();
          if (nowFn() - startedAtMs < maxRecoveryTotalMs) {
            continue;
          }
        }
      }
      throw err;
    }
  }

  if (!response.ok) {
    const retryAfterHeader = response.headers?.get?.('Retry-After');
    const parsedRetryAfter = retryAfterHeader ? Number(retryAfterHeader.trim()) : NaN;
    throw new StructuredExamRequestError(
      classifyExamHttpError({
        status: response.status,
        rawError: data?.error,
        fallbackMessage,
        operation,
        retryAfterSeconds: Number.isFinite(parsedRetryAfter) && parsedRetryAfter > 0 ? parsedRetryAfter : null
      })
    );
  }

  const validated = validatePayload(data);
  if (!validated) {
    throw new StructuredExamRequestError({
      status: 502,
      code: 'server_error',
      message: fallbackMessage,
      retryable: true,
      preserveLocalSession: true,
      reconciledFinality: 'none'
    });
  }

  return validated;
}

export function isExamMutationStillValid(params: {
  requestAuthEpoch: number;
  currentAuthEpoch: number;
  requestUid: string;
  currentAuthUid: string | null | undefined;
  requestExamSessionEpoch?: number;
  currentExamSessionEpoch?: number;
}): boolean {
  if (!params.requestUid || !params.currentAuthUid) return false;
  if (params.requestUid !== params.currentAuthUid) return false;
  if (params.requestAuthEpoch !== params.currentAuthEpoch) return false;
  if (
    params.requestExamSessionEpoch !== undefined &&
    params.currentExamSessionEpoch !== undefined &&
    params.requestExamSessionEpoch !== params.currentExamSessionEpoch
  ) {
    return false;
  }
  return true;
}

export function shouldClearLocalSessionOnExamError(error: unknown): boolean {
  if (error instanceof StructuredExamRequestError) {
    return !error.preserveLocalSession;
  }
  if (typeof error === 'object' && error !== null && 'preserveLocalSession' in error) {
    return (error as { preserveLocalSession?: unknown }).preserveLocalSession === false;
  }
  // Never destroy locally cached answers on unknown/transient client errors
  return false;
}

export interface SubmitErrorRecoveryDecision {
  code: ExamApiErrorCode;
  message: string;
  retryable: boolean;
  preserveAnswers: boolean;
  shouldMarkServerUnavailable: boolean;
  shouldAttemptSubmittedReconciliation: boolean;
  requiresReAuth: boolean;
}

export function resolveSubmitFailureRecovery(
  error: unknown,
  fallbackMessage: string
): SubmitErrorRecoveryDecision {
  if (error instanceof StructuredExamRequestError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      preserveAnswers: error.preserveLocalSession,
      shouldMarkServerUnavailable: error.code === 'server_unavailable',
      shouldAttemptSubmittedReconciliation: error.code === 'already_submitted',
      requiresReAuth: error.code === 'auth_required' || error.code === 'auth_expired'
    };
  }

  const rawMsg = error instanceof Error ? error.message : '';
  const safeMsg = sanitizeStudentFacingError(rawMsg, fallbackMessage);
  return {
    code: 'server_error',
    message: safeMsg,
    retryable: true,
    preserveAnswers: true,
    shouldMarkServerUnavailable: false,
    shouldAttemptSubmittedReconciliation: false,
    requiresReAuth: false
  };
}

/**
 * Freezes candidate answer edits while a submission is in flight OR once an official
 * exam has reached/passed its authoritative server deadline.
 */
export function shouldFreezeExamAnswers(params: {
  status: string;
  isDemo: boolean;
  isSubmitting: boolean;
  serverDeadlineMs: number;
  nowMs?: number;
}): boolean {
  if (params.status !== 'in_progress') return false;
  if (params.isSubmitting) return true;
  if (params.isDemo) return false;
  const deadline = Number(params.serverDeadlineMs);
  if (!Number.isFinite(deadline) || deadline <= 0) return false;
  const nowMs = params.nowMs ?? Date.now();
  return nowMs >= deadline;
}

export function buildReconnectRetryAttemptKey(params: {
  uid: string | null | undefined;
  testId: string | null | undefined;
  startedAt: string | null | undefined;
  serverDeadlineMs: number | null | undefined;
}): string | null {
  const uid = typeof params.uid === 'string' ? params.uid.trim() : '';
  const testId = typeof params.testId === 'string' ? params.testId.trim() : '';
  const startedAt = typeof params.startedAt === 'string' ? params.startedAt.trim() : '';
  const deadline = Number(params.serverDeadlineMs);
  if (!uid || !testId || !startedAt || !Number.isFinite(deadline) || deadline <= 0) {
    return null;
  }
  return `${uid}|${testId}|${startedAt}|${deadline}`;
}

export function isRetryableForReconnectAutoSubmit(
  error: {
    code: ExamApiErrorCode;
    retryable: boolean;
    requiresReAuth?: boolean;
  } | null | undefined
): boolean {
  if (!error || !error.retryable || error.requiresReAuth === true) return false;
  return (
    error.code === 'network_error' ||
    error.code === 'timeout' ||
    error.code === 'server_error' ||
    error.code === 'conflict'
  );
}

/**
 * Pure guard for the SINGLE bounded automatic submit retry when connectivity returns.
 * - Never auto-submits early (requires nowMs >= serverDeadlineMs).
 * - Never retries after server grace window (requires nowMs <= serverDeadlineMs + graceMs).
 * - Runs at most once per active attempt session key even across repeated online/focus events.
 * - Only retries strictly transient retryable failures for the same authenticated UID.
 */
export function shouldAutoRetryOfficialSubmitOnReconnect(params: {
  status: string;
  isDemo: boolean;
  uid: string | null | undefined;
  currentAuthUid: string | null | undefined;
  testId: string | null | undefined;
  startedAt: string | null | undefined;
  serverDeadlineMs: number;
  isSubmitting: boolean;
  examSubmitError: {
    code: ExamApiErrorCode;
    retryable: boolean;
    requiresReAuth?: boolean;
  } | null | undefined;
  attemptedReconnectKey: string | null;
  nowMs?: number;
  graceMs?: number;
}): { shouldRetry: boolean; attemptKey: string | null } {
  if (params.status !== 'in_progress' || params.isDemo || params.isSubmitting) {
    return { shouldRetry: false, attemptKey: null };
  }
  if (!params.uid || !params.currentAuthUid || params.uid !== params.currentAuthUid) {
    return { shouldRetry: false, attemptKey: null };
  }
  const attemptKey = buildReconnectRetryAttemptKey({
    uid: params.uid,
    testId: params.testId,
    startedAt: params.startedAt,
    serverDeadlineMs: params.serverDeadlineMs
  });
  if (!attemptKey) {
    return { shouldRetry: false, attemptKey: null };
  }
  if (params.attemptedReconnectKey === attemptKey) {
    return { shouldRetry: false, attemptKey };
  }
  if (!isRetryableForReconnectAutoSubmit(params.examSubmitError)) {
    return { shouldRetry: false, attemptKey };
  }
  const nowMs = params.nowMs ?? Date.now();
  const graceMs = params.graceMs ?? OFFICIAL_SUBMISSION_GRACE_MS;
  const deadline = Number(params.serverDeadlineMs);
  if (nowMs < deadline || nowMs > deadline + graceMs) {
    return { shouldRetry: false, attemptKey };
  }
  return { shouldRetry: true, attemptKey };
}
