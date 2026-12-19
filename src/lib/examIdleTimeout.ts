export const DEFAULT_IDLE_TIMEOUT_MINUTES = 60;
export const MIN_IDLE_TIMEOUT_MINUTES = 10;
export const MAX_IDLE_TIMEOUT_MINUTES = 180;
export const IDLE_CHECK_INTERVAL_MS = 15_000;

export function resolveIdleTimeoutMs(configuredMinutes: unknown): number {
  const parsed = Number(configuredMinutes);
  const minutes = Number.isFinite(parsed)
    ? Math.min(MAX_IDLE_TIMEOUT_MINUTES, Math.max(MIN_IDLE_TIMEOUT_MINUTES, parsed))
    : DEFAULT_IDLE_TIMEOUT_MINUTES;
  return minutes * 60 * 1000;
}

export function buildExamAttemptKey(params: {
  status: string;
  testId?: string | null;
  startedAt?: string | null;
  serverDeadlineMs?: number | null;
  uid?: string | null;
}): string | null {
  if (params.status !== 'in_progress' || !params.testId) {
    return null;
  }
  const uid = typeof params.uid === 'string' ? params.uid : '';
  const startedAt = typeof params.startedAt === 'string' ? params.startedAt : '';
  const deadline =
    typeof params.serverDeadlineMs === 'number' && Number.isFinite(params.serverDeadlineMs)
      ? String(params.serverDeadlineMs)
      : '0';
  return `${uid}::${params.testId}::${startedAt}::${deadline}`;
}

export interface EventTargetLike {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

export interface DocumentLike extends EventTargetLike {
  visibilityState: string;
}

export interface ExamIdleTimeoutControllerOptions {
  windowTarget: EventTargetLike;
  documentTarget: DocumentLike;
  getTimeoutMinutes: () => unknown;
  getIsSubmitting: () => boolean;
  onTimeout: () => unknown;
  now?: () => number;
  setIntervalFn?: (cb: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
  checkIntervalMs?: number;
}

export interface ExamIdleTimeoutController {
  checkTimeout: () => boolean;
  recordActivity: () => void;
  dispose: () => void;
}

/**
 * Manages idle-time and hidden-tab auto-submit tracking for a single active exam attempt.
 * Keeps `lastActiveMs` and the interval stable across countdown renders, calls the latest
 * submit callback via `onTimeout`, guarantees at most one auto-submit per attempt (even if
 * submission fails/interrupts, preserving draft retry state without looping), and cleans up
 * all listeners/timers on dispose.
 */
export function createExamIdleTimeoutController(
  options: ExamIdleTimeoutControllerOptions
): ExamIdleTimeoutController {
  const {
    windowTarget,
    documentTarget,
    getTimeoutMinutes,
    getIsSubmitting,
    onTimeout,
    now = () => Date.now(),
    setIntervalFn = (cb, ms) => setInterval(cb, ms),
    clearIntervalFn = handle => clearInterval(handle as ReturnType<typeof setInterval>),
    checkIntervalMs = IDLE_CHECK_INTERVAL_MS
  } = options;

  let lastActiveMs = now();
  let hiddenSinceMs: number | null = documentTarget.visibilityState === 'hidden' ? now() : null;
  let timeoutTriggered = false;
  let disposed = false;

  const recordActivity = () => {
    if (disposed) return;
    lastActiveMs = now();
  };

  const checkTimeout = (): boolean => {
    if (disposed || timeoutTriggered || getIsSubmitting()) {
      return false;
    }
    const timeoutMs = resolveIdleTimeoutMs(getTimeoutMinutes());
    const currentNow = now();
    const hiddenExceeded = hiddenSinceMs !== null && currentNow - hiddenSinceMs >= timeoutMs;
    const idleExceeded = currentNow - lastActiveMs >= timeoutMs;
    if (!hiddenExceeded && !idleExceeded) {
      return false;
    }
    // Latch before invoking onTimeout to prevent duplicate submits or retry loops on failure
    timeoutTriggered = true;
    try {
      const maybePromise = onTimeout();
      if (
        maybePromise &&
        typeof maybePromise === 'object' &&
        'catch' in maybePromise &&
        typeof (maybePromise as Promise<unknown>).catch === 'function'
      ) {
        (maybePromise as Promise<unknown>).catch(() => {
          // Draft remains preserved by submitTest; do not loop auto-submissions
        });
      }
    } catch {
      // Do not propagate unhandled exceptions from interval/visibility callbacks
    }
    return true;
  };

  const handleVisibilityChange = () => {
    if (disposed) return;
    if (documentTarget.visibilityState === 'hidden') {
      if (hiddenSinceMs === null) {
        hiddenSinceMs = now();
      }
    } else {
      checkTimeout();
      hiddenSinceMs = null;
      lastActiveMs = now();
    }
  };

  windowTarget.addEventListener('pointerdown', recordActivity);
  windowTarget.addEventListener('keydown', recordActivity);
  documentTarget.addEventListener('visibilitychange', handleVisibilityChange);
  const intervalHandle = setIntervalFn(checkTimeout, checkIntervalMs);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    windowTarget.removeEventListener('pointerdown', recordActivity);
    windowTarget.removeEventListener('keydown', recordActivity);
    documentTarget.removeEventListener('visibilitychange', handleVisibilityChange);
    clearIntervalFn(intervalHandle);
  };

  return {
    checkTimeout,
    recordActivity,
    dispose
  };
}
