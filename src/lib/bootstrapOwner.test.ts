import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GOOGLE_SIGN_IN_PROVIDER,
  LEGACY_PROJECT_ID,
  LEGACY_ROOT_OWNER_EMAIL,
  SPARK_BOOTSTRAP_OWNER_EMAIL,
  SPARK_DATABASE_ID,
  SPARK_PROJECT_ID,
  extractSignInProviderFromClaims,
  isBootstrapOwnerEmail,
  isSparkBootstrapScope,
  isVerifiedBootstrapOwner,
  resolveBootstrapOwnerEmail,
  resolveBootstrapOwnerPolicy,
  type BootstrapOwnerProjectScope
} from './bootstrapOwner.ts';
import {
  validateRoleChangeRequest,
  validateStatusChangeRequest
} from './roleManagementRules.ts';
import {
  RoleServiceHttpError,
  executeChangeRole,
  executeChangeStatus,
  executeDeleteUserAccount,
  executeReviewTeacherRequest,
  resolveVerifiedEducator
} from '../../server/roleService.ts';
import type { RoleStoreAdapter, VerifiedCallerToken } from '../../server/firebaseAdmin.ts';
import type {
  AdminAuditLog,
  NotificationAnnouncement,
  TeacherProfile,
  UserAccount
} from '../types/quiz.ts';

const SPARK_SCOPE: BootstrapOwnerProjectScope = {
  projectId: SPARK_PROJECT_ID,
  databaseId: SPARK_DATABASE_ID
};

const LEGACY_SCOPE: BootstrapOwnerProjectScope = {
  projectId: LEGACY_PROJECT_ID,
  databaseId: '(default)'
};

function createFakeStore(initialUsers: UserAccount[], initialTeachers: TeacherProfile[] = []) {
  const users = new Map<string, UserAccount>(initialUsers.map(u => [u.uid, { ...u }]));
  const teachers = new Map<string, TeacherProfile>(initialTeachers.map(t => [t.id, { ...t }]));
  const auditLogs: AdminAuditLog[] = [];
  const notifications: NotificationAnnouncement[] = [];

  const store: RoleStoreAdapter = {
    mode: 'admin_sdk',
    customClaimsSupported: false,
    async getUser(uid) {
      return users.get(uid) || null;
    },
    async listAllUsers() {
      return Array.from(users.values());
    },
    async getTeacherProfile(uid) {
      return teachers.get(uid) || null;
    },
    async setCustomClaims() {
      return false;
    },
    async commitChanges(params) {
      if (params.userUpdates) {
        const prev = users.get(params.userUpdates.uid) || ({} as UserAccount);
        users.set(params.userUpdates.uid, {
          ...prev,
          ...(params.userUpdates.data as Partial<UserAccount>)
        });
      }
      if (params.teacherProfileUpdates) {
        const prev = teachers.get(params.teacherProfileUpdates.uid) || ({} as TeacherProfile);
        teachers.set(params.teacherProfileUpdates.uid, {
          ...prev,
          ...(params.teacherProfileUpdates.data as Partial<TeacherProfile>)
        });
      }
      if (params.notificationCreate) {
        notifications.push(params.notificationCreate);
      }
      auditLogs.push(params.auditLogCreate);
    },
    async deleteAccountData(uid, auditLogCreate) {
      users.delete(uid);
      teachers.delete(uid);
      auditLogs.push(auditLogCreate);
      return true;
    }
  };

  return { store, users, teachers, auditLogs, notifications };
}

function makeUser(overrides: Partial<UserAccount> & { uid: string; email: string }): UserAccount {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id: overrides.uid,
    name: overrides.name || 'Test User',
    displayName: overrides.displayName || overrides.name || 'Test User',
    role: 'student',
    accountStatus: 'Active',
    teacherApprovalStatus: 'None',
    createdAt: now,
    updatedAt: now,
    ...overrides
  };
}

test('resolveBootstrapOwnerPolicy isolates Spark, Legacy, and denies unknown/mismatched scopes', () => {
  const spark = resolveBootstrapOwnerPolicy(SPARK_SCOPE);
  assert.deepEqual(spark, {
    mode: 'spark',
    projectId: SPARK_PROJECT_ID,
    databaseId: SPARK_DATABASE_ID,
    ownerEmail: SPARK_BOOTSTRAP_OWNER_EMAIL,
    requireGoogleProvider: true
  });
  assert.equal(isSparkBootstrapScope(SPARK_SCOPE), true);
  assert.equal(resolveBootstrapOwnerEmail(SPARK_SCOPE), SPARK_BOOTSTRAP_OWNER_EMAIL);

  // firestoreDatabaseId alias also works
  assert.equal(
    resolveBootstrapOwnerPolicy({ projectId: SPARK_PROJECT_ID, firestoreDatabaseId: '(default)' }).mode,
    'spark'
  );

  const legacy = resolveBootstrapOwnerPolicy(LEGACY_SCOPE);
  assert.deepEqual(legacy, {
    mode: 'legacy',
    projectId: LEGACY_PROJECT_ID,
    databaseId: '(default)',
    ownerEmail: LEGACY_ROOT_OWNER_EMAIL,
    requireGoogleProvider: false
  });
  assert.equal(isSparkBootstrapScope(LEGACY_SCOPE), false);
  assert.equal(resolveBootstrapOwnerEmail(LEGACY_SCOPE), LEGACY_ROOT_OWNER_EMAIL);

  // Unknown, lookalike, missing, and non-default Spark database MUST deny
  const deniedScopes: Array<BootstrapOwnerProjectScope | null> = [
    null,
    {},
    { projectId: '' },
    { projectId: 'unknown-project', databaseId: '(default)' },
    { projectId: 'sanskar-x-narutoquiz-c7c13', databaseId: '(default)' },
    { projectId: 'sanskar-x-narutoquiz', databaseId: '' },
    { projectId: 'sanskar-x-narutoquiz', databaseId: 'ai-studio-custom' },
    { projectId: 'sanskar-x-narutoquiz', firestoreDatabaseId: 'other-db' }
  ];
  for (const scope of deniedScopes) {
    const policy = resolveBootstrapOwnerPolicy(scope);
    assert.equal(policy.mode, 'none');
    assert.equal(policy.ownerEmail, null);
    assert.equal(isSparkBootstrapScope(scope), false);
  }
});

test('isVerifiedBootstrapOwner enforces strict emailVerified and Google provider rules per project', () => {
  // Spark: ONLY verified Google login for SPARK_BOOTSTRAP_OWNER_EMAIL
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: '  FLUTTERFLOW6375@GMAIL.COM ', emailVerified: true, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      SPARK_SCOPE
    ),
    true
  );
  // Reject unverified / missing emailVerified
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: SPARK_BOOTSTRAP_OWNER_EMAIL, emailVerified: false, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      SPARK_SCOPE
    ),
    false
  );
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: SPARK_BOOTSTRAP_OWNER_EMAIL, emailVerified: undefined, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      SPARK_SCOPE
    ),
    false
  );
  // Reject wrong / missing provider on Spark
  for (const provider of ['password', 'anonymous', 'phone', 'apple.com', '', null, undefined]) {
    assert.equal(
      isVerifiedBootstrapOwner(
        { email: SPARK_BOOTSTRAP_OWNER_EMAIL, emailVerified: true, signInProvider: provider },
        SPARK_SCOPE
      ),
      false
    );
  }
  // Reject legacy owner on Spark even with verified Google login
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: LEGACY_ROOT_OWNER_EMAIL, emailVerified: true, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      SPARK_SCOPE
    ),
    false
  );
  assert.equal(isBootstrapOwnerEmail(LEGACY_ROOT_OWNER_EMAIL, SPARK_SCOPE), false);
  assert.equal(isBootstrapOwnerEmail(SPARK_BOOTSTRAP_OWNER_EMAIL, SPARK_SCOPE), true);

  // Legacy: preserves verified legacy owner, denies Spark owner
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: LEGACY_ROOT_OWNER_EMAIL, emailVerified: true, signInProvider: 'password' },
      LEGACY_SCOPE
    ),
    true
  );
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: LEGACY_ROOT_OWNER_EMAIL, emailVerified: false, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      LEGACY_SCOPE
    ),
    false
  );
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: SPARK_BOOTSTRAP_OWNER_EMAIL, emailVerified: true, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      LEGACY_SCOPE
    ),
    false
  );
  assert.equal(isBootstrapOwnerEmail(SPARK_BOOTSTRAP_OWNER_EMAIL, LEGACY_SCOPE), false);

  // Unknown project & wrong Spark DB deny everyone
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: SPARK_BOOTSTRAP_OWNER_EMAIL, emailVerified: true, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      { projectId: SPARK_PROJECT_ID, databaseId: 'named-db' }
    ),
    false
  );
  assert.equal(
    isVerifiedBootstrapOwner(
      { email: LEGACY_ROOT_OWNER_EMAIL, emailVerified: true, signInProvider: GOOGLE_SIGN_IN_PROVIDER },
      { projectId: 'other-project', databaseId: '(default)' }
    ),
    false
  );
});

test('extractSignInProviderFromClaims reads nested firebase.sign_in_provider safely', () => {
  assert.equal(extractSignInProviderFromClaims({ firebase: { sign_in_provider: 'google.com' } }), 'google.com');
  assert.equal(extractSignInProviderFromClaims({ firebase: { sign_in_provider: ' password ' } }), 'password');
  assert.equal(extractSignInProviderFromClaims({ firebase: { sign_in_provider: '' } }), null);
  assert.equal(extractSignInProviderFromClaims({ firebase: [] }), null);
  assert.equal(extractSignInProviderFromClaims({}), null);
  assert.equal(extractSignInProviderFromClaims(null), null);
});

test('validateRoleChangeRequest and validateStatusChangeRequest enforce project-scoped owner protections', () => {
  const sparkOwner = makeUser({ uid: 'spark-owner', email: SPARK_BOOTSTRAP_OWNER_EMAIL, role: 'admin' });
  const legacyOwner = makeUser({ uid: 'legacy-owner', email: LEGACY_ROOT_OWNER_EMAIL, role: 'admin' });
  const otherAdmin = makeUser({ uid: 'other-admin', email: 'otheradmin@example.com', role: 'admin' });
  const student = makeUser({ uid: 'stu-1', email: 'stu@example.com', role: 'student' });

  // On Spark, another admin cannot demote/suspend the Spark bootstrap owner
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: otherAdmin.uid, email: otherAdmin.email, emailVerified: true, role: 'admin', signInProvider: 'google.com' },
      target: sparkOwner,
      newRole: 'student',
      allUsers: [sparkOwner, otherAdmin, student],
      projectScope: SPARK_SCOPE
    }).allowed,
    false
  );
  assert.equal(
    validateStatusChangeRequest({
      caller: { uid: otherAdmin.uid, email: otherAdmin.email, emailVerified: true, role: 'admin', signInProvider: 'google.com' },
      target: sparkOwner,
      newStatus: 'Suspended',
      allUsers: [sparkOwner, otherAdmin, student],
      projectScope: SPARK_SCOPE
    }).allowed,
    false
  );

  // On Spark, Spark owner with password provider or undefined emailVerified CANNOT assign admin
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: sparkOwner.uid, email: sparkOwner.email, emailVerified: true, role: 'admin', signInProvider: 'password' },
      target: student,
      newRole: 'admin',
      allUsers: [sparkOwner, otherAdmin, student],
      projectScope: SPARK_SCOPE
    }).allowed,
    false
  );
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: sparkOwner.uid, email: sparkOwner.email, emailVerified: undefined, role: 'admin', signInProvider: 'google.com' },
      target: student,
      newRole: 'admin',
      allUsers: [sparkOwner, otherAdmin, student],
      projectScope: SPARK_SCOPE
    }).allowed,
    false
  );

  // On Spark, verified Google Spark owner CAN assign admin
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: sparkOwner.uid, email: sparkOwner.email, emailVerified: true, role: 'admin', signInProvider: 'google.com' },
      target: student,
      newRole: 'admin',
      allUsers: [sparkOwner, otherAdmin, student],
      confirmAdminPrivilegeChange: true,
      projectScope: SPARK_SCOPE
    }).allowed,
    true
  );

  // On Spark, legacy owner has NO bootstrap owner elevation when not DB admin
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: legacyOwner.uid, email: legacyOwner.email, emailVerified: true, role: 'student', signInProvider: 'google.com' },
      target: student,
      newRole: 'admin',
      allUsers: [sparkOwner, legacyOwner, student],
      confirmAdminPrivilegeChange: true,
      projectScope: SPARK_SCOPE
    }).allowed,
    false
  );
  // And on Spark, Spark owner with wrong provider or unverified email has NO bootstrap owner elevation
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: sparkOwner.uid, email: sparkOwner.email, emailVerified: true, role: 'student', signInProvider: 'password' },
      target: student,
      newRole: 'admin',
      allUsers: [sparkOwner, otherAdmin, student],
      confirmAdminPrivilegeChange: true,
      projectScope: SPARK_SCOPE
    }).allowed,
    false
  );
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: sparkOwner.uid, email: sparkOwner.email, emailVerified: false, role: 'student', signInProvider: 'google.com' },
      target: student,
      newRole: 'admin',
      allUsers: [sparkOwner, otherAdmin, student],
      confirmAdminPrivilegeChange: true,
      projectScope: SPARK_SCOPE
    }).allowed,
    false
  );
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: otherAdmin.uid, email: otherAdmin.email, emailVerified: true, role: 'admin', signInProvider: 'google.com' },
      target: legacyOwner,
      newRole: 'student',
      allUsers: [sparkOwner, legacyOwner, otherAdmin],
      confirmAdminPrivilegeChange: true,
      projectScope: SPARK_SCOPE
    }).allowed,
    true
  );

  // On Legacy, legacy owner remains protected and undefined emailVerified is strictly rejected
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: otherAdmin.uid, email: otherAdmin.email, emailVerified: true, role: 'admin' },
      target: legacyOwner,
      newRole: 'student',
      allUsers: [legacyOwner, otherAdmin],
      confirmAdminPrivilegeChange: true,
      projectScope: LEGACY_SCOPE
    }).allowed,
    false
  );
  assert.equal(
    validateRoleChangeRequest({
      caller: { uid: legacyOwner.uid, email: legacyOwner.email, emailVerified: undefined, role: 'student' },
      target: student,
      newRole: 'admin',
      allUsers: [legacyOwner, otherAdmin, student],
      confirmAdminPrivilegeChange: true,
      projectScope: LEGACY_SCOPE
    }).allowed,
    false
  );
});

test('server roleService enforces Spark Google-only bootstrap owner and denies legacy owner on Spark', async () => {
  const sparkOwnerUser = makeUser({ uid: 'spark-owner', email: SPARK_BOOTSTRAP_OWNER_EMAIL, role: 'student' });
  const legacyOwnerUser = makeUser({ uid: 'legacy-owner', email: LEGACY_ROOT_OWNER_EMAIL, role: 'student' });
  const otherAdminUser = makeUser({ uid: 'admin-2', email: 'admin2@example.com', role: 'admin' });
  const teacherApplicant = makeUser({
    uid: 'teacher-1',
    email: 'teacher1@example.com',
    role: 'student',
    teacherApprovalStatus: 'Pending'
  });
  const teacherProfile: TeacherProfile = {
    id: 'teacher-1',
    name: 'Teacher One',
    email: 'teacher1@example.com',
    photoURL: '',
    qualification: 'M.Sc',
    specialization: 'Maths',
    status: 'Pending',
    testsCreated: 0,
    joinedDate: '2026-01-01T00:00:00.000Z'
  };

  const { store, users, teachers } = createFakeStore(
    [sparkOwnerUser, legacyOwnerUser, otherAdminUser, teacherApplicant],
    [teacherProfile]
  );

  const sparkGoogleToken: VerifiedCallerToken = {
    uid: 'spark-owner',
    email: SPARK_BOOTSTRAP_OWNER_EMAIL,
    emailVerified: true,
    signInProvider: 'google.com',
    name: 'Spark Owner',
    claims: { firebase: { sign_in_provider: 'google.com' } }
  };
  const sparkPasswordToken: VerifiedCallerToken = {
    uid: 'spark-owner',
    email: SPARK_BOOTSTRAP_OWNER_EMAIL,
    emailVerified: true,
    signInProvider: 'password',
    name: 'Spark Owner',
    claims: { firebase: { sign_in_provider: 'password' } }
  };
  const sparkUnverifiedToken: VerifiedCallerToken = {
    uid: 'spark-owner',
    email: SPARK_BOOTSTRAP_OWNER_EMAIL,
    emailVerified: false,
    signInProvider: 'google.com',
    name: 'Spark Owner',
    claims: { firebase: { sign_in_provider: 'google.com' } }
  };
  const legacyGoogleToken: VerifiedCallerToken = {
    uid: 'legacy-owner',
    email: LEGACY_ROOT_OWNER_EMAIL,
    emailVerified: true,
    signInProvider: 'google.com',
    name: 'Legacy Owner',
    claims: { firebase: { sign_in_provider: 'google.com' } }
  };
  const otherAdminToken: VerifiedCallerToken = {
    uid: 'admin-2',
    email: 'admin2@example.com',
    emailVerified: true,
    signInProvider: 'google.com',
    name: 'Other Admin',
    claims: { firebase: { sign_in_provider: 'google.com' } }
  };

  // Verified Google Spark owner resolves as admin educator on Spark
  const resolved = await resolveVerifiedEducator(sparkGoogleToken, store, SPARK_SCOPE);
  assert.equal(resolved.role, 'admin');

  // Password, unverified, legacy owner, and unknown scope all fail closed on Spark
  for (const deniedToken of [sparkPasswordToken, sparkUnverifiedToken, legacyGoogleToken]) {
    await assert.rejects(
      () => resolveVerifiedEducator(deniedToken, store, SPARK_SCOPE),
      (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
    );
  }
  await assert.rejects(
    () => resolveVerifiedEducator(sparkGoogleToken, store, { projectId: 'unknown-proj', databaseId: '(default)' }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );

  // Verified Google Spark owner can approve teacher and promote admin on Spark
  await executeReviewTeacherRequest({
    callerToken: sparkGoogleToken,
    store,
    body: {
      targetUid: 'teacher-1',
      decision: 'approve_teacher'
    },
    projectScope: SPARK_SCOPE
  });
  assert.equal(users.get('teacher-1')?.role, 'teacher');
  assert.equal(teachers.get('teacher-1')?.status, 'Approved');

  await executeChangeRole({
    callerToken: sparkGoogleToken,
    store,
    body: {
      targetUid: 'teacher-1',
      newRole: 'admin',
      confirmAdminPrivilegeChange: true
    },
    projectScope: SPARK_SCOPE
  });
  assert.equal(users.get('teacher-1')?.role, 'admin');

  // Another admin CANNOT suspend or delete Spark owner on Spark
  await assert.rejects(
    () =>
      executeChangeStatus({
        callerToken: otherAdminToken,
        store,
        body: {
          targetUid: 'spark-owner',
          newStatus: 'Suspended'
        },
        projectScope: SPARK_SCOPE
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
  await assert.rejects(
    () =>
      executeDeleteUserAccount({
        callerToken: otherAdminToken,
        store,
        body: {
          targetUid: 'spark-owner',
          confirmDelete: true
        },
        projectScope: SPARK_SCOPE
      }),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );

  // Verify legacy scope still grants legacy owner and denies Spark owner
  const legacyResolved = await resolveVerifiedEducator(legacyGoogleToken, store, LEGACY_SCOPE);
  assert.equal(legacyResolved.role, 'admin');
  await assert.rejects(
    () => resolveVerifiedEducator(sparkGoogleToken, store, LEGACY_SCOPE),
    (err: unknown) => err instanceof RoleServiceHttpError && err.status === 403
  );
});
