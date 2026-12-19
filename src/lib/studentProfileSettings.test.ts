import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveLoadedUserPreferences,
  buildStudentPreferencesPayload,
  isPreferenceOperationStale,
  coordinateStudentProfileSave,
  DEFAULT_EXAM_TARGET,
  DEFAULT_NOTIFICATIONS_ENABLED
} from '../components/StudentPanel/StudentProfileSettings';

test('resolveLoadedUserPreferences falls back cleanly on malformed or missing user document data', () => {
  assert.deepEqual(resolveLoadedUserPreferences(null), {
    examTarget: DEFAULT_EXAM_TARGET,
    notificationsEnabled: DEFAULT_NOTIFICATIONS_ENABLED
  });

  assert.deepEqual(
    resolveLoadedUserPreferences({
      examTarget: 'SSC CGL & Tier 1/2 Exams',
      notificationsEnabled: false
    }),
    {
      examTarget: 'SSC CGL & Tier 1/2 Exams',
      notificationsEnabled: false
    }
  );

  assert.deepEqual(
    resolveLoadedUserPreferences({
      examTarget: 'Invalid Exam Target',
      notificationsEnabled: true
    }),
    {
      examTarget: DEFAULT_EXAM_TARGET,
      notificationsEnabled: true
    }
  );
});

test('buildStudentPreferencesPayload sanitizes name, preserves uid/email/role, and sets preferences', () => {
  const payload = buildStudentPreferencesPayload({
    uid: 'student-123',
    existingData: { id: 'student-123', uid: 'student-123', email: 'test@example.com', role: 'student' },
    authEmail: 'test@example.com',
    name: '  Uzumaki Naruto  ',
    examTarget: 'UPSC CSE & State PSC Prelims',
    notificationsEnabled: true,
    nowIso: '2026-01-01T00:00:00.000Z'
  });

  assert.equal(payload.uid, 'student-123');
  assert.equal(payload.email, 'test@example.com');
  assert.equal(payload.role, 'student');
  assert.equal(payload.name, 'Uzumaki Naruto');
  assert.equal(payload.displayName, 'Uzumaki Naruto');
  assert.equal(payload.examTarget, 'UPSC CSE & State PSC Prelims');
  assert.equal(payload.notificationsEnabled, true);
  assert.equal(payload.updatedAt, '2026-01-01T00:00:00.000Z');
});

test('isPreferenceOperationStale detects stale session, component unmount, or auth user switch', () => {
  assert.equal(
    isPreferenceOperationStale({
      isMounted: true,
      startEpoch: 1,
      currentEpoch: 1,
      targetUid: 'u-1',
      currentActiveUid: 'u-1',
      startedWithAuthUser: true,
      currentAuthUid: 'u-1'
    }),
    false
  );

  assert.equal(
    isPreferenceOperationStale({
      isMounted: false,
      startEpoch: 1,
      currentEpoch: 1,
      targetUid: 'u-1',
      currentActiveUid: 'u-1',
      startedWithAuthUser: true,
      currentAuthUid: 'u-1'
    }),
    true
  );

  assert.equal(
    isPreferenceOperationStale({
      isMounted: true,
      startEpoch: 1,
      currentEpoch: 2,
      targetUid: 'u-1',
      currentActiveUid: 'u-1',
      startedWithAuthUser: true,
      currentAuthUid: 'u-1'
    }),
    true
  );

  assert.equal(
    isPreferenceOperationStale({
      isMounted: true,
      startEpoch: 1,
      currentEpoch: 1,
      targetUid: 'u-1',
      currentActiveUid: 'u-2',
      startedWithAuthUser: true,
      currentAuthUid: 'u-1'
    }),
    true
  );

  assert.equal(
    isPreferenceOperationStale({
      isMounted: true,
      startEpoch: 1,
      currentEpoch: 1,
      targetUid: 'u-1',
      currentActiveUid: 'u-1',
      startedWithAuthUser: true,
      currentAuthUid: 'u-other'
    }),
    true
  );
});

test('coordinateStudentProfileSave enforces correct ordering: reauth -> Firestore user doc write -> Auth profile/password sync', async () => {
  const callOrder: string[] = [];
  let committedPayload: Record<string, unknown> | null = null;

  const result = await coordinateStudentProfileSave({
    targetUid: 'student-999',
    trimmedName: 'Kakashi Hatake',
    examTarget: 'UPSC CSE & State PSC Prelims',
    notifications: true,
    email: 'kakashi@example.com',
    canManagePassword: true,
    newPassword: 'new-secure-password',
    currentPassword: 'old-password',
    authEmail: 'kakashi@example.com',
    authDisplayName: 'Kakashi',
    isOnline: () => true,
    reauthenticate: async () => {
      callOrder.push('reauthenticate');
    },
    getUserDoc: async () => {
      callOrder.push('getUserDoc');
      return { accountStatus: 'Active' };
    },
    setupsUserDoc: async payload => {
      callOrder.push('setupsUserDoc');
      committedPayload = payload;
    },
    updateAuthProfile: async () => {
      callOrder.push('updateAuthProfile');
    },
    updateAuthPassword: async () => {
      callOrder.push('updateAuthPassword');
    },
    checkStale: () => false
  });

  assert.equal(result.success, true);
  assert.equal(result.partialAuthSyncError, false);
  assert.deepEqual(callOrder, [
    'reauthenticate',
    'getUserDoc',
    'setupsUserDoc',
    'updateAuthProfile',
    'updateAuthPassword'
  ]);
  assert.ok(committedPayload);
  assert.equal((committedPayload as any).name, 'Kakashi Hatake');
});

test('coordinateStudentProfileSave rejects suspended accounts before any mutation', async () => {
  const callOrder: string[] = [];

  const result = await coordinateStudentProfileSave({
    targetUid: 'student-suspended',
    trimmedName: 'Suspended Student',
    examTarget: DEFAULT_EXAM_TARGET,
    notifications: true,
    email: 'suspended@example.com',
    canManagePassword: false,
    isOnline: () => true,
    reauthenticate: async () => {},
    getUserDoc: async () => {
      callOrder.push('getUserDoc');
      return { accountStatus: 'Suspended' };
    },
    setupsUserDoc: async () => {
      callOrder.push('setupsUserDoc');
    },
    updateAuthProfile: async () => {},
    updateAuthPassword: async () => {},
    checkStale: () => false
  });

  assert.equal(result.success, false);
  assert.match(result.errorMessage || '', /निलंबित है|Suspended/i);
  assert.deepEqual(callOrder, ['getUserDoc']);
});

test('coordinateStudentProfileSave handles partial Auth sync failure gracefully without failing Firestore write', async () => {
  const result = await coordinateStudentProfileSave({
    targetUid: 'student-999',
    trimmedName: 'Naruto Uzumaki',
    examTarget: DEFAULT_EXAM_TARGET,
    notifications: true,
    email: 'naruto@example.com',
    canManagePassword: false,
    isOnline: () => true,
    reauthenticate: async () => {},
    getUserDoc: async () => ({ accountStatus: 'Active' }),
    setupsUserDoc: async () => {},
    updateAuthProfile: async () => {
      throw new Error('Auth network offline');
    },
    updateAuthPassword: async () => {},
    checkStale: () => false
  });

  assert.equal(result.success, true);
  assert.equal(result.partialAuthSyncError, true);
});

test('coordinateStudentProfileSave rejects offline at start without queueing writes', async () => {
  const callOrder: string[] = [];
  const result = await coordinateStudentProfileSave({
    targetUid: 'student-offline',
    trimmedName: 'Offline Student',
    examTarget: DEFAULT_EXAM_TARGET,
    notifications: true,
    email: 'offline@example.com',
    canManagePassword: false,
    isOnline: () => false,
    reauthenticate: async () => {},
    getUserDoc: async () => {
      callOrder.push('getUserDoc');
      return { accountStatus: 'Active' };
    },
    setupsUserDoc: async () => {
      callOrder.push('setupsUserDoc');
    },
    updateAuthProfile: async () => {
      callOrder.push('updateAuthProfile');
    },
    updateAuthPassword: async () => {},
    checkStale: () => false
  });

  assert.equal(result.success, false);
  assert.match(result.errorMessage || '', /इंटरनेट|Offline/i);
  assert.deepEqual(callOrder, []);
});

test('coordinateStudentProfileSave detects network lost during read and aborts before Firestore write or Auth sync', async () => {
  const callOrder: string[] = [];
  let onlineState = true;

  const result = await coordinateStudentProfileSave({
    targetUid: 'student-lost-net',
    trimmedName: 'Network Lost',
    examTarget: DEFAULT_EXAM_TARGET,
    notifications: true,
    email: 'lost@example.com',
    canManagePassword: false,
    isOnline: () => onlineState,
    reauthenticate: async () => {},
    getUserDoc: async () => {
      callOrder.push('getUserDoc');
      onlineState = false; // simulate network dropping during read
      return { accountStatus: 'Active' };
    },
    setupsUserDoc: async () => {
      callOrder.push('setupsUserDoc');
    },
    updateAuthProfile: async () => {
      callOrder.push('updateAuthProfile');
    },
    updateAuthPassword: async () => {},
    checkStale: () => false
  });

  assert.equal(result.success, false);
  assert.match(result.errorMessage || '', /इंटरनेट|Offline/i);
  assert.deepEqual(callOrder, ['getUserDoc']);
});

test('coordinateStudentProfileSave handles denied Firestore write (zero subsequent Auth mutations)', async () => {
  const callOrder: string[] = [];

  const result = await coordinateStudentProfileSave({
    targetUid: 'student-denied',
    trimmedName: 'Denied Student',
    examTarget: DEFAULT_EXAM_TARGET,
    notifications: true,
    email: 'denied@example.com',
    canManagePassword: false,
    isOnline: () => true,
    reauthenticate: async () => {},
    getUserDoc: async () => {
      callOrder.push('getUserDoc');
      return { accountStatus: 'Active' };
    },
    setupsUserDoc: async () => {
      callOrder.push('setupsUserDoc');
      throw new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.');
    },
    updateAuthProfile: async () => {
      callOrder.push('updateAuthProfile');
    },
    updateAuthPassword: async () => {
      callOrder.push('updateAuthPassword');
    },
    checkStale: () => false
  });

  assert.equal(result.success, false);
  assert.match(result.errorMessage || '', /PERMISSION_DENIED|प्रोफ़ाइल अपडेट करने में त्रुटि हुई/i);
  assert.deepEqual(callOrder, ['getUserDoc', 'setupsUserDoc']);
});

