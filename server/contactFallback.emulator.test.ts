import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
  updateDoc,
  type Firestore
} from 'firebase/firestore';

const REQUIRED_EMULATOR_HOST = '127.0.0.1:18758';
const PROJECT_ID = 'demo-sanskar-contact-fallback';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

let testEnv: RulesTestEnvironment;

function assertStrictIsolatedEmulator(): { host: string; port: number } {
  assert.match(
    PROJECT_ID,
    /^demo-[a-z0-9-]+$/,
    'Contact fallback emulator test must use a hardcoded demo-* project ID.'
  );
  const actual = process.env.FIRESTORE_EMULATOR_HOST;
  assert.equal(
    actual,
    REQUIRED_EMULATOR_HOST,
    `FIRESTORE_EMULATOR_HOST must be set explicitly to ${REQUIRED_EMULATOR_HOST}. Refusing to run.`
  );
  const [host, portStr] = actual.split(':');
  return { host, port: Number(portStr) };
}

function makeValidFallbackMessage(id: string, overrides?: Record<string, unknown>) {
  return {
    id,
    fullName: 'Synthetic Visitor',
    email: 'visitor@example.com',
    subject: 'Offline test inquiry',
    message: 'Synthetic message verifying Firestore contactMessages fallback rules.',
    status: 'New',
    createdAt: '2026-12-24T07:00:00.000Z',
    ...overrides
  };
}

before(async () => {
  const { host, port } = assertStrictIsolatedEmulator();
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port,
      rules
    }
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore() as unknown as Firestore;
    await setDoc(doc(db, 'users', 'admin-user'), {
      uid: 'admin-user',
      email: 'admin@example.com',
      role: 'admin',
      accountStatus: 'Active'
    });
    await setDoc(doc(db, 'users', 'student-user'), {
      uid: 'student-user',
      email: 'student@example.com',
      role: 'student',
      accountStatus: 'Active'
    });
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

test('contactMessages fallback allows unauthenticated validated create and admin-only read/moderation', async () => {
  const anonDb = testEnv.unauthenticatedContext().firestore() as unknown as Firestore;
  const studentDb = testEnv.authenticatedContext('student-user').firestore() as unknown as Firestore;
  const adminDb = testEnv.authenticatedContext('admin-user').firestore() as unknown as Firestore;

  const anonId = 'contact-anon-001';
  const studentId = 'contact-student-001';

  // 1. Unauthenticated valid fallback submission (matches ContactUsPage.tsx without callerUid)
  await assertSucceeds(setDoc(doc(anonDb, 'contactMessages', anonId), makeValidFallbackMessage(anonId)));

  // 2. Unauthenticated invalid / spoofed submissions must fail
  await assertFails(
    setDoc(
      doc(anonDb, 'contactMessages', 'contact-spoof-uid'),
      makeValidFallbackMessage('contact-spoof-uid', { callerUid: 'admin-user' })
    )
  );
  await assertFails(
    setDoc(
      doc(anonDb, 'contactMessages', 'contact-bad-status'),
      makeValidFallbackMessage('contact-bad-status', { status: 'Resolved' })
    )
  );
  await assertFails(
    setDoc(
      doc(anonDb, 'contactMessages', 'contact-extra-field'),
      makeValidFallbackMessage('contact-extra-field', { role: 'admin' })
    )
  );
  await assertFails(
    setDoc(
      doc(anonDb, 'contactMessages', 'contact-short-msg'),
      makeValidFallbackMessage('contact-short-msg', { message: 'too short' })
    )
  );

  // 3. Unauthenticated and student reads/lists must fail
  await assertFails(getDoc(doc(anonDb, 'contactMessages', anonId)));
  await assertFails(getDocs(collection(anonDb, 'contactMessages')));
  await assertFails(getDoc(doc(studentDb, 'contactMessages', anonId)));
  await assertFails(getDocs(collection(studentDb, 'contactMessages')));

  // 4. Signed-in student can submit with matching callerUid only
  await assertSucceeds(
    setDoc(
      doc(studentDb, 'contactMessages', studentId),
      makeValidFallbackMessage(studentId, { callerUid: 'student-user' })
    )
  );
  await assertFails(
    setDoc(
      doc(studentDb, 'contactMessages', 'contact-student-spoof'),
      makeValidFallbackMessage('contact-student-spoof', { callerUid: 'admin-user' })
    )
  );

  // 5. Admin can read both messages, list collection, update status, and delete
  const adminRead = await assertSucceeds(getDoc(doc(adminDb, 'contactMessages', anonId)));
  assert.equal(adminRead.exists(), true);
  assert.equal(adminRead.data()?.fullName, 'Synthetic Visitor');
  assert.equal(adminRead.data()?.status, 'New');

  const adminList = await assertSucceeds(getDocs(collection(adminDb, 'contactMessages')));
  assert.equal(adminList.size, 2);

  await assertSucceeds(updateDoc(doc(adminDb, 'contactMessages', anonId), { status: 'Reviewed' }));
  await assertSucceeds(deleteDoc(doc(adminDb, 'contactMessages', anonId)));
});
