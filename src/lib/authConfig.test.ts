import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFILE_SYNC_RETRY_MESSAGE,
  buildOnboardingPayloads,
  getEnabledAuthProviders,
  hasPasswordProviderLinked,
  isEmailPasswordAuthEnabled,
  resolveAccountAccessState
} from './authConfig';

function assertNoUndefinedValues(obj: unknown, path = 'root'): void {
  if (obj === null || typeof obj !== 'object') {
    assert.notEqual(obj, undefined, `Unexpected undefined at ${path}`);
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, index) => assertNoUndefinedValues(item, `${path}[${index}]`));
    return;
  }
  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    assert.notEqual(val, undefined, `Unexpected undefined key "${key}" at ${path}.${key}`);
    assert.equal(Object.prototype.hasOwnProperty.call(obj, key), true);
    if (val !== null && typeof val === 'object') {
      assertNoUndefinedValues(val, `${path}.${key}`);
    }
  }
}

test('isEmailPasswordAuthEnabled defaults strictly to false (Google-only) unless explicitly true', () => {
  assert.equal(isEmailPasswordAuthEnabled(undefined), false);
  assert.equal(isEmailPasswordAuthEnabled(''), false);
  assert.equal(isEmailPasswordAuthEnabled('false'), false);
  assert.equal(isEmailPasswordAuthEnabled('0'), false);
  assert.equal(isEmailPasswordAuthEnabled('1'), false);
  assert.equal(isEmailPasswordAuthEnabled('yes'), false);
  assert.equal(isEmailPasswordAuthEnabled(false), false);

  assert.equal(isEmailPasswordAuthEnabled('true'), true);
  assert.equal(isEmailPasswordAuthEnabled(' TRUE '), true);
  assert.equal(isEmailPasswordAuthEnabled(true), true);

  assert.deepEqual(getEnabledAuthProviders(undefined), { google: true, emailPassword: false });
  assert.deepEqual(getEnabledAuthProviders('true'), { google: true, emailPassword: true });
});

test('hasPasswordProviderLinked checks providerData safely for Google-only vs password accounts', () => {
  assert.equal(hasPasswordProviderLinked(null), false);
  assert.equal(hasPasswordProviderLinked(undefined), false);
  assert.equal(hasPasswordProviderLinked([]), false);
  assert.equal(hasPasswordProviderLinked([{ providerId: 'google.com' }]), false);
  assert.equal(
    hasPasswordProviderLinked([{ providerId: 'google.com' }, { providerId: 'password' }]),
    true
  );
});

test('buildOnboardingPayloads omits undefined Firestore fields for student & teacher optional inputs', () => {
  const studentPayloads = buildOnboardingPayloads({
    uid: 'stu_123',
    name: 'Aarav Sharma',
    email: 'aarav@example.com',
    photoURL: null,
    requestedTrack: 'student',
    qualification: undefined,
    specialization: undefined,
    nowIso: '2026-12-15T10:00:00.000Z'
  });

  assert.equal(studentPayloads.finalRole, 'student');
  assert.equal(studentPayloads.isTeacherRequest, false);
  assert.equal(studentPayloads.teacherProfileDoc, null);
  assertNoUndefinedValues(studentPayloads.userDoc, 'student.userDoc');
  assertNoUndefinedValues(studentPayloads.studentProfileDoc, 'student.studentProfileDoc');
  assert.equal('qualification' in studentPayloads.userDoc, false);
  assert.equal('specialization' in studentPayloads.userDoc, false);
  assert.equal('appliedAt' in studentPayloads.userDoc, false);

  const teacherOmittedOptional = buildOnboardingPayloads({
    uid: 'tch_123',
    name: 'Meera Verma',
    email: 'meera@example.com',
    requestedTrack: 'teacher',
    qualification: '   ',
    specialization: '',
    nowIso: '2026-12-15T10:00:00.000Z'
  });

  assert.equal(teacherOmittedOptional.finalRole, 'student');
  assert.equal(teacherOmittedOptional.isTeacherRequest, true);
  assert.equal(teacherOmittedOptional.userDoc.teacherApprovalStatus, 'Pending');
  assert.equal(teacherOmittedOptional.userDoc.qualification, 'Academic Faculty');
  assert.equal(teacherOmittedOptional.userDoc.specialization, 'General Studies & CSAT');
  assert.ok(teacherOmittedOptional.teacherProfileDoc);
  assert.equal(teacherOmittedOptional.teacherProfileDoc.status, 'Pending');
  assertNoUndefinedValues(teacherOmittedOptional.userDoc, 'teacher.userDoc');
  assertNoUndefinedValues(teacherOmittedOptional.studentProfileDoc, 'teacher.studentProfileDoc');
  assertNoUndefinedValues(teacherOmittedOptional.teacherProfileDoc, 'teacher.teacherProfileDoc');
});

test('resolveAccountAccessState handles missing profile, load failures without silent logout, teacher pending, suspension, and roles', () => {
  // Missing users/{uid} doc -> prompt RoleSelectionModal without logout
  const missingUser = resolveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    userDoc: null
  });
  assert.equal(missingUser.verifiedRole, null);
  assert.equal(missingUser.needsRoleSelection, true);
  assert.equal(missingUser.shouldSilentLogout, false);
  assert.equal(missingUser.profileError, null);

  // Transient Firestore lookup failure -> stay signed in, show retry banner
  const loadError = resolveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    userDoc: null,
    userDocLoadFailed: true
  });
  assert.equal(loadError.verifiedRole, null);
  assert.equal(loadError.needsRoleSelection, false);
  assert.equal(loadError.shouldSilentLogout, false);
  assert.equal(loadError.profileError, PROFILE_SYNC_RETRY_MESSAGE);

  // Pending Teacher applicant -> remains verified student with Pending status
  const pendingTeacher = resolveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    userDoc: { role: 'student', teacherApprovalStatus: 'Pending', accountStatus: 'Active' },
    teacherProfileDoc: { status: 'Pending' }
  });
  assert.equal(pendingTeacher.verifiedRole, 'student');
  assert.equal(pendingTeacher.teacherStatus, 'Pending');
  assert.equal(pendingTeacher.needsRoleSelection, false);
  assert.equal(pendingTeacher.shouldSilentLogout, false);

  // Approved Teacher -> verified teacher role, defaults to student landing unless already in teacher panel
  const approvedTeacherDefault = resolveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    userDoc: { role: 'teacher', teacherApprovalStatus: 'Pending', accountStatus: 'Active' },
    teacherProfileDoc: { status: 'Approved' }
  });
  assert.equal(approvedTeacherDefault.verifiedRole, 'teacher');
  assert.equal(approvedTeacherDefault.teacherStatus, 'Approved');
  assert.equal(approvedTeacherDefault.preferredPanelRole, 'student');
  assert.equal(approvedTeacherDefault.shouldSilentLogout, false);

  const approvedTeacherInPanel = resolveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    userDoc: { role: 'teacher', teacherApprovalStatus: 'Pending', accountStatus: 'Active' },
    teacherProfileDoc: { status: 'Approved' },
    previousPanelRole: 'teacher'
  });
  assert.equal(approvedTeacherInPanel.preferredPanelRole, 'teacher');

  // Suspended Student -> preserves role but marks accountStatus Suspended (no silent logout)
  const suspendedUser = resolveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim: false,
    userDoc: { role: 'student', accountStatus: 'Suspended' }
  });
  assert.equal(suspendedUser.verifiedRole, 'student');
  assert.equal(suspendedUser.accountStatus, 'Suspended');
  assert.equal(suspendedUser.shouldSilentLogout, false);

  // Verified Root Owner -> admin
  const owner = resolveAccountAccessState({
    isRootOwner: true,
    hasAdminClaim: false,
    userDoc: null
  });
  assert.equal(owner.verifiedRole, 'admin');
  assert.equal(owner.accountStatus, 'Active');
  assert.equal(owner.shouldSilentLogout, false);
});
