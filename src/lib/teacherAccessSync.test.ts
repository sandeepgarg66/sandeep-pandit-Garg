import test from 'node:test';
import assert from 'node:assert/strict';
import { PROFILE_SYNC_RETRY_MESSAGE } from './authConfig.ts';
import { canAccessPanel } from './roleManagementRules.ts';
import { canAccessPrivateEducatorState } from './firestoreResilience.ts';
import {
  buildAccessTokenRefreshKey,
  createAccessSnapshotState,
  reconcileLiveTeacherStatus,
  resolveLiveAccountAccessState,
  shouldForceTokenRefreshForAccessChange,
  type LiveAccessSnapshotState
} from './teacherAccessSync.ts';

function applyUserSnapshot(
  state: LiveAccessSnapshotState,
  userDoc: Record<string, unknown> | null
): LiveAccessSnapshotState {
  return {
    ...state,
    userDocLoaded: true,
    userDocLoadFailed: false,
    userDoc
  };
}

function applyTeacherSnapshot(
  state: LiveAccessSnapshotState,
  exists: boolean,
  teacherProfileDoc: Record<string, unknown> | null
): LiveAccessSnapshotState {
  return {
    ...state,
    teacherProfileLoaded: true,
    teacherProfileLoadFailed: false,
    teacherProfileExists: exists,
    teacherProfileDoc: exists ? teacherProfileDoc : null
  };
}

function resolveBothOrders(params: {
  userDoc: Record<string, unknown> | null;
  teacherProfileExists: boolean;
  teacherProfileDoc: Record<string, unknown> | null;
  hasAdminClaim?: boolean;
}) {
  const { userDoc, teacherProfileExists, teacherProfileDoc, hasAdminClaim = false } = params;

  // Order A: users/{uid} arrives first, then teacherProfiles/{uid}
  const stateA1 = applyUserSnapshot(createAccessSnapshotState(), userDoc);
  const intermediateA = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim,
    snapshotState: stateA1
  });
  const stateA2 = applyTeacherSnapshot(stateA1, teacherProfileExists, teacherProfileDoc);
  const finalA = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim,
    snapshotState: stateA2
  });

  // Order B: teacherProfiles/{uid} arrives first, then users/{uid}
  const stateB1 = applyTeacherSnapshot(
    createAccessSnapshotState(),
    teacherProfileExists,
    teacherProfileDoc
  );
  const intermediateB = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim,
    snapshotState: stateB1
  });
  const stateB2 = applyUserSnapshot(stateB1, userDoc);
  const finalB = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim,
    snapshotState: stateB2
  });

  return { intermediateA, finalA, intermediateB, finalB };
}

test('both snapshot arrival orders converge identically for legitimate approved teacher (explicit and legacy omitted)', () => {
  const explicitCase = resolveBothOrders({
    userDoc: { role: 'teacher', accountStatus: 'Active', teacherApprovalStatus: 'Approved' },
    teacherProfileExists: true,
    teacherProfileDoc: { status: 'Approved' }
  });

  // Neither order may prematurely elevate before both docs are loaded
  assert.equal(explicitCase.intermediateA?.teacherStatus, 'Pending');
  assert.equal(explicitCase.intermediateB, null);
  assert.deepEqual(explicitCase.finalA, explicitCase.finalB);
  assert.equal(explicitCase.finalA?.verifiedRole, 'teacher');
  assert.equal(explicitCase.finalA?.accountStatus, 'Active');
  assert.equal(explicitCase.finalA?.teacherStatus, 'Approved');
  assert.equal(
    canAccessPanel({
      isAuthenticated: true,
      verifiedRole: explicitCase.finalA!.verifiedRole,
      accountStatus: explicitCase.finalA!.accountStatus,
      teacherStatus: explicitCase.finalA!.teacherStatus,
      panel: 'teacher'
    }).allowed,
    true
  );
  assert.equal(
    canAccessPrivateEducatorState({
      verifiedRole: explicitCase.finalA!.verifiedRole,
      accountStatus: explicitCase.finalA!.accountStatus,
      teacherStatus: explicitCase.finalA!.teacherStatus,
      uid: 'teacher-1'
    }),
    true
  );

  // Legacy teacher doc with omitted teacherApprovalStatus + Approved profile matches firestore.rules
  const legacyCase = resolveBothOrders({
    userDoc: { role: 'teacher', accountStatus: 'Active' },
    teacherProfileExists: true,
    teacherProfileDoc: { status: 'Approved' }
  });
  assert.equal(legacyCase.intermediateA?.teacherStatus, 'Pending');
  assert.equal(legacyCase.intermediateB, null);
  assert.deepEqual(legacyCase.finalA, legacyCase.finalB);
  assert.equal(legacyCase.finalA?.verifiedRole, 'teacher');
  assert.equal(legacyCase.finalA?.teacherStatus, 'Approved');
});

test('single Approved teacherProfile cannot elevate Pending, Rejected, Suspended, None, or null userDoc in either order', () => {
  const disallowedUserApprovals: Array<{
    value: unknown;
    expectedStatus: 'Pending' | 'Rejected' | 'Suspended';
  }> = [
    { value: 'Pending', expectedStatus: 'Pending' },
    { value: 'Rejected', expectedStatus: 'Rejected' },
    { value: 'Suspended', expectedStatus: 'Suspended' },
    { value: 'None', expectedStatus: 'Pending' },
    { value: null, expectedStatus: 'Pending' }
  ];

  for (const { value, expectedStatus } of disallowedUserApprovals) {
    const result = resolveBothOrders({
      userDoc: { role: 'teacher', accountStatus: 'Active', teacherApprovalStatus: value },
      teacherProfileExists: true,
      teacherProfileDoc: { status: 'Approved' }
    });

    assert.equal(result.intermediateB, null);
    assert.notEqual(result.intermediateA?.teacherStatus, 'Approved');
    assert.deepEqual(result.finalA, result.finalB);
    assert.equal(result.finalA?.verifiedRole, 'teacher');
    assert.equal(result.finalA?.teacherStatus, expectedStatus);
    assert.equal(
      canAccessPanel({
        isAuthenticated: true,
        verifiedRole: result.finalA!.verifiedRole,
        accountStatus: result.finalA!.accountStatus,
        teacherStatus: result.finalA!.teacherStatus,
        panel: 'teacher'
      }).allowed,
      false
    );
    assert.equal(
      canAccessPrivateEducatorState({
        verifiedRole: result.finalA!.verifiedRole,
        accountStatus: result.finalA!.accountStatus,
        teacherStatus: result.finalA!.teacherStatus,
        uid: 'teacher-1'
      }),
      false
    );
  }
});

test('Approved userDoc cannot elevate Pending, Rejected, Suspended, or invalid teacherProfile in either order', () => {
  const cases: Array<{
    profileDoc: Record<string, unknown>;
    expectedStatus: 'Pending' | 'Rejected' | 'Suspended';
  }> = [
    { profileDoc: { status: 'Pending' }, expectedStatus: 'Pending' },
    { profileDoc: { status: 'Rejected' }, expectedStatus: 'Rejected' },
    { profileDoc: { status: 'Suspended' }, expectedStatus: 'Suspended' },
    { profileDoc: { status: 'Unknown' }, expectedStatus: 'Pending' },
    { profileDoc: {}, expectedStatus: 'Pending' }
  ];

  for (const { profileDoc, expectedStatus } of cases) {
    const result = resolveBothOrders({
      userDoc: { role: 'teacher', accountStatus: 'Active', teacherApprovalStatus: 'Approved' },
      teacherProfileExists: true,
      teacherProfileDoc: profileDoc
    });
    assert.deepEqual(result.finalA, result.finalB);
    assert.equal(result.finalA?.teacherStatus, expectedStatus);
    assert.notEqual(result.finalA?.teacherStatus, 'Approved');
  }
});

test('student with stale Approved teacherProfile never receives Approved status while pending teachers retain student access', () => {
  const staleStudent = resolveBothOrders({
    userDoc: { role: 'student', accountStatus: 'Active' },
    teacherProfileExists: true,
    teacherProfileDoc: { status: 'Approved' }
  });
  assert.deepEqual(staleStudent.finalA, staleStudent.finalB);
  assert.equal(staleStudent.finalA?.verifiedRole, 'student');
  assert.equal(staleStudent.finalA?.teacherStatus, null);
  assert.equal(
    canAccessPanel({
      isAuthenticated: true,
      verifiedRole: staleStudent.finalA!.verifiedRole,
      accountStatus: staleStudent.finalA!.accountStatus,
      teacherStatus: staleStudent.finalA!.teacherStatus,
      panel: 'teacher'
    }).allowed,
    false
  );
  assert.equal(
    canAccessPanel({
      isAuthenticated: true,
      verifiedRole: staleStudent.finalA!.verifiedRole,
      accountStatus: staleStudent.finalA!.accountStatus,
      teacherStatus: staleStudent.finalA!.teacherStatus,
      panel: 'student'
    }).allowed,
    true
  );

  // Pending teacher applicant keeps student access with teacherStatus: 'Pending'
  const pendingApplicant = resolveBothOrders({
    userDoc: { role: 'student', accountStatus: 'Active', teacherApprovalStatus: 'Pending' },
    teacherProfileExists: true,
    teacherProfileDoc: { status: 'Pending' }
  });
  assert.deepEqual(pendingApplicant.finalA, pendingApplicant.finalB);
  assert.equal(pendingApplicant.finalA?.verifiedRole, 'student');
  assert.equal(pendingApplicant.finalA?.teacherStatus, 'Pending');
  assert.equal(
    canAccessPanel({
      isAuthenticated: true,
      verifiedRole: pendingApplicant.finalA!.verifiedRole,
      accountStatus: pendingApplicant.finalA!.accountStatus,
      teacherStatus: pendingApplicant.finalA!.teacherStatus,
      panel: 'student'
    }).allowed,
    true
  );
  assert.equal(
    canAccessPanel({
      isAuthenticated: true,
      verifiedRole: pendingApplicant.finalA!.verifiedRole,
      accountStatus: pendingApplicant.finalA!.accountStatus,
      teacherStatus: pendingApplicant.finalA!.teacherStatus,
      panel: 'teacher'
    }).allowed,
    false
  );

  // Pending teacher applicant even with stale Approved profile never gets Approved
  const pendingWithStaleProfile = resolveBothOrders({
    userDoc: { role: 'student', accountStatus: 'Active', teacherApprovalStatus: 'Pending' },
    teacherProfileExists: true,
    teacherProfileDoc: { status: 'Approved' }
  });
  assert.deepEqual(pendingWithStaleProfile.finalA, pendingWithStaleProfile.finalB);
  assert.equal(pendingWithStaleProfile.finalA?.verifiedRole, 'student');
  assert.equal(pendingWithStaleProfile.finalA?.teacherStatus, 'Pending');
});

test('missing teacherProfiles/{uid} strictly follows firestore.rules fallback on user.teacherApprovalStatus', () => {
  const approvedFallback = resolveBothOrders({
    userDoc: { role: 'teacher', accountStatus: 'Active', teacherApprovalStatus: 'Approved' },
    teacherProfileExists: false,
    teacherProfileDoc: null
  });
  assert.deepEqual(approvedFallback.finalA, approvedFallback.finalB);
  assert.equal(approvedFallback.finalA?.teacherStatus, 'Approved');

  for (const rawApproval of [undefined, null, 'None', 'Pending', 'Rejected', 'Suspended']) {
    const userDoc: Record<string, unknown> = { role: 'teacher', accountStatus: 'Active' };
    if (rawApproval !== undefined) {
      userDoc.teacherApprovalStatus = rawApproval;
    }
    const missingProfile = resolveBothOrders({
      userDoc,
      teacherProfileExists: false,
      teacherProfileDoc: null
    });
    assert.deepEqual(missingProfile.finalA, missingProfile.finalB);
    assert.notEqual(missingProfile.finalA?.teacherStatus, 'Approved');
  }
});

test('deleting teacherProfiles/{uid} clears stale Approved for legacy omitted or non-Approved userDocs', () => {
  // Start as approved legacy teacher (omitted teacherApprovalStatus + Approved profile)
  let state = applyUserSnapshot(createAccessSnapshotState(), {
    role: 'teacher',
    accountStatus: 'Active'
  });
  state = applyTeacherSnapshot(state, true, { status: 'Approved' });
  const initial = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: state
  });
  assert.equal(initial?.teacherStatus, 'Approved');

  // Profile is deleted -> legacy omitted userDoc must drop Approved
  state = applyTeacherSnapshot(state, false, null);
  const afterDelete = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: state
  });
  assert.equal(afterDelete?.teacherStatus, 'Pending');
  assert.equal(
    canAccessPrivateEducatorState({
      verifiedRole: afterDelete!.verifiedRole,
      accountStatus: afterDelete!.accountStatus,
      teacherStatus: afterDelete!.teacherStatus,
      uid: 'teacher-1'
    }),
    false
  );

  // Explicit userDoc Approved + deleted profile still matches firestore.rules (Approved)
  const explicitApprovedDeleted = applyUserSnapshot(state, {
    role: 'teacher',
    accountStatus: 'Active',
    teacherApprovalStatus: 'Approved'
  });
  const afterExplicitCheck = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: explicitApprovedDeleted
  });
  assert.equal(afterExplicitCheck?.teacherStatus, 'Approved');
});

test('revocation and deactivation immediately remove Approved status and block educator access', () => {
  let state = applyUserSnapshot(createAccessSnapshotState(), {
    role: 'teacher',
    accountStatus: 'Active',
    teacherApprovalStatus: 'Approved'
  });
  state = applyTeacherSnapshot(state, true, { status: 'Approved' });
  assert.equal(
    resolveLiveAccountAccessState({
      isRootOwner: false,
      hasAdminClaim: false,
      snapshotState: state
    })?.teacherStatus,
    'Approved'
  );

  // Suspended on userDoc.accountStatus even when both approval fields stay Approved
  const suspendedAccount = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: applyUserSnapshot(state, {
      role: 'teacher',
      accountStatus: 'Suspended',
      teacherApprovalStatus: 'Approved'
    })
  });
  assert.equal(suspendedAccount?.accountStatus, 'Suspended');
  assert.equal(suspendedAccount?.teacherStatus, 'Suspended');
  assert.equal(
    canAccessPanel({
      isAuthenticated: true,
      verifiedRole: suspendedAccount!.verifiedRole,
      accountStatus: suspendedAccount!.accountStatus,
      teacherStatus: suspendedAccount!.teacherStatus,
      panel: 'teacher'
    }).allowed,
    false
  );
  assert.equal(
    canAccessPrivateEducatorState({
      verifiedRole: suspendedAccount!.verifiedRole,
      accountStatus: suspendedAccount!.accountStatus,
      teacherStatus: suspendedAccount!.teacherStatus,
      uid: 'teacher-1'
    }),
    false
  );

  // Rejected on teacherProfile while userDoc stays Approved
  const rejectedProfile = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: applyTeacherSnapshot(state, true, { status: 'Rejected' })
  });
  assert.equal(rejectedProfile?.teacherStatus, 'Rejected');

  // Suspended on teacherProfile while userDoc stays Approved
  const suspendedProfile = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: applyTeacherSnapshot(state, true, { status: 'Suspended' })
  });
  assert.equal(suspendedProfile?.teacherStatus, 'Suspended');

  // Demoted to student while teacherProfile stays Approved
  const demotedToStudent = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: applyUserSnapshot(state, {
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    })
  });
  assert.equal(demotedToStudent?.verifiedRole, 'student');
  assert.equal(demotedToStudent?.teacherStatus, null);

  // Suspended student
  const suspendedStudent = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: applyUserSnapshot(createAccessSnapshotState(), {
      role: 'student',
      accountStatus: 'Suspended'
    })
  });
  assert.equal(suspendedStudent?.verifiedRole, 'student');
  assert.equal(suspendedStudent?.accountStatus, 'Suspended');
  assert.equal(suspendedStudent?.teacherStatus, 'Suspended');
});

test('listener errors fail closed without silent logout and restore cleanly on recovery', () => {
  // Teacher profile listener error drops Approved for teacher
  let teacherState = applyUserSnapshot(createAccessSnapshotState(), {
    role: 'teacher',
    accountStatus: 'Active',
    teacherApprovalStatus: 'Approved'
  });
  teacherState = applyTeacherSnapshot(teacherState, true, { status: 'Approved' });
  assert.equal(
    resolveLiveAccountAccessState({
      isRootOwner: false,
      hasAdminClaim: false,
      snapshotState: teacherState
    })?.teacherStatus,
    'Approved'
  );

  const teacherProfileErrored = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: {
      ...teacherState,
      teacherProfileLoaded: true,
      teacherProfileExists: false,
      teacherProfileDoc: null,
      teacherProfileLoadFailed: true
    }
  });
  assert.equal(teacherProfileErrored?.verifiedRole, 'teacher');
  assert.equal(teacherProfileErrored?.teacherStatus, 'Pending');
  assert.equal(
    canAccessPrivateEducatorState({
      verifiedRole: teacherProfileErrored!.verifiedRole,
      accountStatus: teacherProfileErrored!.accountStatus,
      teacherStatus: teacherProfileErrored!.teacherStatus,
      uid: 'teacher-1'
    }),
    false
  );

  // User doc listener error fails closed without silent logout
  const userDocErrored = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: {
      ...teacherState,
      userDocLoadFailed: true
    }
  });
  assert.equal(userDocErrored?.verifiedRole, null);
  assert.equal(userDocErrored?.teacherStatus, null);
  assert.equal(userDocErrored?.profileError, PROFILE_SYNC_RETRY_MESSAGE);
  assert.equal(userDocErrored?.shouldSilentLogout, false);

  // Recovery restores legitimate access
  const recovered = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: applyUserSnapshot(
      { ...teacherState, userDocLoadFailed: true },
      { role: 'teacher', accountStatus: 'Active', teacherApprovalStatus: 'Approved' }
    )
  });
  assert.equal(recovered?.verifiedRole, 'teacher');
  assert.equal(recovered?.teacherStatus, 'Approved');
  assert.equal(recovered?.profileError, null);
});

test('verified root owner and admin claim stay intact while never elevating non-admin teacherStatus', () => {
  const ownerResolution = resolveLiveAccountAccessState({
    isRootOwner: true,
    hasAdminClaim: false,
    snapshotState: {
      ...createAccessSnapshotState(),
      userDocLoadFailed: true,
      teacherProfileLoadFailed: true
    }
  });
  assert.equal(ownerResolution?.verifiedRole, 'admin');
  assert.equal(ownerResolution?.accountStatus, 'Active');
  assert.equal(ownerResolution?.teacherStatus, null);
  assert.equal(ownerResolution?.profileError, null);

  const adminWithClaimNoDbRole = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: true,
    snapshotState: applyTeacherSnapshot(
      applyUserSnapshot(createAccessSnapshotState(), { accountStatus: 'Active' }),
      true,
      { status: 'Approved' }
    )
  });
  assert.equal(adminWithClaimNoDbRole?.verifiedRole, 'admin');
  assert.equal(adminWithClaimNoDbRole?.teacherStatus, null);

  const studentWithStaleClaimAndProfile = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: true,
    snapshotState: applyTeacherSnapshot(
      applyUserSnapshot(createAccessSnapshotState(), { role: 'student', accountStatus: 'Active' }),
      true,
      { status: 'Approved' }
    )
  });
  assert.equal(studentWithStaleClaimAndProfile?.verifiedRole, 'student');
  assert.equal(studentWithStaleClaimAndProfile?.teacherStatus, null);
});

test('user switching with fresh snapshot state isolates late snapshots from previous account', () => {
  // User A was an approved teacher
  let userAState = applyUserSnapshot(createAccessSnapshotState(), {
    role: 'teacher',
    accountStatus: 'Active',
    teacherApprovalStatus: 'Approved'
  });
  userAState = applyTeacherSnapshot(userAState, true, { status: 'Approved' });
  const userAResolution = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: userAState
  });
  assert.equal(userAResolution?.verifiedRole, 'teacher');
  assert.equal(userAResolution?.teacherStatus, 'Approved');

  // Switch to User B (student) with a fresh epoch state
  let userBState = createAccessSnapshotState();
  userBState = applyUserSnapshot(userBState, { role: 'student', accountStatus: 'Active' });
  userBState = applyTeacherSnapshot(userBState, false, null);
  const userBResolution = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: userBState
  });
  assert.equal(userBResolution?.verifiedRole, 'student');
  assert.equal(userBResolution?.teacherStatus, null);

  // Even if User A's stale Approved profile were somehow written to User B's snapshotState,
  // User B's role='student' still cannot gain teacher Approved access
  const leakedProfileIntoUserB = resolveLiveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    snapshotState: applyTeacherSnapshot(userBState, true, { status: 'Approved' })
  });
  assert.equal(leakedProfileIntoUserB?.verifiedRole, 'student');
  assert.equal(leakedProfileIntoUserB?.teacherStatus, null);

  // Direct reconcile check confirms null role never returns Approved
  assert.equal(
    reconcileLiveTeacherStatus({
      role: null,
      accountStatus: 'Active',
      userDoc: null,
      teacherProfileLoaded: true,
      teacherProfileExists: true,
      teacherProfileDoc: { status: 'Approved' }
    }),
    null
  );
});

test('token refresh guard skips initial load and unrelated updates, refreshes only on real access changes', () => {
  const approvedKey = buildAccessTokenRefreshKey({
    verifiedRole: 'teacher',
    accountStatus: 'Active',
    teacherStatus: 'Approved'
  });
  const suspendedKey = buildAccessTokenRefreshKey({
    verifiedRole: 'teacher',
    accountStatus: 'Active',
    teacherStatus: 'Suspended'
  });
  const studentKey = buildAccessTokenRefreshKey({
    verifiedRole: 'student',
    accountStatus: 'Active',
    teacherStatus: null
  });

  assert.equal(shouldForceTokenRefreshForAccessChange(null, approvedKey), false);
  assert.equal(shouldForceTokenRefreshForAccessChange(approvedKey, approvedKey), false);
  assert.equal(shouldForceTokenRefreshForAccessChange(approvedKey, suspendedKey), true);
  assert.equal(shouldForceTokenRefreshForAccessChange(approvedKey, studentKey), true);
  assert.equal(shouldForceTokenRefreshForAccessChange(studentKey, approvedKey), true);
});
