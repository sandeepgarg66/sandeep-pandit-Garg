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
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { buildOnboardingPayloads } from '../src/lib/authConfig.ts';
import { stripUndefinedDeep } from '../src/lib/questionPersistence.ts';

const PROJECT_ID = 'demo-sanskar-narutoquiz-prefs';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const SETTINGS_COMPONENT_PATH = path.resolve(
  process.cwd(),
  'src/components/StudentPanel/StudentProfileSettings.tsx'
);
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const [EMULATOR_HOSTNAME, EMULATOR_PORT_STR] = EMULATOR_HOST.split(':');

const DEFAULT_EXAM_TARGET = 'UPSC CSE & State PSC Prelims';
const DEFAULT_NOTIFICATIONS_ENABLED = true;

let testEnv: RulesTestEnvironment;

function buildPreferencesMergePayload(params: {
  uid: string;
  existingData?: Record<string, unknown> | null;
  authEmail?: string | null;
  fallbackEmail?: string | null;
  name: string;
  examTarget?: string | null;
  notificationsEnabled?: boolean | null;
  nowIso?: string;
}) {
  const existing =
    params.existingData && typeof params.existingData === 'object' ? params.existingData : {};
  const trimmedName = params.name.trim().slice(0, 120);
  const existingId = typeof existing.id === 'string' ? existing.id : params.uid;
  const existingUid = typeof existing.uid === 'string' ? existing.uid : params.uid;
  const existingEmail = typeof existing.email === 'string' ? existing.email.trim() : '';
  const fallbackAuthEmail = typeof params.authEmail === 'string' ? params.authEmail.trim() : '';
  const fallbackUiEmail = typeof params.fallbackEmail === 'string' ? params.fallbackEmail.trim() : '';
  const resolvedEmail = (existingEmail || fallbackAuthEmail || fallbackUiEmail || '').slice(0, 256);

  const existingRole = existing.role;
  const resolvedRole =
    existingRole === 'admin' || existingRole === 'teacher' || existingRole === 'student'
      ? existingRole
      : 'student';

  const resolvedExamTarget =
    typeof params.examTarget === 'string' && params.examTarget.trim()
      ? params.examTarget.trim()
      : DEFAULT_EXAM_TARGET;

  const resolvedNotifications =
    typeof params.notificationsEnabled === 'boolean'
      ? params.notificationsEnabled
      : DEFAULT_NOTIFICATIONS_ENABLED;

  return stripUndefinedDeep({
    id: existingId,
    uid: existingUid,
    email: resolvedEmail,
    role: resolvedRole,
    name: trimmedName,
    displayName: trimmedName,
    examTarget: resolvedExamTarget,
    notificationsEnabled: resolvedNotifications,
    updatedAt: params.nowIso || new Date().toISOString()
  });
}

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  }
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: EMULATOR_HOSTNAME || '127.0.0.1',
      port: EMULATOR_PORT_STR ? Number(EMULATOR_PORT_STR) : 8080
    }
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  await testEnv.cleanup();
});

test('New student login/onboarding, saving target & notification preferences, and reload persistence pass Firestore rules', async () => {
  const uid = 'student-new-1';
  const ctx = testEnv.authenticatedContext(uid, {
    email: 'newstudent@example.com',
    email_verified: true
  });
  const db = ctx.firestore();

  const { userDoc, studentProfileDoc } = buildOnboardingPayloads({
    uid,
    name: 'Aarav Sharma',
    email: 'newstudent@example.com',
    photoURL: '',
    requestedTrack: 'student',
    isRootOwner: false,
    qualification: undefined,
    specialization: undefined,
    nowIso: '2026-01-01T00:00:00.000Z'
  });

  // 1. New account onboarding writes must satisfy Firestore rules cleanly
  await assertSucceeds(setDoc(doc(db, 'users', uid), userDoc, { merge: true }));
  await assertSucceeds(setDoc(doc(db, 'studentProfiles', uid), studentProfileDoc));

  // Initial load before saving preferences has no examTarget or notificationsEnabled
  const initialSnap = await assertSucceeds(getDoc(doc(db, 'users', uid)));
  assert.equal(initialSnap.exists(), true);
  assert.equal(initialSnap.data()?.examTarget, undefined);
  assert.equal(initialSnap.data()?.notificationsEnabled, undefined);

  // 2. User updates examTarget + disables notifications in StudentProfileSettings
  const savePayload = buildPreferencesMergePayload({
    uid,
    existingData: initialSnap.data() as Record<string, unknown>,
    authEmail: 'newstudent@example.com',
    name: 'Aarav S. Sharma',
    examTarget: 'Defense (CDS, NDA, AFCAT)',
    notificationsEnabled: false,
    nowIso: '2026-01-02T00:00:00.000Z'
  });

  await assertSucceeds(setDoc(doc(db, 'users', uid), savePayload, { merge: true }));

  // 3. Simulate reload with fresh authenticated context reading users/{uid}
  const reloadCtx = testEnv.authenticatedContext(uid, {
    email: 'newstudent@example.com',
    email_verified: true
  });
  const reloadSnap = await assertSucceeds(getDoc(doc(reloadCtx.firestore(), 'users', uid)));
  const reloaded = reloadSnap.data();
  assert.equal(reloaded?.examTarget, 'Defense (CDS, NDA, AFCAT)');
  assert.equal(reloaded?.notificationsEnabled, false);
  assert.equal(reloaded?.name, 'Aarav S. Sharma');
  assert.equal(reloaded?.role, 'student');
  assert.equal(reloaded?.accountStatus, 'Active');
  assert.equal(reloaded?.teacherApprovalStatus, 'None');
});

test('Old accounts (missing uid/prefs, legacy custom id, empty role, approved teacher, or missing users doc) persist preferences cleanly under rules', async () => {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const adminDb = ctx.firestore();
    // Old student missing uid, examTarget, notificationsEnabled, accountStatus, updatedAt
    await setDoc(doc(adminDb, 'users', 'old-stu-minimal'), {
      id: 'old-stu-minimal',
      email: 'oldmin@example.com',
      role: 'student',
      name: 'Old Minimal Student'
    });

    // Old account with legacy custom `id` != uid and blank `role`
    await setDoc(doc(adminDb, 'users', 'old-stu-legacy-id'), {
      id: 'legacy-record-007',
      uid: 'old-stu-legacy-id',
      email: 'oldlegacy@example.com',
      role: '',
      name: 'Legacy Custom ID User'
    });

    // Existing approved teacher saving StudentProfileSettings preferences
    await setDoc(doc(adminDb, 'users', 'old-teacher-approved'), {
      id: 'old-teacher-approved',
      uid: 'old-teacher-approved',
      email: 'teacher@example.com',
      role: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved',
      name: 'Approved Teacher'
    });
    await setDoc(doc(adminDb, 'teacherProfiles', 'old-teacher-approved'), {
      id: 'old-teacher-approved',
      name: 'Approved Teacher',
      email: 'teacher@example.com',
      status: 'Approved'
    });
  });

  // Case 1: Old minimal student saves preferences & login timestamp
  const minDb = testEnv.authenticatedContext('old-stu-minimal').firestore();
  await assertSucceeds(
    setDoc(
      doc(minDb, 'users', 'old-stu-minimal'),
      stripUndefinedDeep({
        uid: 'old-stu-minimal',
        id: 'old-stu-minimal',
        email: 'oldmin@example.com',
        role: 'student',
        lastLoginAt: '2026-01-02T00:00:00.000Z'
      }),
      { merge: true }
    )
  );
  const minSnap = await assertSucceeds(getDoc(doc(minDb, 'users', 'old-stu-minimal')));
  const minPrefPayload = buildPreferencesMergePayload({
    uid: 'old-stu-minimal',
    existingData: minSnap.data() as Record<string, unknown>,
    name: 'Old Minimal Updated',
    examTarget: 'Judicial Services Examination',
    notificationsEnabled: false
  });
  await assertSucceeds(setDoc(doc(minDb, 'users', 'old-stu-minimal'), minPrefPayload, { merge: true }));
  const minReloaded = (await assertSucceeds(getDoc(doc(minDb, 'users', 'old-stu-minimal')))).data();
  assert.equal(minReloaded?.examTarget, 'Judicial Services Examination');
  assert.equal(minReloaded?.notificationsEnabled, false);
  assert.equal(minReloaded?.uid, 'old-stu-minimal');

  // Case 2: Old account with custom legacy `id` and blank `role`
  const legDb = testEnv.authenticatedContext('old-stu-legacy-id').firestore();
  const legSnap = await assertSucceeds(getDoc(doc(legDb, 'users', 'old-stu-legacy-id')));
  const legPayload = buildPreferencesMergePayload({
    uid: 'old-stu-legacy-id',
    existingData: legSnap.data() as Record<string, unknown>,
    name: 'Legacy Upgraded Student',
    examTarget: 'SSC CGL & Tier 1/2 Exams',
    notificationsEnabled: true
  });
  assert.equal(legPayload.id, 'legacy-record-007');
  assert.equal(legPayload.role, 'student');
  await assertSucceeds(setDoc(doc(legDb, 'users', 'old-stu-legacy-id'), legPayload, { merge: true }));

  // Overwriting legacy id or escalating blank role to teacher/admin must fail rules
  await assertFails(
    setDoc(
      doc(legDb, 'users', 'old-stu-legacy-id'),
      { ...legPayload, id: 'old-stu-legacy-id' },
      { merge: true }
    )
  );
  await assertFails(
    setDoc(
      doc(legDb, 'users', 'old-stu-legacy-id'),
      { ...legPayload, role: 'teacher' },
      { merge: true }
    )
  );

  // Case 3: Approved teacher preserves teacher role & approval status
  const tchDb = testEnv.authenticatedContext('old-teacher-approved').firestore();
  const tchSnap = await assertSucceeds(getDoc(doc(tchDb, 'users', 'old-teacher-approved')));
  const tchPayload = buildPreferencesMergePayload({
    uid: 'old-teacher-approved',
    existingData: tchSnap.data() as Record<string, unknown>,
    name: 'Approved Teacher Updated',
    examTarget: 'UPSC CSE & State PSC Prelims',
    notificationsEnabled: false
  });
  await assertSucceeds(
    setDoc(doc(tchDb, 'users', 'old-teacher-approved'), tchPayload, { merge: true })
  );
  const tchReloaded = (
    await assertSucceeds(getDoc(doc(tchDb, 'users', 'old-teacher-approved')))
  ).data();
  assert.equal(tchReloaded?.role, 'teacher');
  assert.equal(tchReloaded?.teacherApprovalStatus, 'Approved');
  assert.equal(tchReloaded?.notificationsEnabled, false);

  // Case 4: User without an existing users/{uid} document creates one cleanly
  const missingDb = testEnv.authenticatedContext('auth-only-user').firestore();
  const missingPayload = buildPreferencesMergePayload({
    uid: 'auth-only-user',
    existingData: null,
    authEmail: 'authonly@example.com',
    name: 'Auth Only Candidate',
    examTarget: 'Defense (CDS, NDA, AFCAT)',
    notificationsEnabled: false
  });
  await assertSucceeds(setDoc(doc(missingDb, 'users', 'auth-only-user'), missingPayload, { merge: true }));
  const createdSnap = await assertSucceeds(getDoc(doc(missingDb, 'users', 'auth-only-user')));
  assert.equal(createdSnap.data()?.examTarget, 'Defense (CDS, NDA, AFCAT)');
  assert.equal(createdSnap.data()?.notificationsEnabled, false);
});

test('Undefined fields are stripped/defaulted before Firestore writes and leaderboard sync enforces 120-char cap and active status', async () => {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const adminDb = ctx.firestore();
    await setDoc(doc(adminDb, 'users', 'stu-lb'), {
      id: 'stu-lb',
      uid: 'stu-lb',
      email: 'lb@example.com',
      role: 'student',
      accountStatus: 'Active',
      name: 'Initial Name'
    });
    await setDoc(doc(adminDb, 'leaderboardEntries', 'stu-lb'), {
      id: 'stu-lb',
      studentId: 'stu-lb',
      name: 'Initial Name',
      lifetimePoints: 100,
      dailyPoints: 20,
      weeklyPoints: 50,
      testsAttempted: 2,
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    await setDoc(doc(adminDb, 'users', 'stu-suspended'), {
      id: 'stu-suspended',
      uid: 'stu-suspended',
      email: 'susp@example.com',
      role: 'student',
      accountStatus: 'Suspended',
      name: 'Suspended Student'
    });
  });

  const stuDb = testEnv.authenticatedContext('stu-lb').firestore();
  const payloadWithUndefined = buildPreferencesMergePayload({
    uid: 'stu-lb',
    existingData: { id: 'stu-lb', uid: 'stu-lb', role: 'student' },
    authEmail: undefined,
    fallbackEmail: null,
    name: '  Valid Updated Name  ',
    examTarget: undefined,
    notificationsEnabled: undefined
  });

  // Assert zero undefined keys remain anywhere in payload
  for (const [k, v] of Object.entries(payloadWithUndefined)) {
    assert.notEqual(v, undefined, `Field ${k} must not be undefined`);
  }
  assert.equal(payloadWithUndefined.examTarget, DEFAULT_EXAM_TARGET);
  assert.equal(payloadWithUndefined.notificationsEnabled, DEFAULT_NOTIFICATIONS_ENABLED);
  assert.equal(payloadWithUndefined.email, '');

  await assertSucceeds(setDoc(doc(stuDb, 'users', 'stu-lb'), payloadWithUndefined, { merge: true }));

  // Valid <=120 char leaderboard name update succeeds
  await assertSucceeds(
    updateDoc(doc(stuDb, 'leaderboardEntries', 'stu-lb'), {
      name: 'Valid Updated Name',
      updatedAt: '2026-01-03T00:00:00.000Z'
    })
  );

  // Oversized >120 char name is rejected by isValidLeaderboardEntry rules (why StudentProfileSettings enforces maxLength 120)
  await assertFails(
    updateDoc(doc(stuDb, 'leaderboardEntries', 'stu-lb'), {
      name: 'A'.repeat(121),
      updatedAt: '2026-01-03T00:00:00.000Z'
    })
  );

  // Suspended user cannot mutate preferences
  const suspDb = testEnv.authenticatedContext('stu-suspended').firestore();
  await assertFails(
    setDoc(
      doc(suspDb, 'users', 'stu-suspended'),
      buildPreferencesMergePayload({
        uid: 'stu-suspended',
        existingData: { id: 'stu-suspended', uid: 'stu-suspended', role: 'student' },
        name: 'Suspended Student',
        examTarget: 'Defense (CDS, NDA, AFCAT)',
        notificationsEnabled: false
      }),
      { merge: true }
    )
  );
});

test('User switch / sign-out blocks cross-account stale writes in Firestore rules and StudentProfileSettings clears & guards stale state', async () => {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const adminDb = ctx.firestore();
    await setDoc(doc(adminDb, 'users', 'user-a'), {
      id: 'user-a',
      uid: 'user-a',
      email: 'a@example.com',
      role: 'student',
      accountStatus: 'Active',
      examTarget: 'Defense (CDS, NDA, AFCAT)',
      notificationsEnabled: false
    });
    await setDoc(doc(adminDb, 'users', 'user-b'), {
      id: 'user-b',
      uid: 'user-b',
      email: 'b@example.com',
      role: 'student',
      accountStatus: 'Active'
    });
  });

  // Once auth switches from user-a to user-b (or null), stale writes targeting user-a fail closed
  const userBDb = testEnv.authenticatedContext('user-b').firestore();
  const anonDb = testEnv.unauthenticatedContext().firestore();

  await assertFails(
    setDoc(
      doc(userBDb, 'users', 'user-a'),
      buildPreferencesMergePayload({
        uid: 'user-a',
        name: 'Stale Write',
        examTarget: 'SSC CGL & Tier 1/2 Exams',
        notificationsEnabled: true
      }),
      { merge: true }
    )
  );
  await assertFails(
    setDoc(
      doc(anonDb, 'users', 'user-a'),
      buildPreferencesMergePayload({
        uid: 'user-a',
        name: 'Signed Out Stale Write',
        examTarget: 'SSC CGL & Tier 1/2 Exams',
        notificationsEnabled: true
      }),
      { merge: true }
    )
  );

  // Verify user-b has no leaked examTarget/notificationsEnabled from user-a
  const bSnap = await assertSucceeds(getDoc(doc(userBDb, 'users', 'user-b')));
  assert.equal(bSnap.data()?.examTarget, undefined);
  assert.equal(bSnap.data()?.notificationsEnabled, undefined);

  // Static verification that StudentProfileSettings.tsx implements user-change reset and stale async guards
  const src = fs.readFileSync(SETTINGS_COMPONENT_PATH, 'utf8');
  assert.match(src, /export function resolveLoadedUserPreferences\(/);
  assert.match(src, /export function buildStudentPreferencesPayload\(/);
  assert.match(src, /export function isPreferenceOperationStale\(/);
  assert.match(src, /activeUidRef\.current !== activeUid/);
  assert.match(src, /sessionEpochRef\.current !== effectEpoch/);
  assert.match(src, /setExamTarget\(DEFAULT_EXAM_TARGET\)/);
  assert.match(src, /setNotifications\(DEFAULT_NOTIFICATIONS_ENABLED\)/);
  assert.match(src, /prev\.uid === targetUid/);
  assert.match(src, /maxLength=\{MAX_PROFILE_NAME_LENGTH\}/);
});
