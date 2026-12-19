import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { executeReviewTeacherRequest } from './roleService.ts';
import type { RoleStoreAdapter, VerifiedCallerToken } from './firebaseAdmin.ts';
import {
  runGuardedAdminDirectoryRefresh,
  type AdminDirectoryRuntimeState
} from '../src/lib/adminDirectoryRefresh.ts';
import type {
  AdminAuditLog,
  NotificationAnnouncement,
  PlatformSettings,
  TeacherProfile,
  UserAccount
} from '../src/types/quiz.ts';

const BASE_SETTINGS: PlatformSettings = {
  enforceOneAttempt: true,
  enforceOptionE: true,
  enableNegativeMarkingDefault: true,
  defaultNegativeMarkPenalty: 0.33,
  dailyChallengeTestId: '',
  featuredTestIds: [],
  bannerAnnouncement: '',
  isBannerActive: false
};

function createStore(initialUsers: UserAccount[], initialTeachers: TeacherProfile[] = []) {
  const users = new Map<string, UserAccount>(initialUsers.map(u => [u.uid, { ...u }]));
  const teachers = new Map<string, TeacherProfile>(initialTeachers.map(t => [t.id, { ...t }]));
  const auditLogs: AdminAuditLog[] = [];
  const notifications: NotificationAnnouncement[] = [];

  const store: RoleStoreAdapter = {
    mode: 'admin_sdk',
    customClaimsSupported: true,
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
      return true;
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
    async deleteAccountData() {
      return false;
    }
  };

  return { store, users, teachers, auditLogs, notifications };
}

const adminCaller: VerifiedCallerToken = {
  uid: 'admin-root-1',
  email: 'admin@example.com',
  emailVerified: true,
  name: 'Platform Admin',
  claims: {}
};

function makeApplicantSeed(): UserAccount[] {
  const now = '2026-12-01T00:00:00.000Z';
  return [
    {
      uid: 'admin-root-1',
      id: 'admin-root-1',
      name: 'Platform Admin',
      displayName: 'Platform Admin',
      email: 'admin@example.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved',
      createdAt: now,
      updatedAt: now
    },
    {
      uid: 'applicant-secret-uid-98765',
      id: 'applicant-secret-uid-98765',
      name: 'Riya Sharma Confidential',
      displayName: 'Riya Sharma Display',
      email: 'riya.sharma.private@example.org',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Pending',
      requestedRole: 'teacher',
      qualification: 'PhD Astrophysics UniqueQual',
      specialization: 'Quantum Mechanics UniqueSpec',
      createdAt: now,
      updatedAt: now
    }
  ];
}

function assertNoApplicantPiiInNotification(
  notif: NotificationAnnouncement,
  applicant: UserAccount,
  privateReason?: string
) {
  assert.match(notif.id, /^notif-tch-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.ok(!/rej/i.test(notif.id), 'Notification ID must not encode reject decision');
  assert.ok(notif.id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(notif.id));

  const serialized = JSON.stringify(notif).toLowerCase();
  const forbiddenTokens = [
    applicant.uid,
    applicant.id,
    applicant.name,
    applicant.displayName || '',
    applicant.email,
    applicant.qualification || '',
    applicant.specialization || '',
    'riya',
    'sharma',
    privateReason || ''
  ].filter((v): v is string => Boolean(v));

  for (const token of forbiddenTokens) {
    assert.equal(
      serialized.includes(token.toLowerCase()),
      false,
      `Shared notification must not contain applicant detail "${token}"`
    );
  }
}

test('approve_teacher notification contains zero applicant PII, UID, email, or decision-revealing ID while preserving private records', async () => {
  const seed = makeApplicantSeed();
  const applicant = seed[1];
  const { store, users, teachers, auditLogs, notifications } = createStore(seed);

  await executeReviewTeacherRequest({
    callerToken: adminCaller,
    store,
    body: { targetUid: applicant.uid, decision: 'approve_teacher' }
  });

  assert.equal(notifications.length, 1);
  assertNoApplicantPiiInNotification(notifications[0], applicant);
  assert.equal(notifications[0].isActive, true);
  assert.equal(notifications[0].bannerDisplay, false);

  // Private/admin paths retain actual decision
  assert.equal(users.get(applicant.uid)?.role, 'teacher');
  assert.equal(users.get(applicant.uid)?.teacherApprovalStatus, 'Approved');
  assert.equal(teachers.get(applicant.uid)?.status, 'Approved');
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].targetUserUid, applicant.uid);
  assert.equal(auditLogs[0].category, 'teacher_approval');
});

test('reject notification contains zero applicant PII, UID, email, or rejection reason while keeping reason in private profile and audit log', async () => {
  const seed = makeApplicantSeed();
  const applicant = seed[1];
  const privateReason = 'Submitted mark sheet number 4491-SECRET could not be verified';
  const { store, users, teachers, auditLogs, notifications } = createStore(seed);

  await executeReviewTeacherRequest({
    callerToken: adminCaller,
    store,
    body: { targetUid: applicant.uid, decision: 'reject', reason: privateReason }
  });

  assert.equal(notifications.length, 1);
  assertNoApplicantPiiInNotification(notifications[0], applicant, privateReason);
  assert.equal(notifications[0].isActive, true);
  assert.equal(notifications[0].bannerDisplay, false);

  // Private owner+admin status/profile path retains rejection reason
  assert.equal(users.get(applicant.uid)?.role, 'student');
  assert.equal(users.get(applicant.uid)?.teacherApprovalStatus, 'Rejected');
  assert.equal(users.get(applicant.uid)?.rejectionReason, privateReason);
  assert.equal(teachers.get(applicant.uid)?.status, 'Rejected');
  assert.equal(
    (teachers.get(applicant.uid) as TeacherProfile & { rejectionReason?: string })?.rejectionReason,
    privateReason
  );

  // Protected admin audit log retains reason and applicant identity
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].targetUserUid, applicant.uid);
  assert.equal(auditLogs[0].reason, privateReason);
  assert.equal(auditLogs[0].category, 'teacher_approval');
});

test('assign_student and assign_admin emit no shared notification documents', async () => {
  const seed = makeApplicantSeed();
  const applicant = seed[1];
  const { store, notifications } = createStore(seed);

  await executeReviewTeacherRequest({
    callerToken: adminCaller,
    store,
    body: { targetUid: applicant.uid, decision: 'assign_student', reason: 'Private note' }
  });
  await executeReviewTeacherRequest({
    callerToken: adminCaller,
    store,
    body: { targetUid: applicant.uid, decision: 'assign_admin', confirmAdminPrivilegeChange: true }
  });

  assert.equal(notifications.length, 0);
});

test('firestore.rules locks /notifications reads and writes to isAdmin(), keeps /teacherProfiles owner+admin only, and preserves public platformSettings get', () => {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  const notifMatch = rulesText.match(/match \/notifications\/\{notificationId\}\s*\{([\s\S]*?)\}/);
  assert.ok(notifMatch, 'Expected match /notifications/{notificationId} block');
  const notifBlock = notifMatch[1];

  assert.match(notifBlock, /allow get:\s*if isValidId\(notificationId\) && isAdmin\(\);/);
  assert.match(notifBlock, /allow list:\s*if isAdmin\(\);/);
  assert.match(notifBlock, /allow create, update:\s*if isValidId\(notificationId\) && isAdmin\(\) && isValidNotification\(incoming\(\)\);/);
  assert.match(notifBlock, /allow delete:\s*if isValidId\(notificationId\) && isAdmin\(\);/);
  assert.doesNotMatch(notifBlock, /isSignedIn\(\)/);

  const teacherMatch = rulesText.match(/match \/teacherProfiles\/\{teacherId\}\s*\{([\s\S]*?)\}/);
  assert.ok(teacherMatch, 'Expected match /teacherProfiles/{teacherId} block');
  const teacherBlock = teacherMatch[1];
  assert.match(teacherBlock, /allow get:\s*if isValidId\(teacherId\) && \(isOwner\(teacherId\) \|\| isAdmin\(\)\);/);
  assert.match(teacherBlock, /allow list:\s*if isAdmin\(\);/);

  const settingsMatch = rulesText.match(/match \/platformSettings\/\{settingId\}\s*\{([\s\S]*?)\}/);
  assert.ok(settingsMatch, 'Expected match /platformSettings/{settingId} block');
  assert.match(settingsMatch[1], /allow get:\s*if isValidId\(settingId\);/);
});

test('runGuardedAdminDirectoryRefresh discards deferred notifications after logout or demotion to teacher', async () => {
  const privateNotif: NotificationAnnouncement = {
    id: 'notif-legacy-private',
    title: 'Legacy Private',
    message: 'Confidential applicant reason',
    targetAudience: 'All',
    type: 'warning',
    createdAt: '01 Dec 2026',
    isActive: false,
    bannerDisplay: false
  };

  for (const transition of ['logout', 'demote_to_teacher'] as const) {
    let runtimeState: AdminDirectoryRuntimeState = {
      authEpoch: 1,
      currentUid: 'admin-root-1',
      verifiedRole: 'admin',
      accountStatus: 'Active',
      activeRefreshId: 0
    };
    let resolveNotifs!: (value: NotificationAnnouncement[]) => void;
    const deferredNotifs = new Promise<NotificationAnnouncement[]>(resolve => {
      resolveNotifs = resolve;
    });
    const published: Array<NotificationAnnouncement[] | null> = [];

    const refreshPromise = runGuardedAdminDirectoryRefresh({
      getRuntimeState: () => runtimeState,
      beginRefresh: () => ++runtimeState.activeRefreshId,
      getFallbackAttempts: () => [],
      getFallbackLeaderboardDocs: () => [],
      getPlatformSettings: () => BASE_SETTINGS,
      loadAuthMetadata: async () => ({ adminSdkConfigured: false, metadata: {} }),
      fetchUsers: async () => [],
      fetchTeachers: async () => [],
      fetchAuditLogs: async () => [],
      fetchNotifications: () => deferredNotifs,
      fetchAttempts: async () => [],
      fetchLeaderboardDocs: async () => [],
      computeLeaderboards: () => ({ daily: [], weekly: [], global: [], rankByStudentId: {} }),
      fetchStudents: async () => [],
      publish: staged => {
        published.push(staged.notifications);
      }
    });

    if (transition === 'logout') {
      runtimeState = {
        ...runtimeState,
        authEpoch: 2,
        currentUid: null,
        verifiedRole: null,
        accountStatus: null
      };
    } else {
      runtimeState = {
        ...runtimeState,
        verifiedRole: 'teacher'
      };
    }

    resolveNotifs([privateNotif]);
    const outcome = await refreshPromise;
    assert.equal(outcome.status, 'stale_ignored');
    assert.equal(published.length, 0);
  }
});
