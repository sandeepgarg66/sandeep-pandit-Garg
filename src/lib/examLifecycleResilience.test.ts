import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EXAM_READ_TIMEOUT_MS,
  DEFAULT_START_TIMEOUT_MS,
  DEFAULT_SUBMIT_TIMEOUT_MS,
  ExamApiError,
  OFFICIAL_SUBMISSION_GRACE_MS,
  classifyExamHttpError,
  executeAuthenticatedExamRequest,
  getDefaultExamRequestTimeoutMs,
  isExamMutationStillValid,
  isTransientStartRecoveryStatus,
  resolveSubmitFailureRecovery,
  shouldAutoRetryOfficialSubmitOnReconnect,
  shouldClearLocalSessionOnExamError,
  shouldFreezeExamAnswers,
  type ExamCallerUser
} from './examLifecycleResilience.ts';
import {
  clearExamSession,
  syncSessionWithServerMetadata
} from './examService.ts';
import type { ActiveExamTest } from '../types/quiz.ts';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

test('network disconnect and timeout preserve local answers, stay retryable, and avoid false finality', async () => {
  const user: ExamCallerUser = {
    uid: 'stu-1',
    getIdToken: async () => 'tok-1'
  };

  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/test-1/submit',
        method: 'POST',
        body: { answers: { q1: 'A', q2: 'E' }, questionStates: {} },
        expectedUid: 'stu-1',
        getCurrentUser: () => user,
        fetchImpl: (async () => {
          throw new TypeError('Failed to fetch');
        }) as typeof fetch,
        operation: 'submit',
        fallbackMessage: 'Fallback submit message',
        validatePayload: () => ({ ok: true })
      }),
    (err: unknown) => {
      assert.ok(err instanceof ExamApiError);
      assert.equal(err.code, 'network_error');
      assert.equal(err.status, 0);
      assert.equal(err.retryable, true);
      assert.equal(err.preserveLocalSession, true);
      assert.equal(err.reconciledFinality, 'none');
      assert.equal(shouldClearLocalSessionOnExamError(err), false);
      const recovery = resolveSubmitFailureRecovery(err, 'Fallback');
      assert.equal(recovery.preserveAnswers, true);
      assert.equal(recovery.retryable, true);
      assert.equal(recovery.shouldAttemptSubmittedReconciliation, false);
      return true;
    }
  );

  // Stalled connection triggers AbortController timeout -> 408 timeout error preserving answers
  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/test-1/submit',
        method: 'POST',
        body: { answers: { q1: 'B' }, questionStates: {} },
        expectedUid: 'stu-1',
        getCurrentUser: () => user,
        timeoutMs: 25,
        fetchImpl: ((_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const abortErr = new Error('The operation was aborted.');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          })) as typeof fetch,
        operation: 'submit',
        fallbackMessage: 'Fallback submit message',
        validatePayload: () => ({ ok: true })
      }),
    (err: unknown) => {
      assert.ok(err instanceof ExamApiError);
      assert.equal(err.code, 'timeout');
      assert.equal(err.status, 408);
      assert.equal(err.retryable, true);
      assert.equal(err.preserveLocalSession, true);
      assert.equal(shouldClearLocalSessionOnExamError(err), false);
      return true;
    }
  );
});

test('expired 401 token triggers single forced token refresh retry for same UID and fails closed with answers preserved if still 401', async () => {
  const refreshCalls: boolean[] = [];
  const seenAuthHeaders: string[] = [];
  const user: ExamCallerUser = {
    uid: 'stu-1',
    getIdToken: async (forceRefresh = false) => {
      refreshCalls.push(forceRefresh);
      return forceRefresh ? 'fresh-tok' : 'stale-tok';
    }
  };

  let callCount = 0;
  const okResult = await executeAuthenticatedExamRequest({
    url: '/api/exams/test-1/submit',
    method: 'POST',
    body: { answers: { q1: 'C' }, questionStates: {} },
    expectedUid: 'stu-1',
    getCurrentUser: () => user,
    fetchImpl: (async (_url, init) => {
      callCount += 1;
      const authHeader = (init?.headers as Record<string, string>)?.Authorization || '';
      seenAuthHeaders.push(authHeader);
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: 'Unauthorized: expired' }), { status: 401 });
      }
      return new Response(JSON.stringify({ attempt: { id: 'att-1' } }), { status: 200 });
    }) as typeof fetch,
    operation: 'submit',
    fallbackMessage: 'Fallback',
    validatePayload: data => data as { attempt: { id: string } }
  });

  assert.equal(okResult.attempt.id, 'att-1');
  assert.deepEqual(refreshCalls, [false, true]);
  assert.deepEqual(seenAuthHeaders, ['Bearer stale-tok', 'Bearer fresh-tok']);

  // When refreshed token ALSO returns 401, fail cleanly with auth_expired & preserveLocalSession=true
  let retryAttemptCount = 0;
  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/test-1/submit',
        method: 'POST',
        expectedUid: 'stu-1',
        getCurrentUser: () => user,
        fetchImpl: (async () => {
          retryAttemptCount += 1;
          return new Response(JSON.stringify({ error: 'Unauthorized: revoked' }), { status: 401 });
        }) as typeof fetch,
        operation: 'submit',
        fallbackMessage: 'Fallback',
        validatePayload: () => ({ ok: true })
      }),
    (err: unknown) => {
      assert.ok(err instanceof ExamApiError);
      assert.equal(err.code, 'auth_expired');
      assert.equal(err.status, 401);
      assert.equal(err.preserveLocalSession, true);
      assert.equal(shouldClearLocalSessionOnExamError(err), false);
      const recovery = resolveSubmitFailureRecovery(err, 'Fallback');
      assert.equal(recovery.requiresReAuth, true);
      assert.equal(recovery.preserveAnswers, true);
      return true;
    }
  );
  assert.equal(retryAttemptCount, 2); // initial + exactly one refresh retry
});

test('account switch or logout mid-request aborts stale response and blocks 401 retry under wrong UID', async () => {
  let activeUser: ExamCallerUser | null = {
    uid: 'stu-a',
    getIdToken: async () => 'tok-a'
  };

  // Switch account while /submit response is in flight -> discards response even if HTTP 200 returned
  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/test-1/submit',
        method: 'POST',
        expectedUid: 'stu-a',
        getCurrentUser: () => activeUser,
        fetchImpl: (async () => {
          activeUser = { uid: 'stu-b', getIdToken: async () => 'tok-b' };
          return new Response(JSON.stringify({ attempt: { id: 'att-a' }, reviewTest: { id: 't1' } }), {
            status: 200
          });
        }) as typeof fetch,
        operation: 'submit',
        fallbackMessage: 'Fallback',
        validatePayload: data => data
      }),
    (err: unknown) => {
      assert.ok(err instanceof ExamApiError);
      assert.equal(err.code, 'auth_mismatch');
      assert.equal(err.preserveLocalSession, true);
      return true;
    }
  );

  // Logout while 401 retry is about to happen -> aborts before issuing retry
  activeUser = { uid: 'stu-a', getIdToken: async () => 'tok-a' };
  let fetchCalls = 0;
  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/test-1/start',
        method: 'POST',
        expectedUid: 'stu-a',
        getCurrentUser: () => activeUser,
        fetchImpl: (async () => {
          fetchCalls += 1;
          activeUser = null;
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }) as typeof fetch,
        operation: 'start',
        fallbackMessage: 'Fallback',
        validatePayload: data => data
      }),
    (err: unknown) => {
      assert.ok(err instanceof ExamApiError);
      assert.equal(err.code, 'auth_required');
      assert.equal(fetchCalls, 1);
      return true;
    }
  );

  assert.equal(
    isExamMutationStillValid({
      requestAuthEpoch: 2,
      currentAuthEpoch: 2,
      requestUid: 'stu-a',
      currentAuthUid: 'stu-a',
      requestExamSessionEpoch: 5,
      currentExamSessionEpoch: 5
    }),
    true
  );
  assert.equal(
    isExamMutationStillValid({
      requestAuthEpoch: 2,
      currentAuthEpoch: 3,
      requestUid: 'stu-a',
      currentAuthUid: 'stu-a'
    }),
    false
  );
  assert.equal(
    isExamMutationStillValid({
      requestAuthEpoch: 2,
      currentAuthEpoch: 2,
      requestUid: 'stu-a',
      currentAuthUid: 'stu-b'
    }),
    false
  );
  assert.equal(
    isExamMutationStillValid({
      requestAuthEpoch: 2,
      currentAuthEpoch: 2,
      requestUid: 'stu-a',
      currentAuthUid: 'stu-a',
      requestExamSessionEpoch: 5,
      currentExamSessionEpoch: 6
    }),
    false
  );
});

test('unavailable 503 backend preserves answers, flags server unavailable, and sanitizes technical error text', () => {
  const err503 = new ExamApiError(
    classifyExamHttpError({
      status: 503,
      rawError: 'Firebase Admin SDK service account missing credentials',
      operation: 'submit'
    })
  );

  assert.equal(err503.code, 'server_unavailable');
  assert.equal(err503.retryable, true);
  assert.equal(err503.preserveLocalSession, true);
  assert.equal(shouldClearLocalSessionOnExamError(err503), false);
  assert.equal(/firebase|admin\s*sdk|credential|service.?account/i.test(err503.message), false);

  const recovery = resolveSubmitFailureRecovery(err503, 'Fallback');
  assert.equal(recovery.shouldMarkServerUnavailable, true);
  assert.equal(recovery.preserveAnswers, true);
  assert.equal(recovery.retryable, true);
  assert.equal(recovery.shouldAttemptSubmittedReconciliation, false);
});

test('409 distinguishes already-submitted reconciliation from expired-past-grace rejection without false success', () => {
  const alreadySubmitted = new ExamApiError(
    classifyExamHttpError({
      status: 409,
      rawError: "One Student = One Attempt Policy: 'Mock 1' has already been submitted.",
      operation: 'submit'
    })
  );
  assert.equal(alreadySubmitted.code, 'already_submitted');
  assert.equal(alreadySubmitted.reconciledFinality, 'submitted');
  assert.equal(shouldClearLocalSessionOnExamError(alreadySubmitted), true);

  const subRecovery = resolveSubmitFailureRecovery(alreadySubmitted, 'Fallback');
  assert.equal(subRecovery.shouldAttemptSubmittedReconciliation, true);
  assert.equal(subRecovery.retryable, false);

  const expiredGrace = new ExamApiError(
    classifyExamHttpError({
      status: 409,
      rawError: 'Examination deadline has expired. Late submissions cannot be recorded.',
      operation: 'submit'
    })
  );
  assert.equal(expiredGrace.code, 'deadline_expired');
  assert.equal(expiredGrace.reconciledFinality, 'expired');
  assert.equal(expiredGrace.retryable, false);

  const expRecovery = resolveSubmitFailureRecovery(expiredGrace, 'Fallback');
  assert.equal(expRecovery.shouldAttemptSubmittedReconciliation, false);
  assert.equal(expRecovery.retryable, false);
});

test('syncSessionWithServerMetadata restores saved A-D/E answers on matching session resume and isolates mismatched UIDs or deadlines', () => {
  const origStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const memStorage = createMemoryStorage();
  (globalThis as { localStorage?: Storage }).localStorage = memStorage;

  try {
    const testRecord: ActiveExamTest = {
      id: 'official-test-1',
      title: 'GS Paper 1',
      description: 'Polity & Economy',
      category: 'Mock Test',
      subject: 'General Studies',
      topic: 'Polity',
      durationMinutes: 60,
      totalQuestions: 3,
      maxMarks: 6,
      marksPerCorrect: 2,
      negativeMarkingEnabled: true,
      negativeMarks: 0.5,
      status: 'Published',
      createdBy: 'teacher-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      questions: [
        {
          id: 'q1',
          statement: 'Q1',
          options: { A: '1', B: '2', C: '3', D: '4' },
          subject: 'Polity',
          topic: 'Rights',
          difficulty: 'Medium',
          marks: 2
        },
        {
          id: 'q2',
          statement: 'Q2',
          options: { A: '1', B: '2', C: '3', D: '4' },
          subject: 'Polity',
          topic: 'Duties',
          difficulty: 'Easy',
          marks: 2
        },
        {
          id: 'q3',
          statement: 'Q3',
          options: { A: '1', B: '2', C: '3', D: '4' },
          subject: 'Polity',
          topic: 'Parliament',
          difficulty: 'Hard',
          marks: 2
        }
      ]
    };

    const startedAt = '2026-06-01T10:00:00.000Z';
    const deadlineMs = 1780308000000;

    // Seed local draft answers from an in-progress session before reload/disconnect
    memStorage.setItem(
      'active_session_official-test-1_stu-1',
      JSON.stringify({
        testId: 'official-test-1',
        studentId: 'stu-1',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'B', q2: 'E' },
        questionStates: {
          q1: 'answered',
          q2: 'answered_and_marked',
          q3: 'not_answered'
        },
        currentQuestionIndex: 2,
        isSubmitted: false
      })
    );

    const resumed = syncSessionWithServerMetadata(testRecord, 'stu-1', {
      sessionId: 'official-test-1_stu-1',
      testId: 'official-test-1',
      studentId: 'stu-1',
      startedAt,
      serverDeadlineMs: deadlineMs
    });

    assert.deepEqual(resumed.answers, { q1: 'B', q2: 'E' });
    assert.equal(resumed.questionStates.q2, 'answered_and_marked');
    assert.equal(resumed.currentQuestionIndex, 2);

    // Mismatched server deadline ignores stale draft
    const resetSession = syncSessionWithServerMetadata(testRecord, 'stu-1', {
      sessionId: 'official-test-1_stu-1',
      testId: 'official-test-1',
      studentId: 'stu-1',
      startedAt,
      serverDeadlineMs: deadlineMs + 60_000
    });
    assert.deepEqual(resetSession.answers, {});
    assert.equal(resetSession.currentQuestionIndex, 0);

    // Cached entry belonging to another studentId inside stu-2 key is rejected
    memStorage.setItem(
      'active_session_official-test-1_stu-2',
      JSON.stringify({
        testId: 'official-test-1',
        studentId: 'stu-1',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'A' },
        questionStates: { q1: 'answered' },
        currentQuestionIndex: 1,
        isSubmitted: false
      })
    );
    const isolated = syncSessionWithServerMetadata(testRecord, 'stu-2', {
      sessionId: 'official-test-1_stu-2',
      testId: 'official-test-1',
      studentId: 'stu-2',
      startedAt,
      serverDeadlineMs: deadlineMs
    });
    assert.deepEqual(isolated.answers, {});

    clearExamSession('official-test-1', 'stu-1');
    clearExamSession('official-test-1', 'stu-2');
    assert.equal(memStorage.getItem('active_session_official-test-1_stu-1'), null);
  } finally {
    (globalThis as { localStorage?: Storage }).localStorage = origStorage;
  }
});

test('429 rate_limited preserves answers, honors Retry-After header, and is excluded from reconnect auto-retry', async () => {
  const user: ExamCallerUser = {
    uid: 'stu-429',
    getIdToken: async () => 'tok-429'
  };

  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/test-1/submit',
        method: 'POST',
        body: { answers: { q1: 'A' }, questionStates: {} },
        expectedUid: 'stu-429',
        getCurrentUser: () => user,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: 'Too many requests' }), {
            status: 429,
            headers: { 'Retry-After': '42' }
          })) as typeof fetch,
        operation: 'submit',
        fallbackMessage: 'Fallback',
        validatePayload: () => ({ ok: true })
      }),
    (err: unknown) => {
      assert.ok(err instanceof ExamApiError);
      assert.equal(err.code, 'rate_limited');
      assert.equal(err.status, 429);
      assert.equal(err.retryable, true);
      assert.equal(err.preserveLocalSession, true);
      assert.equal(err.message.includes('42'), true);
      return true;
    }
  );
});

test('shouldFreezeExamAnswers freezes answers in flight and after official deadline without freezing active demo', () => {
  const deadlineMs = 1_000_000;

  assert.equal(
    shouldFreezeExamAnswers({
      status: 'in_progress',
      isDemo: false,
      isSubmitting: false,
      serverDeadlineMs: deadlineMs,
      nowMs: deadlineMs - 1
    }),
    false
  );
  assert.equal(
    shouldFreezeExamAnswers({
      status: 'in_progress',
      isDemo: false,
      isSubmitting: false,
      serverDeadlineMs: deadlineMs,
      nowMs: deadlineMs
    }),
    true
  );
  assert.equal(
    shouldFreezeExamAnswers({
      status: 'in_progress',
      isDemo: false,
      isSubmitting: true,
      serverDeadlineMs: deadlineMs,
      nowMs: deadlineMs - 10_000
    }),
    true
  );
  assert.equal(
    shouldFreezeExamAnswers({
      status: 'in_progress',
      isDemo: true,
      isSubmitting: false,
      serverDeadlineMs: deadlineMs,
      nowMs: deadlineMs + 5_000
    }),
    false
  );
});

test('shouldAutoRetryOfficialSubmitOnReconnect allows exactly one retry inside grace for retryable failures only', () => {
  const deadlineMs = 5_000_000;
  const base = {
    status: 'in_progress',
    isDemo: false,
    uid: 'stu-1',
    currentAuthUid: 'stu-1',
    testId: 'test-1',
    startedAt: '2026-12-26T10:00:00.000Z',
    serverDeadlineMs: deadlineMs,
    isSubmitting: false,
    examSubmitError: { code: 'timeout' as const, retryable: true, requiresReAuth: false },
    attemptedReconnectKey: null
  };

  // Never auto-submit early before deadline
  assert.equal(
    shouldAutoRetryOfficialSubmitOnReconnect({ ...base, nowMs: deadlineMs - 1 }).shouldRetry,
    false
  );

  // Inside grace window -> allowed once, returns stable attemptKey
  const first = shouldAutoRetryOfficialSubmitOnReconnect({
    ...base,
    nowMs: deadlineMs + 30_000
  });
  assert.equal(first.shouldRetry, true);
  assert.ok(first.attemptKey);

  // Repeated online events with same attemptKey -> blocked
  assert.equal(
    shouldAutoRetryOfficialSubmitOnReconnect({
      ...base,
      nowMs: deadlineMs + 40_000,
      attemptedReconnectKey: first.attemptKey
    }).shouldRetry,
    false
  );

  // Past grace window -> blocked
  assert.equal(
    shouldAutoRetryOfficialSubmitOnReconnect({
      ...base,
      nowMs: deadlineMs + OFFICIAL_SUBMISSION_GRACE_MS + 1
    }).shouldRetry,
    false
  );

  // In-flight duplicate -> blocked
  assert.equal(
    shouldAutoRetryOfficialSubmitOnReconnect({
      ...base,
      isSubmitting: true,
      nowMs: deadlineMs + 10_000
    }).shouldRetry,
    false
  );

  // Account switch -> blocked
  assert.equal(
    shouldAutoRetryOfficialSubmitOnReconnect({
      ...base,
      currentAuthUid: 'stu-2',
      nowMs: deadlineMs + 10_000
    }).shouldRetry,
    false
  );

  // Non-retryable / auth / 503 / 429 errors -> blocked
  for (const err of [
    { code: 'already_submitted' as const, retryable: false, requiresReAuth: false },
    { code: 'deadline_expired' as const, retryable: false, requiresReAuth: false },
    { code: 'auth_expired' as const, retryable: true, requiresReAuth: true },
    { code: 'server_unavailable' as const, retryable: true, requiresReAuth: false },
    { code: 'rate_limited' as const, retryable: true, requiresReAuth: false }
  ]) {
      assert.equal(
        shouldAutoRetryOfficialSubmitOnReconnect({
          ...base,
          examSubmitError: err,
          nowMs: deadlineMs + 10_000
        }).shouldRetry,
        false
      );
    }
  });

test('Phase 50: default request budgets and strict transient /start recovery allowlist', () => {
  assert.equal(getDefaultExamRequestTimeoutMs('start'), DEFAULT_START_TIMEOUT_MS);
  assert.equal(DEFAULT_START_TIMEOUT_MS, 20_000);
  assert.equal(getDefaultExamRequestTimeoutMs('submit'), DEFAULT_SUBMIT_TIMEOUT_MS);
  assert.equal(DEFAULT_SUBMIT_TIMEOUT_MS, 20_000);
  assert.equal(getDefaultExamRequestTimeoutMs('review'), DEFAULT_EXAM_READ_TIMEOUT_MS);
  assert.equal(getDefaultExamRequestTimeoutMs('scorecard'), DEFAULT_EXAM_READ_TIMEOUT_MS);
  assert.equal(getDefaultExamRequestTimeoutMs('standing'), DEFAULT_EXAM_READ_TIMEOUT_MS);

  for (const okRetry of [0, 408, 503]) {
    assert.equal(isTransientStartRecoveryStatus(okRetry), true);
  }
  for (const blocked of [400, 401, 403, 404, 409, 413, 422, 429, 500, 502]) {
    assert.equal(isTransientStartRecoveryStatus(blocked), false);
  }
});

test('Phase 50: slow first /start timeout recovers exact same session with original deadline without duplicate attempt', async () => {
  const user: ExamCallerUser = {
    uid: 'stu-slow-1',
    getIdToken: async () => 'tok-slow-1'
  };
  const committedSession = {
    sessionId: 'official-1_stu-slow-1',
    testId: 'official-1',
    studentId: 'stu-slow-1',
    startedAt: '2026-12-29T09:00:00.000Z',
    serverDeadlineMs: 1_800_000_000_000
  };
  let calls = 0;
  let serverCreates = 0;
  let serverSession: typeof committedSession | null = null;
  const sleeps: number[] = [];

  const result = await executeAuthenticatedExamRequest({
    url: '/api/exams/official-1/start',
    method: 'POST',
    expectedUid: 'stu-slow-1',
    getCurrentUser: () => user,
    timeoutMs: 25,
    retryDelayMs: 10,
    maxRecoveryTotalMs: 5_000,
    sleepFn: async ms => {
      sleeps.push(ms);
    },
    fetchImpl: ((_url, init) => {
      calls += 1;
      if (calls === 1) {
        // Simulate server committing the deterministic session right as client hits timeout abort
        serverCreates += 1;
        serverSession = committedSession;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      }
      // Recovery call hits idempotent /start and receives the exact same committed session verbatim
      return Promise.resolve(
        new Response(JSON.stringify({ test: { id: 'official-1' }, session: serverSession }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );
    }) as typeof fetch,
    operation: 'start',
    fallbackMessage: 'Start failed',
    validatePayload: raw => raw as { test: { id: string }; session: typeof committedSession }
  });

  assert.equal(calls, 2);
  assert.equal(serverCreates, 1);
  assert.deepEqual(sleeps, [10]);
  assert.deepEqual(result.session, committedSession);
});

test('Phase 50: transient 503 and network error on /start recover once; repeated failure stops after 2 calls', async () => {
  const user: ExamCallerUser = {
    uid: 'stu-503',
    getIdToken: async () => 'tok-503'
  };
  const session = {
    sessionId: 't1_stu-503',
    testId: 't1',
    studentId: 'stu-503',
    startedAt: '2026-12-29T09:00:00.000Z',
    serverDeadlineMs: 1_800_000_000_000
  };

  // 503 -> 200 recovers on single retry
  let calls503 = 0;
  const okAfter503 = await executeAuthenticatedExamRequest({
    url: '/api/exams/t1/start',
    method: 'POST',
    expectedUid: 'stu-503',
    getCurrentUser: () => user,
    retryDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: (async () => {
      calls503 += 1;
      if (calls503 === 1) {
        return new Response(JSON.stringify({ error: 'Temporarily busy' }), { status: 503 });
      }
      return new Response(JSON.stringify({ test: { id: 't1' }, session }), { status: 200 });
    }) as typeof fetch,
    operation: 'start',
    fallbackMessage: 'Start failed',
    validatePayload: raw => raw as { session: typeof session }
  });
  assert.equal(calls503, 2);
  assert.deepEqual(okAfter503.session, session);

  // Network drop -> 200 recovers on single retry
  let callsNet = 0;
  const okAfterNet = await executeAuthenticatedExamRequest({
    url: '/api/exams/t1/start',
    method: 'POST',
    expectedUid: 'stu-503',
    getCurrentUser: () => user,
    retryDelayMs: 0,
    sleepFn: async () => {},
    fetchImpl: (async () => {
      callsNet += 1;
      if (callsNet === 1) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(JSON.stringify({ test: { id: 't1' }, session }), { status: 200 });
    }) as typeof fetch,
    operation: 'start',
    fallbackMessage: 'Start failed',
    validatePayload: raw => raw as { session: typeof session }
  });
  assert.equal(callsNet, 2);
  assert.deepEqual(okAfterNet.session, session);

  // Repeated 503 stops after exactly 2 total calls (even if caller asks for maxStartRetries: 5)
  let callsRepeated = 0;
  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/t1/start',
        method: 'POST',
        expectedUid: 'stu-503',
        getCurrentUser: () => user,
        maxStartRetries: 5,
        retryDelayMs: 0,
        sleepFn: async () => {},
        fetchImpl: (async () => {
          callsRepeated += 1;
          return new Response(JSON.stringify({ error: 'Service unavailable' }), { status: 503 });
        }) as typeof fetch,
        operation: 'start',
        fallbackMessage: 'Start failed',
        validatePayload: raw => raw
      }),
    (err: unknown) => {
      assert.ok(err instanceof ExamApiError);
      assert.equal(err.code, 'server_unavailable');
      assert.equal(err.retryable, true);
      assert.equal(err.preserveLocalSession, true);
      return true;
    }
  );
  assert.equal(callsRepeated, 2);
});

test('Phase 50: exhausted recovery budget prevents extra /start retry and non-retryable statuses fail immediately', async () => {
  const user: ExamCallerUser = {
    uid: 'stu-budget',
    getIdToken: async () => 'tok-budget'
  };

  // Wall-clock budget exhausted -> no retry
  let budgetCalls = 0;
  let fakeNow = 1_000;
  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/t1/start',
        method: 'POST',
        expectedUid: 'stu-budget',
        getCurrentUser: () => user,
        retryDelayMs: 500,
        maxRecoveryTotalMs: 1_000,
        nowFn: () => fakeNow,
        sleepFn: async () => {},
        fetchImpl: (async () => {
          budgetCalls += 1;
          fakeNow += 800; // 800 + 500 >= 1000 budget
          return new Response(JSON.stringify({ error: 'Busy' }), { status: 503 });
        }) as typeof fetch,
        operation: 'start',
        fallbackMessage: 'Start failed',
        validatePayload: raw => raw
      }),
    (err: unknown) => err instanceof ExamApiError && err.code === 'server_unavailable'
  );
  assert.equal(budgetCalls, 1);

  // Non-retryable /start errors NEVER retry
  for (const status of [400, 403, 404, 409, 429, 500]) {
    let calls = 0;
    await assert.rejects(() =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/t1/start',
        method: 'POST',
        expectedUid: 'stu-budget',
        getCurrentUser: () => user,
        retryDelayMs: 0,
        sleepFn: async () => {},
        fetchImpl: (async () => {
          calls += 1;
          return new Response(JSON.stringify({ error: `HTTP ${status}` }), { status });
        }) as typeof fetch,
        operation: 'start',
        fallbackMessage: 'Start failed',
        validatePayload: raw => raw
      })
    );
    assert.equal(calls, 1, `Expected zero retry for /start status ${status}`);
  }
});

test('Phase 50: /submit NEVER blindly retries on timeout, network error, or 503', async () => {
  const user: ExamCallerUser = {
    uid: 'stu-no-blind-submit',
    getIdToken: async () => 'tok-sub'
  };

  for (const kind of ['timeout', 'network', '503'] as const) {
    let calls = 0;
    await assert.rejects(() =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/t1/submit',
        method: 'POST',
        body: { answers: { q1: 'A' }, questionStates: { q1: 'answered' } },
        expectedUid: 'stu-no-blind-submit',
        getCurrentUser: () => user,
        maxStartRetries: 1, // ignored for submit
        timeoutMs: 25,
        retryDelayMs: 0,
        sleepFn: async () => {},
        fetchImpl: ((_url, init) => {
          calls += 1;
          if (kind === 'network') {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          if (kind === '503') {
            return Promise.resolve(new Response(JSON.stringify({ error: 'Unavailable' }), { status: 503 }));
          }
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const abortErr = new Error('The operation was aborted.');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          });
        }) as typeof fetch,
        operation: 'submit',
        fallbackMessage: 'Submit failed',
        validatePayload: raw => raw
      })
    );
    assert.equal(calls, 1, `Expected zero blind retry for /submit on ${kind}`);
  }
});

test('Phase 50: account switch or logout during /start recovery delay aborts before sending second request', async () => {
  let activeUser: ExamCallerUser | null = {
    uid: 'stu-a',
    getIdToken: async () => 'tok-a'
  };
  let calls = 0;

  await assert.rejects(
    () =>
      executeAuthenticatedExamRequest({
        url: '/api/exams/t1/start',
        method: 'POST',
        expectedUid: 'stu-a',
        getCurrentUser: () => activeUser,
        retryDelayMs: 10,
        sleepFn: async () => {
          // Account changes while waiting to recover
          activeUser = { uid: 'stu-b', getIdToken: async () => 'tok-b' };
        },
        fetchImpl: (async () => {
          calls += 1;
          return new Response(JSON.stringify({ error: 'Busy' }), { status: 503 });
        }) as typeof fetch,
        operation: 'start',
        fallbackMessage: 'Start failed',
        validatePayload: raw => raw
      }),
    (err: unknown) => err instanceof ExamApiError && err.code === 'auth_mismatch'
  );
  assert.equal(calls, 1);
});

