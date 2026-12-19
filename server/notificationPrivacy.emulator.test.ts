import fs from 'node:fs';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc
} from 'firebase/firestore';

/**
 * Local Firestore Emulator test suite for Phase 30 notification privacy.
 * Runs exclusively against loopback with a demo- project ID and real firestore.rules.
 */
const PROJECT_ID = 'demo-sanskar-narutoquiz-notif-privacy';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const OWNER_EMAIL = 'sandeepgarg6375494692@gmail.com';

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const [EMULATOR_HOSTNAME, EMULATOR_PORT_STR] = EMULATOR_HOST.split(':');
const EMULATOR_PORT = EMULATOR_PORT_STR ? Number(EMULATOR_PORT_STR) : 8080;

if (!['127.0.0.1', 'localhost', '::1'].includes(EMULATOR_HOSTNAME)) {
  throw new Error(
    `Refusing to run notification privacy emulator tests against non-loopback host: ${EMULATOR_HOSTNAME}`
  );
}

let testEnv: RulesTestEnvironment;

const LEGACY_ACTIVE_ALL_ID = 'notif-tch-rej-legacy-1';
const LEGACY_INACTIVE_TEACHERS_ID = 'notif-tch-legacy-inactive-2';
const APPLICANT_UID = 'rejected-applicant-1';
const PRIVATE_REASON = 'Document mismatch confidential 9981';

async function seedFixtures() {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await Promise.all([
      setDoc(doc(db, 'users', 'student-1'), {
        id: 'student-1',
        uid: 'student-1',
        email: 'student1@example.com',
        role: 'student',
        accountStatus: 'Active'
      }),
      setDoc(doc(db, 'users', 'suspended-student'), {
        id: 'suspended-student',
        uid: 'suspended-student',
        email: 'suspended-student@example.com',
        role: 'student',
        accountStatus: 'Suspended'
      }),
      setDoc(doc(db, 'users', 'suspended-admin'), {
        id: 'suspended-admin',
        uid: 'suspended-admin',
        email: 'suspended-admin@example.com',
        role: 'admin',
        accountStatus: 'Suspended'
      }),
      setDoc(doc(db, 'users', 'pending-teacher'), {
        id: 'pending-teacher',
        uid: 'pending-teacher',
        email: 'pending@example.com',
        role: 'teacher',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Pending'
      }),
      setDoc(doc(db, 'teacherProfiles', 'pending-teacher'), {
        id: 'pending-teacher',
        name: 'Pending Educator',
        email: 'pending@example.com',
        status: 'Pending'
      }),
      setDoc(doc(db, 'users', 'approved-teacher'), {
        id: 'approved-teacher',
        uid: 'approved-teacher',
        email: 'teacher@example.com',
        role: 'teacher',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Approved'
      }),
      setDoc(doc(db, 'teacherProfiles', 'approved-teacher'), {
        id: 'approved-teacher',
        name: 'Approved Educator',
        email: 'teacher@example.com',
        status: 'Approved'
      }),
      setDoc(doc(db, 'users', 'admin-1'), {
        id: 'admin-1',
        uid: 'admin-1',
        email: 'admin1@example.com',
        role: 'admin',
        accountStatus: 'Active'
      }),
      setDoc(doc(db, 'users', APPLICANT_UID), {
        id: APPLICANT_UID,
        uid: APPLICANT_UID,
        email: 'applicant@example.com',
        role: 'student',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Rejected',
        rejectionReason: PRIVATE_REASON
      }),
      setDoc(doc(db, 'teacherProfiles', APPLICANT_UID), {
        id: APPLICANT_UID,
        name: 'Legacy Applicant',
        email: 'applicant@example.com',
        status: 'Rejected',
        rejectionReason: PRIVATE_REASON
      }),
      // Legacy private teacher rejection announcement previously addressed to 'All'
      setDoc(doc(db, 'notifications', LEGACY_ACTIVE_ALL_ID), {
        id: LEGACY_ACTIVE_ALL_ID,
        title: 'Teacher Request Update (Legacy Applicant)',
        message: `Teacher Access Request for applicant@example.com was declined. Reason: ${PRIVATE_REASON}.`,
        targetAudience: 'All',
        type: 'warning',
        createdAt: '01 Dec 2026',
        isActive: true,
        bannerDisplay: false
      }),
      // Legacy inactive/historical teacher announcement
      setDoc(doc(db, 'notifications', LEGACY_INACTIVE_TEACHERS_ID), {
        id: LEGACY_INACTIVE_TEACHERS_ID,
        title: 'Teacher Access Approved (Legacy Applicant)',
        message: 'Educator privileges approved for applicant@example.com.',
        targetAudience: 'Teachers',
        type: 'celebration',
        createdAt: '02 Dec 2026',
        isActive: false,
        bannerDisplay: false
      }),
      // Public homepage settings remain readable
      setDoc(doc(db, 'platformSettings', 'global'), {
        enforceOneAttempt: true,
        enforceOptionE: true,
        enableNegativeMarkingDefault: true,
        defaultNegativeMarkPenalty: 0.33,
        bannerAnnouncement: 'Public Notice',
        isBannerActive: true
      })
    ]);
  });
}

before(async () => {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: EMULATOR_HOSTNAME,
      port: EMULATOR_PORT
    }
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedFixtures();
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

test('Legacy private notifications are denied to anonymous, suspended, student, and teacher readers', async () => {
  const anonDb = testEnv.unauthenticatedContext().firestore();
  const suspendedStudentDb = testEnv.authenticatedContext('suspended-student').firestore();
  const suspendedAdminDb = testEnv
    .authenticatedContext('suspended-admin', { admin: true, role: 'admin' })
    .firestore();
  const studentDb = testEnv.authenticatedContext('student-1').firestore();
  const pendingTeacherDb = testEnv.authenticatedContext('pending-teacher').firestore();
  const approvedTeacherDb = testEnv.authenticatedContext('approved-teacher').firestore();
  const applicantDb = testEnv.authenticatedContext(APPLICANT_UID).firestore();

  const nonAdminContexts = [
    anonDb,
    suspendedStudentDb,
    suspendedAdminDb,
    studentDb,
    pendingTeacherDb,
    approvedTeacherDb,
    applicantDb
  ];

  for (const db of nonAdminContexts) {
    await assertFails(getDoc(doc(db, 'notifications', LEGACY_ACTIVE_ALL_ID)));
    await assertFails(getDoc(doc(db, 'notifications', LEGACY_INACTIVE_TEACHERS_ID)));
    await assertFails(getDocs(collection(db, 'notifications')));
  }

  // Non-admins also cannot create, update, or delete notifications
  await assertFails(
    setDoc(doc(studentDb, 'notifications', 'notif-forged'), {
      id: 'notif-forged',
      title: 'Forged',
      message: 'Should fail',
      targetAudience: 'All',
      isActive: true
    })
  );
  await assertFails(updateDoc(doc(approvedTeacherDb, 'notifications', LEGACY_ACTIVE_ALL_ID), { isActive: false }));
  await assertFails(deleteDoc(doc(approvedTeacherDb, 'notifications', LEGACY_ACTIVE_ALL_ID)));

  // Public homepage platformSettings doc get remains accessible
  await assertSucceeds(getDoc(doc(anonDb, 'platformSettings', 'global')));
  await assertSucceeds(getDoc(doc(studentDb, 'platformSettings', 'global')));
});

test('Active admin and verified root owner retain full /notifications management including inactive history and delete', async () => {
  const adminDb = testEnv.authenticatedContext('admin-1').firestore();
  const ownerDb = testEnv
    .authenticatedContext('root-owner-uid', { email: OWNER_EMAIL, email_verified: true })
    .firestore();

  for (const db of [adminDb, ownerDb]) {
    const activeDoc = await assertSucceeds(getDoc(doc(db, 'notifications', LEGACY_ACTIVE_ALL_ID)));
    assert.equal(activeDoc.exists(), true);
    const inactiveDoc = await assertSucceeds(getDoc(doc(db, 'notifications', LEGACY_INACTIVE_TEACHERS_ID)));
    assert.equal(inactiveDoc.data()?.isActive, false);
    const listSnap = await assertSucceeds(getDocs(collection(db, 'notifications')));
    assert.equal(listSnap.size, 2);
  }

  // Admin create, update (toggle active), and delete
  await assertSucceeds(
    setDoc(doc(adminDb, 'notifications', 'notif-admin-1'), {
      id: 'notif-admin-1',
      title: 'Admin Update',
      message: 'General schedule notice',
      targetAudience: 'All',
      isActive: true
    })
  );
  await assertSucceeds(updateDoc(doc(adminDb, 'notifications', 'notif-admin-1'), { isActive: false }));
  await assertSucceeds(deleteDoc(doc(adminDb, 'notifications', 'notif-admin-1')));
});

test('Private rejectionReason on users and teacherProfiles stays restricted to owner and admin only', async () => {
  const anonDb = testEnv.unauthenticatedContext().firestore();
  const studentDb = testEnv.authenticatedContext('student-1').firestore();
  const teacherDb = testEnv.authenticatedContext('approved-teacher').firestore();
  const applicantDb = testEnv.authenticatedContext(APPLICANT_UID).firestore();
  const adminDb = testEnv.authenticatedContext('admin-1').firestore();

  // Public/other users cannot read applicant's teacherProfiles or users doc
  for (const db of [anonDb, studentDb, teacherDb]) {
    await assertFails(getDoc(doc(db, 'teacherProfiles', APPLICANT_UID)));
    await assertFails(getDocs(collection(db, 'teacherProfiles')));
    await assertFails(getDoc(doc(db, 'users', APPLICANT_UID)));
  }

  // Applicant can read their own private rejectionReason path
  const ownUser = await assertSucceeds(getDoc(doc(applicantDb, 'users', APPLICANT_UID)));
  assert.equal(ownUser.data()?.rejectionReason, PRIVATE_REASON);
  const ownTeacher = await assertSucceeds(getDoc(doc(applicantDb, 'teacherProfiles', APPLICANT_UID)));
  assert.equal(ownTeacher.data()?.rejectionReason, PRIVATE_REASON);

  // Admin can read applicant's profile
  const adminView = await assertSucceeds(getDoc(doc(adminDb, 'teacherProfiles', APPLICANT_UID)));
  assert.equal(adminView.data()?.rejectionReason, PRIVATE_REASON);
});
