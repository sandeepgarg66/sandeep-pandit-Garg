import test, { after, before, beforeEach } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch } from 'firebase/firestore';
import {
  LEGACY_ROOT_OWNER_EMAIL,
  SPARK_BOOTSTRAP_OWNER_EMAIL,
  buildSparkRulesFromSource
} from '../scripts/buildSparkRules.mjs';

const DEMO_PROJECT_ID = 'demo-sanskar-spark-rules';
const BASELINE_RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const [EMULATOR_HOSTNAME, EMULATOR_PORT_STR] = EMULATOR_HOST.split(':');

let testEnv: RulesTestEnvironment;
let tempDir: string | null = null;

function requireLoopbackEmulator(): { host: string; port: number } {
  const port = Number(EMULATOR_PORT_STR);
  if (
    EMULATOR_HOSTNAME !== '127.0.0.1' ||
    !Number.isInteger(port) ||
    port <= 0 ||
    port > 65535
  ) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST must be set to loopback 127.0.0.1:<valid-port> for sparkRules.emulator.test.ts.'
    );
  }
  return { host: EMULATOR_HOSTNAME, port };
}

function makeSanitizedQuestion(testId: string, index: number, createdBy: string) {
  return {
    id: `q-${index}`,
    testId,
    statement: `Sample question ${index + 1}`,
    statementHindi: `प्रश्न ${index + 1}`,
    imageURL: '',
    options: { A: 'Alpha', B: 'Beta', C: 'Gamma', D: 'Delta' },
    subject: 'Maths',
    topic: 'Arithmetic',
    difficulty: 'Easy',
    marks: 2,
    createdBy,
    createdByName: 'Spark Owner'
  };
}

function makeAnswerKeyDoc(testId: string, createdBy: string, questionCount: number) {
  const questionKeys: Record<string, { correctAnswer: 'A'; explanation: string; marks: number }> = {};
  for (let i = 0; i < questionCount; i++) {
    questionKeys[`q-${i}`] = {
      correctAnswer: 'A',
      explanation: `Solution ${i + 1}`,
      marks: 2
    };
  }
  return {
    testId,
    createdBy,
    questionKeys,
    questionCount,
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

before(async () => {
  const { host, port } = requireLoopbackEmulator();
  const baseline = fs.readFileSync(BASELINE_RULES_PATH, 'utf8');
  const sparkRules = buildSparkRulesFromSource(baseline);

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-rules-emu-'));
  const generatedPath = path.join(tempDir, 'spark.firestore.rules');
  fs.writeFileSync(generatedPath, sparkRules, { encoding: 'utf8', flag: 'wx' });

  testEnv = await initializeTestEnvironment({
    projectId: DEMO_PROJECT_ID,
    firestore: {
      host,
      port,
      rules: fs.readFileSync(generatedPath, 'utf8')
    }
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  try {
    if (testEnv) {
      await testEnv.cleanup();
    }
  } finally {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  }
});

test('unverified Spark email, password provider, and legacy owner are denied bootstrap root access', async () => {
  const unverifiedCtx = testEnv.authenticatedContext('unverified-spark', {
    email: SPARK_BOOTSTRAP_OWNER_EMAIL,
    email_verified: false,
    firebase: { sign_in_provider: 'google.com' }
  });
  const passwordCtx = testEnv.authenticatedContext('password-spark', {
    email: SPARK_BOOTSTRAP_OWNER_EMAIL,
    email_verified: true,
    firebase: { sign_in_provider: 'password' }
  });
  const legacyCtx = testEnv.authenticatedContext('legacy-owner', {
    email: LEGACY_ROOT_OWNER_EMAIL,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  });

  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', 'teacher-app'), {
      id: 'teacher-app',
      uid: 'teacher-app',
      email: 'teacher@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Pending'
    });
    await setDoc(doc(db, 'teacherProfiles', 'teacher-app'), {
      id: 'teacher-app',
      name: 'Teacher Applicant',
      email: 'teacher@example.com',
      status: 'Pending'
    });
  });

  for (const [label, ctx, email] of [
    ['unverified-spark', unverifiedCtx, SPARK_BOOTSTRAP_OWNER_EMAIL],
    ['password-spark', passwordCtx, SPARK_BOOTSTRAP_OWNER_EMAIL],
    ['legacy-owner', legacyCtx, LEGACY_ROOT_OWNER_EMAIL]
  ] as const) {
    const db = ctx.firestore();
    await assertFails(
      setDoc(doc(db, 'users', label), {
        id: label,
        uid: label,
        email,
        role: 'admin',
        accountStatus: 'Active',
        teacherApprovalStatus: 'None'
      })
    );
    await assertFails(
      updateDoc(doc(db, 'teacherProfiles', 'teacher-app'), {
        status: 'Approved'
      })
    );
    await assertFails(
      setDoc(doc(db, 'testAnswerKeys', 'blocked-test'), makeAnswerKeyDoc('blocked-test', label, 1))
    );
  }
});

test('verified Google Spark owner can bootstrap admin, manage teacher, publish private-key exam, and is protected from other admins', async () => {
  const sparkOwnerUid = 'spark-owner';
  const sparkOwnerCtx = testEnv.authenticatedContext(sparkOwnerUid, {
    email: SPARK_BOOTSTRAP_OWNER_EMAIL,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  });
  const otherAdminCtx = testEnv.authenticatedContext('other-admin', {
    email: 'other-admin@example.com',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  });
  const studentCtx = testEnv.authenticatedContext('student-1', {
    email: 'student1@example.com',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  });

  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', 'other-admin'), {
      id: 'other-admin',
      uid: 'other-admin',
      email: 'other-admin@example.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    });
    await setDoc(doc(db, 'users', 'legacy-doc'), {
      id: 'legacy-doc',
      uid: 'legacy-doc',
      email: LEGACY_ROOT_OWNER_EMAIL,
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    });
    await setDoc(doc(db, 'users', 'teacher-1'), {
      id: 'teacher-1',
      uid: 'teacher-1',
      email: 'teacher1@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Pending'
    });
    await setDoc(doc(db, 'teacherProfiles', 'teacher-1'), {
      id: 'teacher-1',
      name: 'Teacher One',
      email: 'teacher1@example.com',
      status: 'Pending'
    });
  });

  const ownerDb = sparkOwnerCtx.firestore();

  // 1. Bootstrap own users/{uid} as admin
  await assertSucceeds(
    setDoc(doc(ownerDb, 'users', sparkOwnerUid), {
      id: sparkOwnerUid,
      uid: sparkOwnerUid,
      email: SPARK_BOOTSTRAP_OWNER_EMAIL,
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    })
  );

  // 2. Approve/manage teacher
  await assertSucceeds(
    updateDoc(doc(ownerDb, 'users', 'teacher-1'), {
      role: 'teacher',
      teacherApprovalStatus: 'Approved'
    })
  );
  await assertSucceeds(
    updateDoc(doc(ownerDb, 'teacherProfiles', 'teacher-1'), {
      status: 'Approved'
    })
  );

  // 3. Publish a private-key chunked exam atomically
  const testId = 'spark-chunked-test-1';
  const chunkQuestions = [makeSanitizedQuestion(testId, 0, sparkOwnerUid)];
  const batch = writeBatch(ownerDb);
  batch.set(doc(ownerDb, 'tests', testId), {
    id: testId,
    title: 'Spark Private Key Exam',
    category: 'Daily Test',
    subject: 'Maths',
    status: 'Published',
    durationMinutes: 15,
    maxMarks: 2,
    createdBy: sparkOwnerUid,
    hasPrivateAnswerKeys: true,
    questionStorage: 'chunks',
    totalQuestions: 1,
    chunkCount: 1,
    questions: []
  });
  batch.set(doc(ownerDb, 'tests', testId, 'candidateChunks', '0'), {
    testId,
    chunkIndex: 0,
    questions: chunkQuestions,
    updatedAt: '2026-01-01T00:00:00.000Z'
  });
  batch.set(doc(ownerDb, 'testAnswerKeys', testId), makeAnswerKeyDoc(testId, sparkOwnerUid, 1));
  await assertSucceeds(batch.commit());

  // 4. Student can read published sanitized test and candidateChunk, CANNOT read answer keys or write protected docs
  const studentDb = studentCtx.firestore();
  await assertSucceeds(getDoc(doc(studentDb, 'tests', testId)));
  await assertSucceeds(getDoc(doc(studentDb, 'tests', testId, 'candidateChunks', '0')));
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', testId)));
  await assertFails(
    setDoc(doc(studentDb, 'users', 'student-1'), {
      id: 'student-1',
      uid: 'student-1',
      email: 'student1@example.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    })
  );

  // 5. Other admin CANNOT update or delete Spark bootstrap owner, CAN demote/delete legacy owner doc on Spark
  const otherAdminDb = otherAdminCtx.firestore();
  await assertFails(
    updateDoc(doc(otherAdminDb, 'users', sparkOwnerUid), {
      role: 'student'
    })
  );
  await assertFails(deleteDoc(doc(otherAdminDb, 'users', sparkOwnerUid)));
  await assertSucceeds(
    updateDoc(doc(otherAdminDb, 'users', 'legacy-doc'), {
      role: 'student'
    })
  );
  await assertSucceeds(deleteDoc(doc(otherAdminDb, 'users', 'legacy-doc')));
});
