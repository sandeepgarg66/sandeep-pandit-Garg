import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ExamApiError,
  OFFICIAL_SUBMISSION_GRACE_MS,
  classifyExamHttpError,
  executeAuthenticatedExamRequest,
  isExamMutationStillValid,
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
