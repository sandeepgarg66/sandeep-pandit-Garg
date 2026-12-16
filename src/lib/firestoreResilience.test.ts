import test from 'node:test';
import assert from 'node:assert/strict';
import type { Test } from '../types/quiz';
import {
  fetchQueryWithCacheFallback,
  fetchQueryWithCacheFallbackWithMeta,
  getFirestoreInitSettings,
  isFirestorePermissionOrAuthError,
  isFirestoreUnavailableError
} from './firestoreResilience';

test('getFirestoreInitSettings enables forced long polling only in browser environments', () => {
  assert.deepEqual(getFirestoreInitSettings(true), { experimentalForceLongPolling: true });
  assert.deepEqual(getFirestoreInitSettings(false), {});
});

test('isFirestoreUnavailableError detects offline/unavailable errors and rejects permission/auth errors', () => {
  assert.equal(
    isFirestoreUnavailableError({
      code: 'unavailable',
      message:
        'Failed to get documents from server. (However, these documents may exist in the local cache. Run again without setting source to "server" to retrieve the cached documents.)'
    }),
    true
  );
  assert.equal(
    isFirestoreUnavailableError(new Error('Failed to get document because the client is offline.')),
    true
  );
  assert.equal(
    isFirestoreUnavailableError(new Error('Could not reach Cloud Firestore backend. Backend didn\'t respond within 10 seconds.')),
    true
  );
  assert.equal(
    isFirestoreUnavailableError({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }),
    false
  );
  assert.equal(
    isFirestoreUnavailableError({
      code: 'permission-denied',
      message: 'Missing or insufficient permissions while client is offline.'
    }),
    false
  );
  assert.equal(
    isFirestoreUnavailableError({ code: 'unauthenticated', message: 'User token expired while unavailable.' }),
    false
  );
  assert.equal(
    isFirestoreUnavailableError('permission-denied: Missing or insufficient permissions'),
    false
  );
  assert.equal(isFirestorePermissionOrAuthError({ code: 'permission-denied', message: 'denied' }), true);
  assert.equal(isFirestorePermissionOrAuthError({ code: 'unauthenticated', message: 'sign in' }), true);
  assert.equal(isFirestorePermissionOrAuthError({ code: 'auth/invalid-user-token' }), true);
  assert.equal(isFirestorePermissionOrAuthError({ code: 'unavailable', message: 'offline' }), false);
  assert.equal(isFirestoreUnavailableError(null), false);
});

interface MockSnap {
  empty: boolean;
  items: string[];
  metadata?: { fromCache?: boolean };
}

test('fetchQueryWithCacheFallback returns server snapshot when online, including legitimate empty collections', async () => {
  let cacheCalled = false;
  const emptyServerSnap: MockSnap = { empty: true, items: [], metadata: { fromCache: false } };
  const result = await fetchQueryWithCacheFallbackWithMeta<MockSnap>(
    async () => emptyServerSnap,
    async () => {
      cacheCalled = true;
      return { empty: false, items: ['stale'] };
    }
  );
  assert.equal(result.snapshot, emptyServerSnap);
  assert.equal(result.fromCache, false);
  assert.equal(cacheCalled, false);
});

test('fetchQueryWithCacheFallback falls back to non-empty cache when server read fails offline and flags fromCache=true', async () => {
  const cachedSnap: MockSnap = { empty: false, items: ['cached-test'], metadata: { fromCache: true } };
  const result = await fetchQueryWithCacheFallbackWithMeta<MockSnap>(
    async () => {
      const err = new Error(
        'Failed to get documents from server. (However, these documents may exist in the local cache.)'
      ) as Error & { code: string };
      err.code = 'unavailable';
      throw err;
    },
    async () => cachedSnap
  );
  assert.equal(result.snapshot, cachedSnap);
  assert.equal(result.fromCache, true);

  const direct = await fetchQueryWithCacheFallback<MockSnap>(
    async () => {
      throw Object.assign(new Error('Failed to get documents from server.'), { code: 'unavailable' });
    },
    async () => cachedSnap
  );
  assert.equal(direct, cachedSnap);
});

test('fetchQueryWithCacheFallback rethrows offline error when cache is empty so unavailable state is preserved', async () => {
  const serverErr = Object.assign(new Error('Failed to get documents from server.'), {
    code: 'unavailable'
  });
  await assert.rejects(
    () =>
      fetchQueryWithCacheFallback<MockSnap>(
        async () => {
          throw serverErr;
        },
        async () => ({ empty: true, items: [] })
      ),
    (err: unknown) => err === serverErr
  );
});

test('fetchQueryWithCacheFallback does not mask permission-denied or unauthenticated errors with cache', async () => {
  let cacheCalled = false;
  const permErr = Object.assign(new Error('Missing or insufficient permissions.'), {
    code: 'permission-denied'
  });
  await assert.rejects(
    () =>
      fetchQueryWithCacheFallback<MockSnap>(
        async () => {
          throw permErr;
        },
        async () => {
          cacheCalled = true;
          return { empty: false, items: ['cached'] };
        }
      ),
    (err: unknown) => err === permErr
  );
  assert.equal(cacheCalled, false);

  const authErr = Object.assign(new Error('User is unauthenticated.'), {
    code: 'unauthenticated'
  });
  await assert.rejects(
    () =>
      fetchQueryWithCacheFallbackWithMeta<MockSnap>(
        async () => {
          throw authErr;
        },
        async () => {
          cacheCalled = true;
          return { empty: false, items: ['cached'] };
        }
      ),
    (err: unknown) => err === authErr
  );
  assert.equal(cacheCalled, false);
});

test('sanitizeRetainedPublicTests drops unpublished or non-migrated cached exams and strips stray inline answer keys', async () => {
  const { sanitizeRetainedPublicTests } = await import('./firestoreResilience');
  const makeTest = (id: string, status: Test['status'], hasPrivateAnswerKeys: boolean, includeSecret = true): Test => ({
    id,
    title: `Test ${id}`,
    description: 'Desc',
    category: 'Mock Test',
    subject: 'Polity',
    topic: 'Constitution',
    durationMinutes: 60,
    totalQuestions: 1,
    maxMarks: 2,
    marksPerCorrect: 2,
    negativeMarkingEnabled: false,
    negativeMarks: 0,
    status,
    hasPrivateAnswerKeys,
    createdBy: 'teacher-1',
    createdAt: '2026-12-01T00:00:00.000Z',
    questions: [
      {
        id: `q-${id}-1`,
        statement: 'Sample?',
        options: { A: '1', B: '2', C: '3', D: '4' },
        ...(includeSecret ? { correctAnswer: 'B' as const, explanation: 'Secret rationale!' } : { correctAnswer: 'A' as const, explanation: '' }),
        subject: 'Polity',
        topic: 'Constitution',
        difficulty: 'Medium',
        marks: 2,
        createdBy: 'teacher-1'
      }
    ]
  });

  const mixed: Test[] = [
    makeTest('draft-secret', 'Draft', true),
    makeTest('pending-secret', 'Pending Approval', true),
    makeTest('rejected-secret', 'Rejected', true),
    makeTest('legacy-published', 'Published', false),
    makeTest('valid-published', 'Published', true)
  ];

  const safe = sanitizeRetainedPublicTests(mixed);
  assert.equal(safe.length, 1);
  assert.equal(safe[0].id, 'valid-published');
  const serialized = JSON.stringify(safe[0].questions);
  assert.equal(serialized.includes('correctAnswer'), false);
  assert.equal(serialized.includes('explanation'), false);
  assert.equal(serialized.includes('Secret rationale'), false);
});

test('canAccessPrivateEducatorState & resolveCatalogLoadFailure fail closed on role downgrade, suspension, logout, and permission errors', async () => {
  const {
    canAccessPrivateEducatorState,
    createIdleActiveExamState,
    resolveCatalogLoadFailure
  } = await import('./firestoreResilience');

  // Role & suspension isolation
  assert.equal(
    canAccessPrivateEducatorState({ verifiedRole: 'admin', accountStatus: 'Active', teacherStatus: null, uid: 'a1' }),
    true
  );
  assert.equal(
    canAccessPrivateEducatorState({ verifiedRole: 'admin', accountStatus: 'Suspended', teacherStatus: null, uid: 'a1' }),
    false
  );
  assert.equal(
    canAccessPrivateEducatorState({ verifiedRole: 'teacher', accountStatus: 'Active', teacherStatus: 'Approved', uid: 't1' }),
    true
  );
  assert.equal(
    canAccessPrivateEducatorState({ verifiedRole: 'teacher', accountStatus: 'Active', teacherStatus: 'Pending', uid: 't1' }),
    false
  );
  assert.equal(
    canAccessPrivateEducatorState({ verifiedRole: 'teacher', accountStatus: 'Active', teacherStatus: 'Suspended', uid: 't1' }),
    false
  );
  assert.equal(
    canAccessPrivateEducatorState({ verifiedRole: 'student', accountStatus: 'Active', teacherStatus: 'Approved', uid: 's1' }),
    false
  );
  assert.equal(
    canAccessPrivateEducatorState({ verifiedRole: null, accountStatus: null, teacherStatus: null, uid: null }),
    false
  );

  // Idle exam state clears prior user's review answers and deadline
  const idle = createIdleActiveExamState();
  assert.equal(idle.test, null);
  assert.equal(idle.status, 'idle');
  assert.deepEqual(idle.answers, {});
  assert.equal(idle.lastAttemptResult, null);

  const cachedMixedTests = [
    {
      id: 't-draft',
      title: 'Private Draft',
      description: '',
      category: 'Mock Test',
      subject: 'History',
      topic: 'Ancient',
      durationMinutes: 30,
      totalQuestions: 0,
      maxMarks: 10,
      marksPerCorrect: 2,
      negativeMarkingEnabled: false,
      negativeMarks: 0,
      status: 'Draft' as const,
      hasPrivateAnswerKeys: true,
      createdBy: 'teacher-1',
      createdAt: '2026-12-01T00:00:00.000Z',
      questions: []
    },
    {
      id: 't-pub',
      title: 'Public Test',
      description: '',
      category: 'Mock Test',
      subject: 'History',
      topic: 'Modern',
      durationMinutes: 30,
      totalQuestions: 1,
      maxMarks: 2,
      marksPerCorrect: 2,
      negativeMarkingEnabled: false,
      negativeMarks: 0,
      status: 'Published' as const,
      hasPrivateAnswerKeys: true,
      createdBy: 'teacher-1',
      createdAt: '2026-12-01T00:00:00.000Z',
      questions: [
        {
          id: 'q-pub-1',
          statement: 'Who founded the Indian National Congress?',
          options: { A: 'A. O. Hume', B: 'W. C. Bonnerjee', C: 'Dadabhai Naoroji', D: 'Gokhale' },
          correctAnswer: 'A',
          explanation: 'A. O. Hume founded it in 1885.',
          subject: 'History',
          topic: 'Modern',
          difficulty: 'Easy',
          marks: 2
        }
      ]
    },
    {
      id: 't-pub-zero',
      title: 'Zero Question Legacy Public Test',
      description: '',
      category: 'Mock Test',
      subject: 'History',
      topic: 'Modern',
      durationMinutes: 30,
      totalQuestions: 0,
      maxMarks: 0,
      marksPerCorrect: 2,
      negativeMarkingEnabled: false,
      negativeMarks: 0,
      status: 'Published' as const,
      hasPrivateAnswerKeys: true,
      createdBy: 'teacher-1',
      createdAt: '2026-12-01T00:00:00.000Z',
      questions: []
    }
  ] satisfies Test[];

  // Permission denied MUST wipe all tests & cache flag (never show cached private docs or offline copy)
  const permFailure = resolveCatalogLoadFailure({
    error: Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }),
    existingTests: cachedMixedTests
  });
  assert.equal(permFailure.errorType, 'permission_or_auth');
  assert.deepEqual(permFailure.tests, []);
  assert.equal(permFailure.isCatalogFromCache, false);
  assert.match(permFailure.errorMessage, /permission|session expired/i);

  // Unavailable/offline strips Draft/unpublished and 0-question/broken docs, preserving only eligible Published + migrated
  const offlineFailure = resolveCatalogLoadFailure({
    error: Object.assign(new Error('Failed to get documents from server.'), { code: 'unavailable' }),
    existingTests: cachedMixedTests
  });
  assert.equal(offlineFailure.errorType, 'unavailable');
  assert.deepEqual(offlineFailure.tests.map(t => t.id), ['t-pub']);
  assert.equal(offlineFailure.isCatalogFromCache, true);
});

