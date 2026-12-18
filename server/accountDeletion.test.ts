import test from 'node:test';
import assert from 'node:assert/strict';
import type { App } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AdminSdkRoleStore,
  VerifiedTokenFirestoreRestStore,
  type RoleStoreAdapter,
  type VerifiedCallerToken
} from './firebaseAdmin.ts';
import { RoleServiceHttpError, executeDeleteUserAccount } from './roleService.ts';
import { createApiApp } from './apiApp.ts';
import type { AdminAuditLog, UserAccount } from '../src/types/quiz.ts';

function makeSeedUsers(): UserAccount[] {
  const now = '2026-01-01T00:00:00.000Z';
  return [
    {
      uid: 'admin-1',
      id: 'admin-1',
      name: 'Main Admin',
      displayName: 'Main Admin',
      email: 'admin@example.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved',
      createdAt: now,
      updatedAt: now
    },
    {
      uid: 'owner-1',
      id: 'owner-1',
      name: 'Platform Owner',
      displayName: 'Platform Owner',
      email: 'sandeepgarg6375494692@gmail.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: now,
      updatedAt: now
    },
    {
      uid: 'student-1',
      id: 'student-1',
      name: 'Student One',
      displayName: 'Student One',
      email: 'student1@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None',
      createdAt: now,
      updatedAt: now
    }
  ];
}

const adminCallerToken: VerifiedCallerToken = {
  uid: 'admin-1',
  email: 'admin@example.com',
  emailVerified: true,
  name: 'Main Admin',
  claims: {}
};

const studentCallerToken: VerifiedCallerToken = {
  uid: 'student-1',
  email: 'student1@example.com',
  emailVerified: true,
  name: 'Student One',
  claims: {}
};

function makeAuditLog(targetUid = 'student-1'): AdminAuditLog {
  return {
    id: `log-del-${targetUid}`,
    timestamp: '2026-01-01T00:00:00.000Z',
    actor: 'Main Admin (Admin)',
    actorRole: 'Admin',
    action: 'Permanently Removed User Account (Tests & Attempts Retained)',
    target: `student1@example.com (${targetUid})`,
    status: 'Warning',
    ipAddress: '127.0.0.1',
    targetUserUid: targetUid,
    previousRole: 'student',
    newRole: 'deleted',
    actionPerformed: 'Delete User Account',
    adminUid: 'admin-1',
    reason: 'Cleanup',
    category: 'account_status'
  };
}

function toRestUserDoc(user: UserAccount) {
  return {
    name: `projects/demo-test/databases/(default)/documents/users/${user.uid}`,
    fields: {
      uid: { stringValue: user.uid },
      id: { stringValue: user.id },
      name: { stringValue: user.name },
      displayName: { stringValue: user.displayName || user.name },
      email: { stringValue: user.email },
      role: { stringValue: user.role },
      accountStatus: { stringValue: user.accountStatus },
      teacherApprovalStatus: { stringValue: user.teacherApprovalStatus },
      createdAt: { stringValue: user.createdAt },
      updatedAt: { stringValue: user.updatedAt }
    }
  };
}

function createMockFirestore(events: string[], commitError?: Error) {
  const deletedPaths: string[] = [];
  const auditWrites: Array<{ path: string; data: Record<string, unknown> }> = [];
  let commitCalls = 0;

  const db = {
    collection(collectionName: string) {
      return {
        doc(docId: string) {
          return { path: `${collectionName}/${docId}` };
        }
      };
    },
    batch() {
      const pendingDeletes: string[] = [];
      const pendingSets: Array<{ path: string; data: Record<string, unknown> }> = [];
      return {
        delete(ref: { path: string }) {
          pendingDeletes.push(ref.path);
        },
        set(ref: { path: string }, data: Record<string, unknown>) {
          pendingSets.push({ path: ref.path, data });
        },
        async commit() {
          events.push('firestore.batch.commit');
          commitCalls += 1;
          if (commitError) {
            throw commitError;
          }
          deletedPaths.push(...pendingDeletes);
          auditWrites.push(...pendingSets);
        }
      };
    }
  } as unknown as Firestore;

  return {
    db,
    deletedPaths,
    auditWrites,
    getCommitCalls: () => commitCalls
  };
}

function createStubRestFetch(users: UserAccount[]) {
  const requests: Array<{ method: string; url: string }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url });

    if (method === 'GET' && url.includes('/users?')) {
      return new Response(JSON.stringify({ documents: users.map(toRestUserDoc) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    const singleMatch = url.match(/\/users\/([^/?]+)$/);
    if (method === 'GET' && singleMatch) {
      const uid = decodeURIComponent(singleMatch[1]);
      const found = users.find(u => u.uid === uid);
      if (!found) {
        return new Response('NOT_FOUND', { status: 404 });
      }
      return new Response(JSON.stringify(toRestUserDoc(found)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    throw new Error(`Unexpected REST write/request: ${method} ${url}`);
  };
  return { mockFetch, requests };
}

async function withMockedFetch<T>(mockFetch: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('VerifiedTokenFirestoreRestStore removes deleteAccountData and makes zero REST delete/commit requests', async () => {
  const users = makeSeedUsers();
  const store = new VerifiedTokenFirestoreRestStore('mock-id-token', {
    projectId: 'demo-test',
    firestoreDatabaseId: '(default)'
  });

  assert.equal('deleteAccountData' in store, false);
  assert.equal((store as RoleStoreAdapter).deleteAccountData, undefined);

  const { mockFetch, requests } = createStubRestFetch(users);
  await withMockedFetch(mockFetch, async () => {
    // Valid authorized deletion must fail closed with 503 and zero REST mutations
    await assert.rejects(
      () =>
        executeDeleteUserAccount({
          callerToken: adminCallerToken,
          store,
          body: { targetUid: 'student-1', confirmDelete: true, reason: 'Cleanup' }
        }),
      (err: unknown) =>
        err instanceof RoleServiceHttpError &&
        err.status === 503 &&
        err.message.toLowerCase().includes('no account data was deleted')
    );

    // Normal caller authorization and validation still run before 503
    await assert.rejects(
      () =>
        executeDeleteUserAccount({
          callerToken: studentCallerToken,
          store,
          body: { targetUid: 'student-1', confirmDelete: true }
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
    );

    await assert.rejects(
      () =>
        executeDeleteUserAccount({
          callerToken: adminCallerToken,
          store,
          body: { targetUid: 'student-1', confirmDelete: false }
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 400
    );

    await assert.rejects(
      () =>
        executeDeleteUserAccount({
          callerToken: adminCallerToken,
          store,
          body: { targetUid: 'admin-1', confirmDelete: true }
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
    );

    await assert.rejects(
      () =>
        executeDeleteUserAccount({
          callerToken: adminCallerToken,
          store,
          body: { targetUid: 'missing-uid', confirmDelete: true }
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 404
    );

    await assert.rejects(
      () =>
        executeDeleteUserAccount({
          callerToken: adminCallerToken,
          store,
          body: { targetUid: 'owner-1', confirmDelete: true }
        }),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
    );

    // Last active admin protection when only one active admin exists in users collection
    const singleAdminUsers = makeSeedUsers().filter(u => u.uid !== 'owner-1');
    const lastAdminMock = createStubRestFetch(singleAdminUsers);
    await withMockedFetch(lastAdminMock.mockFetch, async () => {
      const ownerCallerNotInDirectory: VerifiedCallerToken = {
        uid: 'owner-1',
        email: 'sandeepgarg6375494692@gmail.com',
        emailVerified: true,
        name: 'Platform Owner',
        claims: {}
      };
      await assert.rejects(
        () =>
          executeDeleteUserAccount({
            callerToken: ownerCallerNotInDirectory,
            store,
            body: { targetUid: 'admin-1', confirmDelete: true }
          }),
        (err: unknown) => err instanceof RoleServiceHttpError && err.status === 409
      );
      assert.ok(lastAdminMock.requests.every(r => r.method === 'GET'));
    });
  });

  assert.ok(requests.length > 0);
  assert.ok(requests.every(r => r.method === 'GET'));
  assert.ok(requests.every(r => !r.url.includes(':commit')));
});

test('executeDeleteUserAccount returns 503 when deleteAccountData returns false and sanitizes raw thrown errors', async () => {
  const users = makeSeedUsers();
  const baseStore = {
    mode: 'admin_sdk' as const,
    customClaimsSupported: true,
    async getUser(uid: string) {
      return users.find(u => u.uid === uid) || null;
    },
    async listAllUsers() {
      return users;
    },
    async getTeacherProfile() {
      return null;
    },
    async setCustomClaims() {
      return true;
    },
    async commitChanges() {}
  };

  const returnsFalseStore: RoleStoreAdapter = {
    ...baseStore,
    async deleteAccountData() {
      return false;
    }
  };
  await assert.rejects(
    () =>
      executeDeleteUserAccount({
        callerToken: adminCallerToken,
        store: returnsFalseStore,
        body: { targetUid: 'student-1', confirmDelete: true }
      }),
    (err: unknown) =>
      err instanceof RoleServiceHttpError &&
      err.status === 503 &&
      err.message.toLowerCase().includes('no account data was deleted')
  );

  const rawThrowStore: RoleStoreAdapter = {
    ...baseStore,
    async deleteAccountData() {
      throw new Error('SECRET_INTERNAL_STACK_TOKEN_123');
    }
  };
  await assert.rejects(
    () =>
      executeDeleteUserAccount({
        callerToken: adminCallerToken,
        store: rawThrowStore,
        body: { targetUid: 'student-1', confirmDelete: true }
      }),
    (err: unknown) =>
      err instanceof RoleServiceHttpError &&
      err.status === 500 &&
      !err.message.includes('SECRET_INTERNAL_STACK_TOKEN_123')
  );
});

test('AdminSdkRoleStore deletes Auth BEFORE Firestore profiles and writes audit log only after Auth succeeds', async () => {
  const events: string[] = [];
  const mockFs = createMockFirestore(events);
  const store = new AdminSdkRoleStore({} as App, mockFs.db, async () => ({
    setCustomUserClaims: async () => {},
    revokeRefreshTokens: async () => {},
    listUsers: async () => ({ users: [] }),
    deleteUser: async (uid: string) => {
      events.push(`auth.deleteUser:${uid}`);
    }
  }));

  const ok = await store.deleteAccountData('student-1', makeAuditLog('student-1'));
  assert.equal(ok, true);
  assert.deepEqual(events, ['auth.deleteUser:student-1', 'firestore.batch.commit']);
  assert.deepEqual(mockFs.deletedPaths, [
    'users/student-1',
    'teacherProfiles/student-1',
    'studentProfiles/student-1'
  ]);
  assert.equal(mockFs.auditWrites.length, 1);
  assert.equal(mockFs.auditWrites[0].path, 'auditLogs/log-del-student-1');
});

test('AdminSdkRoleStore treats ONLY exact code auth/user-not-found as idempotent', async () => {
  // Exact auth/user-not-found -> proceeds to delete Firestore docs + audit log
  const okEvents: string[] = [];
  const okFs = createMockFirestore(okEvents);
  const idempotentStore = new AdminSdkRoleStore({} as App, okFs.db, async () => ({
    setCustomUserClaims: async () => {},
    revokeRefreshTokens: async () => {},
    listUsers: async () => ({ users: [] }),
    deleteUser: async () => {
      okEvents.push('auth.deleteUser:not-found');
      const err = new Error('User not found') as Error & { code: string };
      err.code = 'auth/user-not-found';
      throw err;
    }
  }));

  const result = await idempotentStore.deleteAccountData('student-1', makeAuditLog('student-1'));
  assert.equal(result, true);
  assert.deepEqual(okEvents, ['auth.deleteUser:not-found', 'firestore.batch.commit']);
  assert.equal(okFs.deletedPaths.length, 3);
  assert.equal(okFs.auditWrites.length, 1);

  // Error message mentioning auth/user-not-found WITHOUT exact .code -> MUST fail closed
  const badEvents: string[] = [];
  const badFs = createMockFirestore(badEvents);
  const nonExactStore = new AdminSdkRoleStore({} as App, badFs.db, async () => ({
    setCustomUserClaims: async () => {},
    revokeRefreshTokens: async () => {},
    listUsers: async () => ({ users: [] }),
    deleteUser: async () => {
      badEvents.push('auth.deleteUser:message-only');
      throw new Error('auth/user-not-found');
    }
  }));

  await assert.rejects(
    () => nonExactStore.deleteAccountData('student-1', makeAuditLog('student-1')),
    (err: unknown) =>
      err instanceof Error &&
      'status' in err &&
      (err as { status: number }).status === 502 &&
      err.message.toLowerCase().includes('no firestore profile data was deleted')
  );
  assert.equal(badFs.getCommitCalls(), 0);
  assert.equal(badFs.deletedPaths.length, 0);
  assert.equal(badFs.auditWrites.length, 0);
});

test('AdminSdkRoleStore never deletes Firestore or writes audit on Auth init/permission/provider failures and hides raw details', async () => {
  // Auth initialization fails
  const initFs = createMockFirestore([]);
  const initFailStore = new AdminSdkRoleStore({} as App, initFs.db, async () => {
    throw new Error('RAW_INIT_CREDENTIAL_DETAIL');
  });
  await assert.rejects(
    () => initFailStore.deleteAccountData('student-1', makeAuditLog('student-1')),
    (err: unknown) =>
      err instanceof Error &&
      (err as { status?: number }).status === 503 &&
      !err.message.includes('RAW_INIT_CREDENTIAL_DETAIL')
  );
  assert.equal(initFs.getCommitCalls(), 0);

  // Auth insufficient-permission
  const permFs = createMockFirestore([]);
  const permFailStore = new AdminSdkRoleStore({} as App, permFs.db, async () => ({
    setCustomUserClaims: async () => {},
    revokeRefreshTokens: async () => {},
    listUsers: async () => ({ users: [] }),
    deleteUser: async () => {
      const err = new Error('RAW_IAM_PROJECT_SECRET') as Error & { code: string };
      err.code = 'auth/insufficient-permission';
      throw err;
    }
  }));
  await assert.rejects(
    () => permFailStore.deleteAccountData('student-1', makeAuditLog('student-1')),
    (err: unknown) =>
      err instanceof Error &&
      (err as { status?: number }).status === 503 &&
      !err.message.includes('RAW_IAM_PROJECT_SECRET')
  );
  assert.equal(permFs.getCommitCalls(), 0);

  // Generic Auth failure
  const authFs = createMockFirestore([]);
  const authFailStore = new AdminSdkRoleStore({} as App, authFs.db, async () => ({
    setCustomUserClaims: async () => {},
    revokeRefreshTokens: async () => {},
    listUsers: async () => ({ users: [] }),
    deleteUser: async () => {
      const err = new Error('RAW_IDENTITY_TOOLKIT_TRACE') as Error & { code: string };
      err.code = 'auth/internal-error';
      throw err;
    }
  }));
  await assert.rejects(
    () => authFailStore.deleteAccountData('student-1', makeAuditLog('student-1')),
    (err: unknown) =>
      err instanceof Error &&
      (err as { status?: number }).status === 502 &&
      !err.message.includes('RAW_IDENTITY_TOOLKIT_TRACE')
  );
  assert.equal(authFs.getCommitCalls(), 0);
});

test('AdminSdkRoleStore reports truthful partial failure without leaking raw details when Firestore cleanup fails after Auth delete/absence', async () => {
  // Case A: Auth deleted, then Firestore batch fails
  const deletedFs = createMockFirestore([], new Error('RAW_FIRESTORE_TRACE_999'));
  const deletedStore = new AdminSdkRoleStore({} as App, deletedFs.db, async () => ({
    setCustomUserClaims: async () => {},
    revokeRefreshTokens: async () => {},
    listUsers: async () => ({ users: [] }),
    deleteUser: async () => {}
  }));
  await assert.rejects(
    () => deletedStore.deleteAccountData('student-1', makeAuditLog('student-1')),
    (err: unknown) =>
      err instanceof Error &&
      (err as { status?: number }).status === 500 &&
      err.message.toLowerCase().includes('partial account deletion failure') &&
      err.message.toLowerCase().includes('deleted') &&
      !err.message.includes('RAW_FIRESTORE_TRACE_999')
  );
  assert.equal(deletedFs.deletedPaths.length, 0);
  assert.equal(deletedFs.auditWrites.length, 0);

  // Case B: Auth user already absent (exact auth/user-not-found), then Firestore batch fails
  const absentFs = createMockFirestore([], new Error('RAW_FIRESTORE_TRACE_ABSENT'));
  const absentStore = new AdminSdkRoleStore({} as App, absentFs.db, async () => ({
    setCustomUserClaims: async () => {},
    revokeRefreshTokens: async () => {},
    listUsers: async () => ({ users: [] }),
    deleteUser: async () => {
      const err = new Error('not found') as Error & { code: string };
      err.code = 'auth/user-not-found';
      throw err;
    }
  }));
  await assert.rejects(
    () => absentStore.deleteAccountData('student-1', makeAuditLog('student-1')),
    (err: unknown) =>
      err instanceof Error &&
      (err as { status?: number }).status === 500 &&
      err.message.toLowerCase().includes('already absent') &&
      !err.message.includes('RAW_FIRESTORE_TRACE_ABSENT')
  );
});

test('POST /api/admin/users/delete-account returns HTTP 503 with safe JSON under REST store', async () => {
  const users = makeSeedUsers();
  const restStore = new VerifiedTokenFirestoreRestStore('mock-id-token', {
    projectId: 'demo-test',
    firestoreDatabaseId: '(default)'
  });

  const app = createApiApp({
    verifyIdToken: async () => adminCallerToken,
    createRoleStore: async () => restStore,
    createExamStore: async () => null
  });

  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');

    const { mockFetch, requests } = createStubRestFetch(users);
    const originalFetch = globalThis.fetch;
    let status = 0;
    let json: { error?: string } = {};
    // Route only Firestore REST calls to mockFetch while keeping loopback HTTP live
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(`http://127.0.0.1:${addr.port}/`)) {
        return originalFetch(input, init);
      }
      return mockFetch(input, init);
    };
    try {
      const resp = await originalFetch(`http://127.0.0.1:${addr.port}/api/admin/users/delete-account`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer mock-id-token'
        },
        body: JSON.stringify({ targetUid: 'student-1', confirmDelete: true })
      });
      status = resp.status;
      json = (await resp.json()) as { error?: string };
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(status, 503);
    assert.ok(typeof json.error === 'string' && json.error.toLowerCase().includes('no account data was deleted'));
    assert.ok(requests.every(r => r.method === 'GET'));
    assert.ok(requests.every(r => !r.url.includes(':commit')));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
