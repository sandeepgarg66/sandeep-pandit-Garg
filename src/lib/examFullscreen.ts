export interface FullscreenElementLike {
  requestFullscreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenDocumentLike {
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  fullscreenEnabled?: boolean;
  documentElement?: FullscreenElementLike | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface ExamFullscreenController {
  /**
   * Attempts to enter fullscreen synchronously within a user gesture.
   * Tracks `enteredByExam` ONLY when the page was not already in fullscreen
   * prior to the gesture, so pre-existing fullscreen is always preserved.
   * Never throws and never blocks exam startup on unsupported/rejected environments.
   */
  enterOnGesture(): boolean;
  /**
   * Exits fullscreen ONLY if this exam entered it and fullscreen is still active.
   * Safe to invoke multiple times or on unsupported/iframe-blocked browsers.
   */
  exitIfEntered(): boolean;
  /**
   * Returns true when this exam currently owns the active fullscreen state.
   */
  didExamEnterFullscreen(): boolean;
  /**
   * Subscribes to fullscreenchange events to clear ownership if the candidate exits via Esc.
   */
  attachListener(): () => void;
}

function getActiveFullscreenElement(doc: FullscreenDocumentLike | null | undefined): Element | null {
  if (!doc) return null;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function createExamFullscreenController(
  getDocument: () => FullscreenDocumentLike | null | undefined = () =>
    typeof document !== 'undefined' ? (document as unknown as FullscreenDocumentLike) : null
): ExamFullscreenController {
  let enteredByExam = false;
  let pendingEnter = false;

  const isOwnedActive = (doc: FullscreenDocumentLike | null | undefined): boolean => {
    if (!doc) return false;
    return enteredByExam && Boolean(getActiveFullscreenElement(doc));
  };

  const enterOnGesture = (): boolean => {
    const doc = getDocument();
    if (!doc) return false;
    if (doc.fullscreenEnabled === false) return false;

    // Preserve pre-existing fullscreen: never take ownership or exit it later.
    if (getActiveFullscreenElement(doc)) {
      enteredByExam = false;
      pendingEnter = false;
      return false;
    }

    const root = doc.documentElement;
    if (!root) return false;
    const requestFn =
      typeof root.requestFullscreen === 'function'
        ? () => root.requestFullscreen!()
        : typeof root.webkitRequestFullscreen === 'function'
        ? () => root.webkitRequestFullscreen!()
        : null;

    if (!requestFn) return false;

    enteredByExam = true;
    pendingEnter = true;

    try {
      const result = requestFn();
      if (result && typeof (result as Promise<void>).then === 'function') {
        void (result as Promise<void>)
          .then(() => {
            pendingEnter = false;
            // If exit was requested while entering, honor exit immediately.
            if (!enteredByExam && getActiveFullscreenElement(doc)) {
              const exitFn =
                typeof doc.exitFullscreen === 'function'
                  ? () => doc.exitFullscreen!()
                  : typeof doc.webkitExitFullscreen === 'function'
                  ? () => doc.webkitExitFullscreen!()
                  : null;
              if (exitFn) {
                try {
                  const exitRes = exitFn();
                  if (exitRes && typeof (exitRes as Promise<void>).catch === 'function') {
                    void (exitRes as Promise<void>).catch(() => undefined);
                  }
                } catch {
                  // Ignore graceful fallback errors.
                }
              }
            }
          })
          .catch(() => {
            pendingEnter = false;
            enteredByExam = false;
          });
      } else {
        pendingEnter = false;
      }
      return true;
    } catch {
      pendingEnter = false;
      enteredByExam = false;
      return false;
    }
  };

  const exitIfEntered = (): boolean => {
    const doc = getDocument();
    if (!enteredByExam && !pendingEnter) {
      return false;
    }

    const hadOwnership = enteredByExam;
    enteredByExam = false;
    if (pendingEnter) {
      // Request in flight: .then() above will immediately exit if it succeeds.
      return true;
    }

    if (!doc || !hadOwnership || !getActiveFullscreenElement(doc)) {
      return false;
    }

    const exitFn =
      typeof doc.exitFullscreen === 'function'
        ? () => doc.exitFullscreen!()
        : typeof doc.webkitExitFullscreen === 'function'
        ? () => doc.webkitExitFullscreen!()
        : null;

    if (!exitFn) return false;

    try {
      const result = exitFn();
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(() => undefined);
      }
      return true;
    } catch {
      return false;
    }
  };

  const didExamEnterFullscreen = (): boolean => {
    const doc = getDocument();
    return pendingEnter ? enteredByExam : isOwnedActive(doc);
  };

  const attachListener = (): (() => void) => {
    const doc = getDocument();
    if (!doc || typeof doc.addEventListener !== 'function') {
      return () => undefined;
    }
    const handleChange = () => {
      if (!pendingEnter && !getActiveFullscreenElement(doc)) {
        enteredByExam = false;
      }
    };
    doc.addEventListener('fullscreenchange', handleChange);
    doc.addEventListener('webkitfullscreenchange', handleChange);
    return () => {
      if (typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('fullscreenchange', handleChange);
        doc.removeEventListener('webkitfullscreenchange', handleChange);
      }
    };
  };

  return {
    enterOnGesture,
    exitIfEntered,
    didExamEnterFullscreen,
    attachListener
  };
}

export const examFullscreenController = createExamFullscreenController();
