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
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  where,
  writeBatch,
  type DocumentData,
  type Firestore,
  type UpdateData
} from 'firebase/firestore';
import {
  prepareTestForApprovalAndPublish,
  evaluateCandidateTestEligibility,
  filterEligibleCandidatePublishedTests
} from '../src/lib/testEligibility.ts';
import {
  CANDIDATE_QUESTION_ALLOWED_KEYS,
  assembleQuestionsFromChunks
} from '../src/lib/testAnswerKeys.ts';
import { stripUndefinedDeep } from '../src/lib/questionPersistence.ts';
import type { Question, Test } from '../src/types/quiz.ts';

/**
 * PHASE 22: FOCUSED ASSESSMENT DISCOVERY & MIGRATION REGRESSION TEST SUITE
 * 
 * Exclusively executes against the local Firestore Emulator with a demo- project and loopback.
 * Exercises identical query constraints to src/lib/productionDataService.ts:
 *   1. Published List Query: query(collection(db, 'tests'), where('status', '==', 'Published'), where('hasPrivateAnswerKeys', '==', true))
 *   2. Chunk Query: query(collection(db, 'tests', testId, 'candidateChunks'), orderBy('chunkIndex', 'asc'), limit(10))
 * 
 * Verifies:
 *   - Pre-migration discovery correctly excludes unmigrated legacy tests, drafts, and empty papers for students & unauthenticated visitors.
 *   - Bare queries without private answer key filtering fail closed with permission-denied.
 *   - Admin batch migration atomically publishes inline (2-question) and chunked (45-question) assessments using real release helpers.
 *   - 0-question empty papers are strictly rejected by real approval validation.
 *   - Post-migration candidate reads leak zero answers or explanations (inline or chunked).
 *   - Assembled chunked assessments pass candidate eligibility validation with 100% parity.
 *   - Student / unauthenticated attempts to access testAnswerKeys collection are strictly denied.
 */

const PROJECT_ID = 'demo-sanskar-narutoquiz-discovery';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const OWNER_EMAIL = 'sandeepgarg6375494692@gmail.com';

// Enforce offline demo project convention
assert.ok(
  PROJECT_ID.startsWith('demo-'),
  `Safety assertion failed: emulator test project must start with 'demo-', got: ${PROJECT_ID}`
);

// Enforce loopback convention
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const [EMULATOR_HOSTNAME, EMULATOR_PORT_STR] = EMULATOR_HOST.split(':');
const HOSTNAME = EMULATOR_HOSTNAME || '127.0.0.1';
const PORT = EMULATOR_PORT_STR ? Number(EMULATOR_PORT_STR) : 8080;

assert.ok(
  HOSTNAME === '127.0.0.1' || HOSTNAME === 'localhost',
  `Safety assertion failed: Firestore emulator host must be loopback (127.0.0.1 or localhost), got: ${HOSTNAME}`
);

let testEnv: RulesTestEnvironment;

function makeLegacyQuestion(testId: string, index: number): Question {
  const optionKeys = ['A', 'B', 'C', 'D'] as const;
  const correctChoice = optionKeys[index % 4];
  return {
    id: `q-${testId}-${index + 1}`,
    testId,
    statement: `Assessment ${testId} Question ${index + 1}: Which option is standard?`,
    statementHindi: `मूल्यांकन ${testId} प्रश्न ${index + 1}: कौन सा विकल्प मानक है?`,
    options: {
      A: `Option A for Q${index + 1}`,
      B: `Option B for Q${index + 1}`,
      C: `Option C for Q${index + 1}`,
      D: `Option D for Q${index + 1}`
    },
    correctAnswer: correctChoice,
    explanation: `Secret rationale and curriculum reference for question ${index + 1}.`,
    subject: 'Physics',
    topic: 'Mechanics',
    difficulty: 'Medium',
    marks: 2,
    createdBy: 'teacher-1',
    createdByName: 'Prof. Shikshak'
  };
}

function makeLegacy2QuestionTest(): Test {
  const testId = 'test-inline-2';
  return {
    id: testId,
    title: 'Two-Question Inline Official Assessment',
    description: 'Pre-migration assessment with inline questions',
    category: 'Mock Test',
    subject: 'Physics',
    topic: 'Kinematics',
    durationMinutes: 30,
    totalQuestions: 2,
    maxMarks: 4,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: [makeLegacyQuestion(testId, 0), makeLegacyQuestion(testId, 1)]
    // Notice: hasPrivateAnswerKeys is omitted/undefined (unmigrated legacy format)
  };
}

function makeLegacy45QuestionTest(): Test {
  const testId = 'test-chunked-45';
  const questions: Question[] = [];
  for (let i = 0; i < 45; i++) {
    questions.push(makeLegacyQuestion(testId, i));
  }
  return {
    id: testId,
    title: '45-Question Chunked Official Assessment',
    description: 'Pre-migration large assessment with 45 inline questions',
    category: 'Mock Test',
    subject: 'Physics',
    topic: 'General Physics',
    durationMinutes: 90,
    totalQuestions: 45,
    maxMarks: 90,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions
    // Notice: hasPrivateAnswerKeys is omitted/undefined (unmigrated legacy format)
  };
}

function makeLegacyEmptyTest(): Test {
  const testId = 'test-empty-0';
  return {
    id: testId,
    title: 'Zero-Question Empty Assessment',
    description: 'Legacy empty assessment that should never be eligible',
    category: 'Mock Test',
    subject: 'Physics',
    topic: 'Introductory Physics',
    durationMinutes: 30,
    totalQuestions: 0,
    maxMarks: 0,
    marksPerCorrect: 2,
    negativeMarkingEnabled: false,
    negativeMarks: 0,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: []
  };
}

function makeDraftTest(): Test {
  const testId = 'test-draft-5';
  const questions: Question[] = [];
  for (let i = 0; i < 5; i++) {
    questions.push(makeLegacyQuestion(testId, i));
  }
  return {
    id: testId,
    title: 'Unpublished Faculty Draft',
    description: 'Work in progress draft test',
    category: 'Mock Test',
    subject: 'Physics',
    topic: 'Dynamics',
    durationMinutes: 45,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: false,
    negativeMarks: 0,
    status: 'Draft',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions
  };
}

async function seedInitialUsersAndLegacyDocuments() {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    // 1. Seed root admin account
    await setDoc(doc(db, 'users', 'admin-1'), {
      id: 'admin-1',
      uid: 'admin-1',
      email: OWNER_EMAIL,
      role: 'admin',
      accountStatus: 'Active'
    });

    // 2. Seed approved teacher account
    await setDoc(doc(db, 'users', 'teacher-1'), {
      id: 'teacher-1',
      uid: 'teacher-1',
      email: 'teacher1@example.com',
      role: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved'
    });
    await setDoc(doc(db, 'teacherProfiles', 'teacher-1'), {
      id: 'teacher-1',
      name: 'Prof. Shikshak',
      email: 'teacher1@example.com',
      status: 'Approved'
    });

    // 3. Seed active student account
    await setDoc(doc(db, 'users', 'student-1'), {
      id: 'student-1',
      uid: 'student-1',
      email: 'student1@example.com',
      role: 'student',
      accountStatus: 'Active'
    });

    // 4. Seed the 4 legacy / unmigrated tests before migration
    await setDoc(doc(db, 'tests', 'test-inline-2'), stripUndefinedDeep(makeLegacy2QuestionTest()));
    await setDoc(doc(db, 'tests', 'test-chunked-45'), stripUndefinedDeep(makeLegacy45QuestionTest()));
    await setDoc(doc(db, 'tests', 'test-empty-0'), stripUndefinedDeep(makeLegacyEmptyTest()));
    await setDoc(doc(db, 'tests', 'test-draft-5'), stripUndefinedDeep(makeDraftTest()));
  });
}

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    process.env.FIRESTORE_EMULATOR_HOST = `${HOSTNAME}:${PORT}`;
  }
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: HOSTNAME,
      port: PORT
    }
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedInitialUsersAndLegacyDocuments();
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

const APPROVED_TIMESTAMP = '2026-02-01T10:00:00.000Z';

function assertSanitizedCandidateQuestion(
  q: Record<string, unknown>,
  contextLabel: string
) {
  assert.equal('correctAnswer' in q, false, `${contextLabel}: correctAnswer must not leak`);
  assert.equal('explanation' in q, false, `${contextLabel}: explanation must not leak`);
  for (const key of Object.keys(q)) {
    assert.equal(
      CANDIDATE_QUESTION_ALLOWED_KEYS.has(key),
      true,
      `${contextLabel}: unexpected non-allowlisted question key "${key}"`
    );
  }
  const opts = q.options as Record<string, unknown> | undefined;
  assert.ok(q.id && q.statement && opts?.A && opts?.B && opts?.C && opts?.D && q.marks === 2);
}

async function migrateInlineAndChunkedAsAdmin(adminDb: ReturnType<ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']>) {
  const snap2 = await assertSucceeds(getDoc(doc(adminDb, 'tests', 'test-inline-2')));
  const snap45 = await assertSucceeds(getDoc(doc(adminDb, 'tests', 'test-chunked-45')));
  assert.equal(snap2.exists(), true);
  assert.equal(snap45.exists(), true);

  const rawTest2 = { id: snap2.id, ...snap2.data() } as Test;
  const rawTest45 = { id: snap45.id, ...snap45.data() } as Test;

  const prep2 = prepareTestForApprovalAndPublish({
    rawTest: rawTest2,
    effectiveQuestions: rawTest2.questions || [],
    rawKeyDoc: null,
    adminUid: 'admin-1',
    adminName: 'Admin Owner',
    approvedTimestamp: APPROVED_TIMESTAMP
  });
  const prep45 = prepareTestForApprovalAndPublish({
    rawTest: rawTest45,
    effectiveQuestions: rawTest45.questions || [],
    rawKeyDoc: null,
    adminUid: 'admin-1',
    adminName: 'Admin Owner',
    approvedTimestamp: APPROVED_TIMESTAMP
  });

  const batch = writeBatch(adminDb as unknown as Firestore);

  if (prep2.answerKeyWrite) {
    batch.set(doc(adminDb, 'testAnswerKeys', 'test-inline-2'), stripUndefinedDeep(prep2.answerKeyWrite));
  }
  for (const cw of prep2.chunkWrites) {
    batch.set(
      doc(adminDb, 'tests', 'test-inline-2', 'candidateChunks', cw.chunkId),
      stripUndefinedDeep(cw.doc)
    );
  }
  for (const staleId of prep2.staleChunkIds) {
    batch.delete(doc(adminDb, 'tests', 'test-inline-2', 'candidateChunks', staleId));
  }
  batch.update(
    doc(adminDb, 'tests', 'test-inline-2'),
    stripUndefinedDeep(prep2.firestoreTestUpdate) as UpdateData<DocumentData>
  );

  if (prep45.answerKeyWrite) {
    batch.set(doc(adminDb, 'testAnswerKeys', 'test-chunked-45'), stripUndefinedDeep(prep45.answerKeyWrite));
  }
  for (const cw of prep45.chunkWrites) {
    batch.set(
      doc(adminDb, 'tests', 'test-chunked-45', 'candidateChunks', cw.chunkId),
      stripUndefinedDeep(cw.doc)
    );
  }
  for (const staleId of prep45.staleChunkIds) {
    batch.delete(doc(adminDb, 'tests', 'test-chunked-45', 'candidateChunks', staleId));
  }
  batch.update(
    doc(adminDb, 'tests', 'test-chunked-45'),
    stripUndefinedDeep(prep45.firestoreTestUpdate) as UpdateData<DocumentData>
  );

  await assertSucceeds(batch.commit());
  return { rawTest2, rawTest45, prep2, prep45 };
}

test('1. PRE-MIGRATION: Student and unauthenticated discovery strictly excludes unmigrated legacy tests and drafts', async () => {
  // Query matching exact productionDataService.ts published-list query constraints:
  // query(collection(db, 'tests'), where('status', '==', 'Published'), where('hasPrivateAnswerKeys', '==', true))

  // A. Unauthenticated visitor discovery query
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const unauthPublishedQuery = query(
    collection(unauthDb, 'tests'),
    where('status', '==', 'Published'),
    where('hasPrivateAnswerKeys', '==', true)
  );
  const unauthSnap = await assertSucceeds(getDocs(unauthPublishedQuery));
  assert.equal(
    unauthSnap.size,
    0,
    'Unauthenticated visitor must find 0 tests before private key migration is executed'
  );

  // B. Authenticated student discovery query
  const studentDb = testEnv
    .authenticatedContext('student-1', { email: 'student1@example.com', email_verified: true })
    .firestore();
  const studentPublishedQuery = query(
    collection(studentDb, 'tests'),
    where('status', '==', 'Published'),
    where('hasPrivateAnswerKeys', '==', true)
  );
  const studentSnap = await assertSucceeds(getDocs(studentPublishedQuery));
  assert.equal(
    studentSnap.size,
    0,
    'Student must find 0 tests before private key migration is executed'
  );

  // C. Unfiltered query or query without hasPrivateAnswerKeys == true fails with permission-denied
  const bareTestsQuery = query(collection(studentDb, 'tests'));
  await assertFails(getDocs(bareTestsQuery));

  const statusOnlyQuery = query(collection(studentDb, 'tests'), where('status', '==', 'Published'));
  await assertFails(getDocs(statusOnlyQuery));

  // D. Direct getDoc on unmigrated test fails for student because hasPrivateAnswerKeys != true
  await assertFails(getDoc(doc(studentDb, 'tests', 'test-inline-2')));
  await assertFails(getDoc(doc(studentDb, 'tests', 'test-chunked-45')));
});

test('2. ADMIN BATCH MIGRATION: Real release helper prepares atomic batch, approves 2Q & 45Q tests, and strictly rejects empty 0Q paper', async () => {
  const adminCtx = testEnv.authenticatedContext('admin-1', {
    email: OWNER_EMAIL,
    email_verified: true,
    admin: true
  });
  const adminDb = adminCtx.firestore();

  // Admin fetches the existing unmigrated records
  const snap2 = await assertSucceeds(getDoc(doc(adminDb, 'tests', 'test-inline-2')));
  assert.equal(snap2.exists(), true);
  const rawTest2 = { id: snap2.id, ...snap2.data() } as Test;

  const snap45 = await assertSucceeds(getDoc(doc(adminDb, 'tests', 'test-chunked-45')));
  assert.equal(snap45.exists(), true);
  const rawTest45 = { id: snap45.id, ...snap45.data() } as Test;

  const snapEmpty = await assertSucceeds(getDoc(doc(adminDb, 'tests', 'test-empty-0')));
  assert.equal(snapEmpty.exists(), true);
  const rawTestEmpty = { id: snapEmpty.id, ...snapEmpty.data() } as Test;

  // A. Use real release helper prepareTestForApprovalAndPublish on 2-question test
  const prep2 = prepareTestForApprovalAndPublish({
    rawTest: rawTest2,
    effectiveQuestions: rawTest2.questions || [],
    rawKeyDoc: null,
    adminUid: 'admin-1',
    adminName: 'Admin Owner',
    approvedTimestamp: APPROVED_TIMESTAMP
  });
  assert.equal(prep2.questionStorage, 'inline');
  assert.equal(prep2.chunkCount, 0);
  assert.equal(prep2.totalQuestions, 2);
  assert.equal(prep2.maxMarks, 4);
  assert.equal(prep2.marksPerCorrect, 2);
  assert.equal(prep2.chunkWrites.length, 0);
  assert.deepEqual(prep2.staleChunkIds, ['0', '1', '2', '3', '4']);
  assert.equal(prep2.migratedLegacyKeys, true);
  assert.equal(prep2.firestoreTestUpdate.status, 'Published');
  assert.equal(prep2.firestoreTestUpdate.approvalStatus, 'Approved');
  assert.equal(prep2.firestoreTestUpdate.hasPrivateAnswerKeys, true);
  assert.equal(prep2.firestoreTestUpdate.questionStorage, 'inline');
  assert.equal(prep2.firestoreTestUpdate.chunkCount, 0);
  assert.equal((prep2.firestoreTestUpdate.questions as unknown[]).length, 2);
  assert.equal(prep2.statePatch.questions?.[0].correctAnswer, 'A');
  assert.ok(prep2.answerKeyWrite, 'Must generate private answer keys document');
  assert.equal(prep2.answerKeyWrite?.questionCount, 2);
  assert.equal(Object.keys(prep2.answerKeyWrite?.questionKeys || {}).length, 2);
  assert.equal(prep2.answerKeyWrite?.questionKeys['q-test-inline-2-1'].correctAnswer, 'A');
  assert.equal(prep2.answerKeyWrite?.questionKeys['q-test-inline-2-2'].correctAnswer, 'B');

  // B. Use real release helper prepareTestForApprovalAndPublish on 45-question test
  const prep45 = prepareTestForApprovalAndPublish({
    rawTest: rawTest45,
    effectiveQuestions: rawTest45.questions || [],
    rawKeyDoc: null,
    adminUid: 'admin-1',
    adminName: 'Admin Owner',
    approvedTimestamp: APPROVED_TIMESTAMP
  });
  assert.equal(prep45.questionStorage, 'chunks');
  assert.equal(prep45.chunkCount, 2, '45 questions require ceil(45/40) = 2 candidateChunks');
  assert.equal(prep45.totalQuestions, 45);
  assert.equal(prep45.maxMarks, 90);
  assert.equal(prep45.marksPerCorrect, 2);
  assert.equal(prep45.chunkWrites.length, 2);
  assert.equal(prep45.chunkWrites[0].chunkId, '0');
  assert.equal(prep45.chunkWrites[0].doc.chunkIndex, 0);
  assert.equal(prep45.chunkWrites[0].doc.questions.length, 40);
  assert.equal(prep45.chunkWrites[1].chunkId, '1');
  assert.equal(prep45.chunkWrites[1].doc.chunkIndex, 1);
  assert.equal(prep45.chunkWrites[1].doc.questions.length, 5);
  assert.deepEqual(prep45.staleChunkIds, ['2', '3', '4']);
  assert.deepEqual(prep45.firestoreTestUpdate.questions, []);
  assert.equal(prep45.statePatch.questions?.length, 45);
  assert.equal(prep45.migratedLegacyKeys, true);
  assert.ok(prep45.answerKeyWrite, 'Must generate private answer keys document for 45Q');
  assert.equal(prep45.answerKeyWrite?.questionCount, 45);
  assert.equal(Object.keys(prep45.answerKeyWrite?.questionKeys || {}).length, 45);

  // C. Empty test preparation must be strictly rejected
  assert.throws(
    () => {
      prepareTestForApprovalAndPublish({
        rawTest: rawTestEmpty,
        effectiveQuestions: rawTestEmpty.questions || [],
        rawKeyDoc: null,
        adminUid: 'admin-1',
        adminName: 'Admin Owner',
        approvedTimestamp: APPROVED_TIMESTAMP
      });
    },
    /Cannot publish test: at least 1 valid MCQ is required/i,
    'Empty test must throw error preventing approval and publication'
  );

  // D. Execute real atomic write batch (matching QuizContext.approveTest) against Firestore rules as admin
  await migrateInlineAndChunkedAsAdmin(adminDb);
});

test('3. POST-MIGRATION DISCOVERY: Student discovery returns exactly 2 eligible tests, excludes draft & empty, and leaks zero secrets', async () => {
  const adminCtx = testEnv.authenticatedContext('admin-1', {
    email: OWNER_EMAIL,
    email_verified: true,
    admin: true
  });
  const adminDb = adminCtx.firestore();

  await migrateInlineAndChunkedAsAdmin(adminDb);

  // Test both unauthenticated visitor and authenticated student discovery
  const audiences = [
    { name: 'Unauthenticated Visitor', db: testEnv.unauthenticatedContext().firestore() },
    {
      name: 'Authenticated Student',
      db: testEnv
        .authenticatedContext('student-1', { email: 'student1@example.com', email_verified: true })
        .firestore()
    }
  ];

  for (const { name, db } of audiences) {
    // Exact productionDataService.ts published-list query
    const publishedQuery = query(
      collection(db, 'tests'),
      where('status', '==', 'Published'),
      where('hasPrivateAnswerKeys', '==', true)
    );

    const snap = await assertSucceeds(getDocs(publishedQuery));
    assert.equal(
      snap.size,
      2,
      `${name} must discover exactly 2 migrated published assessments (inline 2Q and chunked 45Q)`
    );

    const returnedIds = snap.docs.map(d => d.id).sort();
    assert.deepEqual(
      returnedIds,
      ['test-chunked-45', 'test-inline-2'],
      `${name} must only see test-chunked-45 and test-inline-2; test-draft-5 and test-empty-0 must be excluded`
    );

    // Draft and empty unmigrated documents remain inaccessible directly
    await assertFails(getDoc(doc(db, 'tests', 'test-draft-5')));
    await assertFails(getDoc(doc(db, 'tests', 'test-empty-0')));

    // Verify 2-question inline assessment
    const raw2Snap = snap.docs.find(d => d.id === 'test-inline-2')!;
    const test2Doc = { id: raw2Snap.id, ...raw2Snap.data() } as Test;
    assert.equal(test2Doc.questionStorage, 'inline');
    assert.equal(test2Doc.chunkCount, 0);
    assert.equal(test2Doc.totalQuestions, 2);
    assert.equal(test2Doc.maxMarks, 4);
    assert.equal(Array.isArray(test2Doc.questions), true);
    assert.equal(test2Doc.questions.length, 2);

    // Verify zero answer leakage and strict allowlist keys in inline questions
    for (const q of test2Doc.questions) {
      assertSanitizedCandidateQuestion(
        q as unknown as Record<string, unknown>,
        `${name} inline ${q.id}`
      );
    }

    // Verify candidate eligibility on inline assessment
    const elig2 = evaluateCandidateTestEligibility(test2Doc);
    assert.equal(elig2.eligible, true, `${name}: Migrated 2Q inline test must be eligible`);
    assert.deepEqual(elig2.reasons, []);

    // Verify 45-question chunked assessment
    const raw45Snap = snap.docs.find(d => d.id === 'test-chunked-45')!;
    const test45Doc = { id: raw45Snap.id, ...raw45Snap.data() } as Test;
    assert.equal(test45Doc.questionStorage, 'chunks');
    assert.equal(test45Doc.chunkCount, 2);
    assert.equal(test45Doc.totalQuestions, 45);
    assert.equal(test45Doc.maxMarks, 90);
    assert.deepEqual(
      test45Doc.questions,
      [],
      `${name}: Chunked test parent document must store empty questions array`
    );

    // Unhydrated chunked parent document is NOT eligible before chunk assembly
    const unhydratedElig = evaluateCandidateTestEligibility(test45Doc);
    assert.equal(unhydratedElig.eligible, false);
    assert.ok(unhydratedElig.reasons.includes('empty_questions'));
    assert.ok(unhydratedElig.reasons.includes('count_mismatch'));

    // Candidate chunks query matching exact productionDataService.ts query:
    // query(collection(db, 'tests', testId, 'candidateChunks'), orderBy('chunkIndex', 'asc'), limit(10))
    const chunkQuery = query(
      collection(db, 'tests', 'test-chunked-45', 'candidateChunks'),
      orderBy('chunkIndex', 'asc'),
      limit(10)
    );
    const chunkSnap = await assertSucceeds(getDocs(chunkQuery));
    assert.equal(chunkSnap.size, 2, `${name} must retrieve both candidate chunks 0 and 1`);
    assert.deepEqual(
      chunkSnap.docs.map(d => d.id),
      ['0', '1']
    );

    const chunkData = chunkSnap.docs.map(
      d => d.data() as { chunkIndex?: number; questions?: Question[] }
    );
    assert.equal(chunkData[0].chunkIndex, 0);
    assert.equal(chunkData[0].questions?.length, 40);
    assert.equal(chunkData[1].chunkIndex, 1);
    assert.equal(chunkData[1].questions?.length, 5);

    // Verify zero answer leakage and strict allowlist keys across all candidate chunks
    let totalChunkQuestions = 0;
    for (const chunk of chunkData) {
      for (const q of chunk.questions || []) {
        totalChunkQuestions++;
        assertSanitizedCandidateQuestion(
          q as unknown as Record<string, unknown>,
          `${name} chunk ${chunk.chunkIndex} ${q.id}`
        );
      }
    }
    assert.equal(totalChunkQuestions, 45);

    // Assemble chunked questions using real release helper assembleQuestionsFromChunks
    const assembledQuestions = assembleQuestionsFromChunks([], chunkData);
    assert.equal(assembledQuestions.length, 45);
    assert.equal(assembledQuestions[0].id, 'q-test-chunked-45-1');
    assert.equal(assembledQuestions[44].id, 'q-test-chunked-45-45');

    const assembled45Doc = { ...test45Doc, questions: assembledQuestions };

    // Verify candidate eligibility on assembled 45-question assessment
    const elig45 = evaluateCandidateTestEligibility(assembled45Doc);
    assert.equal(elig45.eligible, true, `${name}: Assembled 45Q test must be fully eligible`);
    assert.deepEqual(elig45.reasons, []);

    // Verify filterEligibleCandidatePublishedTests keeps only valid inline & assembled chunked tests
    const filtered = filterEligibleCandidatePublishedTests([
      test2Doc,
      assembled45Doc,
      { ...makeLegacyEmptyTest(), hasPrivateAnswerKeys: true },
      makeDraftTest()
    ]);
    assert.deepEqual(
      filtered.map(t => t.id),
      ['test-inline-2', 'test-chunked-45']
    );
  }
});

test('4. SECURITY ENFORCEMENT: testAnswerKeys are strictly blocked from student and unauthenticated access while admin reads succeed', async () => {
  const adminCtx = testEnv.authenticatedContext('admin-1', {
    email: OWNER_EMAIL,
    email_verified: true,
    admin: true
  });
  const adminDb = adminCtx.firestore();

  await migrateInlineAndChunkedAsAdmin(adminDb);

  // Student attempts to read private answer keys directly -> permission denied
  const studentDb = testEnv
    .authenticatedContext('student-1', { email: 'student1@example.com', email_verified: true })
    .firestore();
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', 'test-inline-2')));
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', 'test-chunked-45')));
  await assertFails(getDocs(collection(studentDb, 'testAnswerKeys')));

  // Unauthenticated visitor attempts to read private answer keys directly -> permission denied
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(unauthDb, 'testAnswerKeys', 'test-inline-2')));
  await assertFails(getDoc(doc(unauthDb, 'testAnswerKeys', 'test-chunked-45')));
  await assertFails(getDocs(collection(unauthDb, 'testAnswerKeys')));

  // Admin reads succeed cleanly for both inline and chunked answer keys
  const adminKey2Snap = await assertSucceeds(getDoc(doc(adminDb, 'testAnswerKeys', 'test-inline-2')));
  assert.equal(adminKey2Snap.exists(), true);
  assert.equal(adminKey2Snap.data()?.testId, 'test-inline-2');
  assert.equal(adminKey2Snap.data()?.questionCount, 2);
  assert.equal(Object.keys(adminKey2Snap.data()?.questionKeys || {}).length, 2);

  const adminKey45Snap = await assertSucceeds(getDoc(doc(adminDb, 'testAnswerKeys', 'test-chunked-45')));
  assert.equal(adminKey45Snap.exists(), true);
  assert.equal(adminKey45Snap.data()?.testId, 'test-chunked-45');
  assert.equal(adminKey45Snap.data()?.questionCount, 45);
  assert.equal(Object.keys(adminKey45Snap.data()?.questionKeys || {}).length, 45);
});
