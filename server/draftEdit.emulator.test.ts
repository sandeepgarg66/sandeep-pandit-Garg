import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Firestore,
  type UpdateData
} from 'firebase/firestore';
import { buildSparkRulesFromSource } from '../scripts/buildSparkRules.mjs';
import type {
  CandidateQuestionChunkDoc,
  Question,
  Test,
  TestAnswerKeyDoc
} from '../src/types/quiz.ts';
import { stripUndefinedDeep } from '../src/lib/authConfig.ts';
import {
  DEFAULT_QUESTION_MARKS,
  OFFICIAL_NEW_TEST_MARKS_PER_CORRECT,
  OFFICIAL_NEW_TEST_NEGATIVE_MARKS,
  applyOfficialFixedMarkingScheme,
  calculateTestTotalMarks,
  resolveQuestionMarks,
  summarizeTestMarkingScheme
} from '../src/lib/questionMarks.ts';
import {
  assembleQuestionsFromChunks,
  splitTestForPrivateAnswerKeys
} from '../src/lib/testAnswerKeys.ts';
import { prepareClonedTestDraft } from '../src/lib/testClone.ts';
import {
  DraftEditError,
  canTeacherEditDraftRow,
  executeTransactionalDraftUpdate,
  extractDraftConcurrencyToken,
  prepareEditableDraftState,
  type DraftConcurrencyToken,
  type DraftEditTargetStatus,
  type DraftUpdatePayload
} from '../src/lib/draftEdit.ts';

const DEMO_PROJECT_ID = 'demo-sanskar-draft-edit';
const BASELINE_RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const [EMULATOR_HOSTNAME, EMULATOR_PORT_STR] = EMULATOR_HOST.split(':');

const ADMIN_UID = 'admin-1';
const TEACHER_A_UID = 'teacher-a';
const TEACHER_B_UID = 'teacher-b';
const STUDENT_UID = 'student-1';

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
      'FIRESTORE_EMULATOR_HOST must be set to loopback 127.0.0.1:<valid-port> for draftEdit.emulator.test.ts.'
    );
  }
  return { host: EMULATOR_HOSTNAME, port };
}

/**
 * Mirrors src/lib/productionDataService.ts normalizeTestRecord without importing browser Firebase init.
 */
function normalizeTestSnapshot(id: string, data: DocumentData): Test {
  const raw = { ...(data as Test), id };
  const normalizedQuestions = Array.isArray(raw.questions)
    ? raw.questions.map(q => ({
        ...q,
        marks: resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS)
      }))
    : [];
  const hasStoredTotalQuestions =
    typeof raw.totalQuestions === 'number' && Number.isFinite(raw.totalQuestions);
  const totalQuestions = hasStoredTotalQuestions
    ? raw.totalQuestions
    : normalizedQuestions.length;
  const hasStoredMaxMarks =
    typeof raw.maxMarks === 'number' && Number.isFinite(raw.maxMarks);
  const maxMarks = hasStoredMaxMarks
    ? raw.maxMarks
    : normalizedQuestions.length > 0
    ? calculateTestTotalMarks(normalizedQuestions)
    : 0;
  const scheme = summarizeTestMarkingScheme(
    normalizedQuestions,
    resolveQuestionMarks(raw.marksPerCorrect, DEFAULT_QUESTION_MARKS)
  );
  return {
    ...raw,
    questions: normalizedQuestions,
    totalQuestions,
    maxMarks,
    marksPerCorrect:
      normalizedQuestions.length > 0
        ? scheme.minMark
        : resolveQuestionMarks(raw.marksPerCorrect, DEFAULT_QUESTION_MARKS)
  };
}

/**
 * Exact Firestore transaction adapter matching QuizContext.tsx updateDraftTest.
 */
async function runQuizContextDraftUpdate(params: {
  db: Firestore;
  testId: string;
  callerUid: string;
  callerName: string;
  targetStatus: DraftEditTargetStatus;
  draftPayload: DraftUpdatePayload;
  expectedConcurrency?: DraftConcurrencyToken | null;
  nowIso?: string;
}) {
  return executeTransactionalDraftUpdate({
    testId: params.testId,
    callerUid: params.callerUid,
    callerName: params.callerName,
    targetStatus: params.targetStatus,
    draftPayload: params.draftPayload,
    expectedConcurrency: params.expectedConcurrency ?? null,
    nowIso: params.nowIso,
    store: {
      runTransaction: fn =>
        runTransaction(params.db, async firestoreTx =>
          fn({
            getTest: async id => {
              const snap = await firestoreTx.get(doc(params.db, 'tests', id));
              if (!snap.exists()) return null;
              return normalizeTestSnapshot(snap.id, snap.data());
            },
            getAnswerKey: async id => {
              const snap = await firestoreTx.get(doc(params.db, 'testAnswerKeys', id));
              if (!snap.exists()) return null;
              return snap.data() as TestAnswerKeyDoc;
            },
            getChunk: async (id, chunkId) => {
              const snap = await firestoreTx.get(
                doc(params.db, 'tests', id, 'candidateChunks', chunkId)
              );
              if (!snap.exists()) return null;
              return snap.data() as CandidateQuestionChunkDoc;
            },
            updateTest: (id, data) => {
              firestoreTx.update(
                doc(params.db, 'tests', id),
                stripUndefinedDeep(data) as UpdateData<DocumentData>
              );
            },
            setAnswerKey: (id, data) => {
              firestoreTx.set(doc(params.db, 'testAnswerKeys', id), stripUndefinedDeep(data));
            },
            setChunk: (id, chunkId, data) => {
              firestoreTx.set(
                doc(params.db, 'tests', id, 'candidateChunks', chunkId),
                stripUndefinedDeep(data)
              );
            },
            deleteChunk: (id, chunkId) => {
              firestoreTx.delete(doc(params.db, 'tests', id, 'candidateChunks', chunkId));
            }
          })
        )
    }
  });
}

function makeQuestion(id: string, createdBy: string, marks = 1, label = id): Question {
  const keys: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
  const idx = Number(id.replace(/\D+/g, '')) || 1;
  return {
    id,
    statement: `Question statement for ${label}`,
    statementHindi: `प्रश्न विवरण ${label}`,
    options: { A: 'Option A', B: 'Option B', C: 'Option C', D: 'Option D' },
    correctAnswer: keys[idx % 4],
    explanation: `Verified explanation for ${label}`,
    subject: 'Indian Polity & Governance',
    topic: 'Constitutional Bodies',
    difficulty: idx % 3 === 0 ? 'Hard' : idx % 2 === 0 ? 'Medium' : 'Easy',
    marks,
    createdBy,
    createdByName: createdBy === TEACHER_A_UID ? 'Prof. Asha' : 'Prof. Bharat'
  };
}

function makeQuestions(count: number, prefix: string, createdBy: string, marks = 1): Question[] {
  return Array.from({ length: count }, (_, i) =>
    makeQuestion(`${prefix}-${i + 1}`, createdBy, marks, `${prefix} #${i + 1}`)
  );
}

/**
 * Mirrors QuizContext.tsx createTest stored payload (intentionally omits updatedAt/draftVersion).
 */
function buildCreateTestPayload(params: {
  id: string;
  title: string;
  description: string;
  category: Test['category'];
  subject: string;
  topic: string;
  durationMinutes: number;
  createdBy: string;
  teacherName: string;
  questions: Question[];
  status: 'Draft' | 'Pending Approval';
  nowIso: string;
}): Test {
  const fixed = applyOfficialFixedMarkingScheme(params.questions);
  return stripUndefinedDeep({
    id: params.id,
    title: params.title,
    description: params.description,
    category: params.category,
    subject: params.subject,
    topic: params.topic,
    durationMinutes: params.durationMinutes,
    questions: fixed.questions,
    totalQuestions: fixed.totalQuestions,
    maxMarks: fixed.maxMarks,
    marksPerCorrect: fixed.marksPerCorrect,
    negativeMarkingEnabled: fixed.negativeMarkingEnabled,
    negativeMarks: fixed.negativeMarks,
    createdAt: params.nowIso,
    submittedAt: params.nowIso,
    status: params.status,
    approvalStatus: 'Pending' as const,
    createdBy: params.createdBy,
    teacherName: params.teacherName,
    hasPrivateAnswerKeys: true
  });
}

async function writeNewTestLikeCreateTest(db: Firestore, fullTest: Test, nowIso: string) {
  const { sanitizedTest, answerKeyDoc, candidateChunks } = splitTestForPrivateAnswerKeys(
    fullTest,
    nowIso
  );
  const batch = writeBatch(db);
  batch.set(doc(db, 'tests', fullTest.id), stripUndefinedDeep(sanitizedTest));
  batch.set(doc(db, 'testAnswerKeys', fullTest.id), stripUndefinedDeep(answerKeyDoc));
  for (const chunk of candidateChunks) {
    batch.set(
      doc(db, 'tests', fullTest.id, 'candidateChunks', chunk.chunkId),
      stripUndefinedDeep(chunk.doc)
    );
  }
  await assertSucceeds(batch.commit());
}

async function seedAccounts() {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', ADMIN_UID), {
      id: ADMIN_UID,
      uid: ADMIN_UID,
      email: 'admin@example.com',
      role: 'admin',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    });
    await setDoc(doc(db, 'users', TEACHER_A_UID), {
      id: TEACHER_A_UID,
      uid: TEACHER_A_UID,
      email: 'teacher-a@example.com',
      role: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved'
    });
    await setDoc(doc(db, 'teacherProfiles', TEACHER_A_UID), {
      id: TEACHER_A_UID,
      name: 'Prof. Asha',
      email: 'teacher-a@example.com',
      status: 'Approved'
    });
    await setDoc(doc(db, 'users', TEACHER_B_UID), {
      id: TEACHER_B_UID,
      uid: TEACHER_B_UID,
      email: 'teacher-b@example.com',
      role: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved'
    });
    await setDoc(doc(db, 'teacherProfiles', TEACHER_B_UID), {
      id: TEACHER_B_UID,
      name: 'Prof. Bharat',
      email: 'teacher-b@example.com',
      status: 'Approved'
    });
    await setDoc(doc(db, 'users', STUDENT_UID), {
      id: STUDENT_UID,
      uid: STUDENT_UID,
      email: 'student@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'None'
    });
  });
}

async function fetchAuthorizedChunks(db: Firestore, testId: string): Promise<Question[]> {
  const snap = await assertSucceeds(
    getDocs(
      query(collection(db, 'tests', testId, 'candidateChunks'), orderBy('chunkIndex', 'asc'))
    )
  );
  const chunkDocs = snap.docs.map(d => d.data() as CandidateQuestionChunkDoc);
  return assembleQuestionsFromChunks<Question>([], chunkDocs);
}

before(async () => {
  const { host, port } = requireLoopbackEmulator();
  const baseline = fs.readFileSync(BASELINE_RULES_PATH, 'utf8');
  const sparkRules = buildSparkRulesFromSource(baseline);

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-edit-spark-emu-'));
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
  await seedAccounts();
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

test('copy draft -> edit same ID -> save -> reopen -> submit under real Spark rules with admin pending query and access denials', async () => {
  const teacherADb = testEnv
    .authenticatedContext(TEACHER_A_UID, { email: 'teacher-a@example.com', email_verified: true })
    .firestore();
  const teacherBDb = testEnv
    .authenticatedContext(TEACHER_B_UID, { email: 'teacher-b@example.com', email_verified: true })
    .firestore();
  const studentDb = testEnv
    .authenticatedContext(STUDENT_UID, { email: 'student@example.com', email_verified: true })
    .firestore();
  const adminDb = testEnv
    .authenticatedContext(ADMIN_UID, { email: 'admin@example.com', email_verified: true })
    .firestore();

  // Seed a Published legacy paper (+2 / -0.5) owned by Teacher A
  const sourceId = 'test-legacy-published-1';
  const legacySource: Test = {
    id: sourceId,
    title: 'Polity Official Legacy Paper',
    description: 'Original published assessment',
    category: 'Mock Test',
    subject: 'Indian Polity & Governance',
    topic: 'Constitution',
    durationMinutes: 60,
    totalQuestions: 3,
    maxMarks: 6,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    approvedBy: ADMIN_UID,
    approvedByName: 'Admin',
    approvedAt: '2026-01-01T00:00:00.000Z',
    createdBy: TEACHER_A_UID,
    teacherName: 'Prof. Asha',
    createdAt: '2025-12-20T00:00:00.000Z',
    submittedAt: '2025-12-25T00:00:00.000Z',
    hasPrivateAnswerKeys: true,
    questions: makeQuestions(3, 'leg', TEACHER_A_UID, 2)
  };
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const adminSeedDb = ctx.firestore();
    const split = splitTestForPrivateAnswerKeys(legacySource, '2026-01-01T00:00:00.000Z');
    await setDoc(doc(adminSeedDb, 'tests', sourceId), stripUndefinedDeep(split.sanitizedTest));
    await setDoc(doc(adminSeedDb, 'testAnswerKeys', sourceId), stripUndefinedDeep(split.answerKeyDoc));
  });

  // 1. Teacher A reads original published test + private answer key and creates a Copy Draft
  const sourceSnap = await assertSucceeds(getDoc(doc(teacherADb, 'tests', sourceId)));
  const sourceKeySnap = await assertSucceeds(getDoc(doc(teacherADb, 'testAnswerKeys', sourceId)));
  const sourceTest = normalizeTestSnapshot(sourceSnap.id, sourceSnap.data()!);
  const sourceKeyDoc = sourceKeySnap.data() as TestAnswerKeyDoc;

  const cloned = prepareClonedTestDraft({
    sourceTest,
    answerKeyDoc: sourceKeyDoc,
    viewerUid: TEACHER_A_UID,
    fallbackTeacherName: 'Prof. Asha'
  });
  assert.equal(cloned.ok, true);
  assert.equal(cloned.draft.title, 'Polity Official Legacy Paper (Copy)');
  assert.equal(cloned.draft.marksPerCorrect, OFFICIAL_NEW_TEST_MARKS_PER_CORRECT);
  assert.equal(cloned.draft.negativeMarks, OFFICIAL_NEW_TEST_NEGATIVE_MARKS);
  assert.equal(cloned.draft.maxMarks, 3);

  // Save Copy Draft using exact createTest shape (no updatedAt / draftVersion initially)
  const draftId = 'test-copy-draft-1';
  const createPayload = buildCreateTestPayload({
    id: draftId,
    title: cloned.draft.title,
    description: cloned.draft.description,
    category: cloned.draft.category,
    subject: cloned.draft.subject,
    topic: cloned.draft.topic,
    durationMinutes: cloned.draft.durationMinutes,
    createdBy: TEACHER_A_UID,
    teacherName: 'Prof. Asha',
    questions: cloned.draft.questions,
    status: 'Draft',
    nowIso: '2026-01-02T01:00:00.000Z'
  });
  assert.equal('updatedAt' in createPayload, false);
  assert.equal('draftVersion' in createPayload, false);
  await writeNewTestLikeCreateTest(teacherADb, createPayload, '2026-01-02T01:00:00.000Z');

  // Student and Teacher B are denied reading the Draft and its private answer keys
  await assertFails(getDoc(doc(studentDb, 'tests', draftId)));
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', draftId)));
  await assertFails(getDoc(doc(teacherBDb, 'tests', draftId)));
  await assertFails(getDoc(doc(teacherBDb, 'testAnswerKeys', draftId)));

  // 2. Teacher A reopens the saved Copy Draft via authorized reads + prepareEditableDraftState
  const draftSnap = await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)));
  const draftKeySnap = await assertSucceeds(getDoc(doc(teacherADb, 'testAnswerKeys', draftId)));
  const draftTest = normalizeTestSnapshot(draftSnap.id, draftSnap.data()!);
  assert.equal(canTeacherEditDraftRow(sourceTest, TEACHER_A_UID), false);
  assert.equal(canTeacherEditDraftRow(draftTest, TEACHER_A_UID), true);
  assert.equal(canTeacherEditDraftRow(draftTest, TEACHER_B_UID), false);

  const opened = prepareEditableDraftState({
    sourceTest: draftTest,
    answerKeyDoc: draftKeySnap.data() as TestAnswerKeyDoc,
    viewerUid: TEACHER_A_UID,
    fallbackTeacherName: 'Prof. Asha'
  });
  assert.equal(opened.ok, true);
  assert.equal(opened.draft.id, draftId);
  assert.equal(opened.draft.title, 'Polity Official Legacy Paper (Copy)');
  assert.deepEqual(opened.draft.concurrencyToken, {
    updatedAt: null,
    draftVersion: 0,
    questionCount: 3
  });

  // 3. Edit title/details, drop leg-1, add new-4, reorder [new-4, leg-3, leg-2], Save Changes -> SAME ID
  const editedQuestions = [
    makeQuestion('new-4', TEACHER_A_UID, 5, 'Added Q4'),
    opened.draft.questions[2],
    opened.draft.questions[1]
  ];
  const savedV1 = await runQuizContextDraftUpdate({
    db: teacherADb,
    testId: draftId,
    callerUid: TEACHER_A_UID,
    callerName: 'Prof. Asha',
    targetStatus: 'Draft',
    expectedConcurrency: opened.draft.concurrencyToken,
    nowIso: '2026-01-02T02:00:00.000Z',
    draftPayload: {
      title: 'Polity Revised Draft',
      description: 'Updated description after review',
      category: 'Weekly Test',
      subject: 'Indian Polity & Governance',
      topic: 'Union Executive',
      durationMinutes: 45,
      questions: editedQuestions
    }
  });
  assert.equal(savedV1.updatedTest.id, draftId);
  assert.equal(savedV1.updatedDraftVersion, 1);
  assert.equal(savedV1.updatedAt, '2026-01-02T02:00:00.000Z');
  assert.equal(savedV1.storageMode, 'inline');

  // Verify persisted Firestore fields (including updatedAt & draftVersion + sanitized questions + Phase 55 scheme)
  const v1Doc = (await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)))).data()!;
  assert.equal(v1Doc.status, 'Draft');
  assert.equal(v1Doc.approvalStatus, 'Pending');
  assert.equal(v1Doc.approvedBy, null);
  assert.equal(v1Doc.approvedAt, null);
  assert.equal(v1Doc.updatedAt, '2026-01-02T02:00:00.000Z');
  assert.equal(v1Doc.draftVersion, 1);
  assert.equal(v1Doc.marksPerCorrect, 1);
  assert.equal(v1Doc.negativeMarks, 0.33);
  assert.equal(v1Doc.maxMarks, 3);
  assert.deepEqual(
    (v1Doc.questions as Array<Record<string, unknown>>).map(q => q.id),
    ['new-4', 'leg-3', 'leg-2']
  );
  for (const q of v1Doc.questions as Array<Record<string, unknown>>) {
    assert.equal('correctAnswer' in q, false);
    assert.equal('explanation' in q, false);
    assert.equal(q.marks, 1);
  }
  const v1KeyDoc = (await assertSucceeds(getDoc(doc(teacherADb, 'testAnswerKeys', draftId)))).data()!;
  assert.equal(v1KeyDoc.questionCount, 3);
  assert.equal(v1KeyDoc.updatedAt, '2026-01-02T02:00:00.000Z');

  // Teacher B cannot overwrite Teacher A's Draft (neither through helper nor direct Firestore update)
  await assert.rejects(
    () =>
      runQuizContextDraftUpdate({
        db: teacherBDb,
        testId: draftId,
        callerUid: TEACHER_B_UID,
        callerName: 'Prof. Bharat',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'Teacher B Hijack',
          description: 'Denied',
          category: 'Daily Test',
          subject: 'Polity',
          topic: 'Topic',
          durationMinutes: 20,
          questions: [makeQuestion('tb-1', TEACHER_B_UID, 1)]
        }
      }),
    (err: unknown) =>
      err instanceof DraftEditError
        ? err.code === 'UNAUTHORIZED'
        : /permission-denied|Missing or insufficient permissions/i.test(String(err))
  );
  await assertFails(updateDoc(doc(teacherBDb, 'tests', draftId), { title: 'Direct Hijack' }));

  // 4. Reopen v1 draft and Submit for Admin Approval -> SAME ID, Pending Approval
  const reopenSnap = await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)));
  const reopenKeySnap = await assertSucceeds(getDoc(doc(teacherADb, 'testAnswerKeys', draftId)));
  const reopened = prepareEditableDraftState({
    sourceTest: normalizeTestSnapshot(reopenSnap.id, reopenSnap.data()!),
    answerKeyDoc: reopenKeySnap.data() as TestAnswerKeyDoc,
    viewerUid: TEACHER_A_UID
  });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.draft.title, 'Polity Revised Draft');
  assert.equal(reopened.draft.concurrencyToken.draftVersion, 1);

  const submitted = await runQuizContextDraftUpdate({
    db: teacherADb,
    testId: draftId,
    callerUid: TEACHER_A_UID,
    callerName: 'Prof. Asha',
    targetStatus: 'Pending Approval',
    expectedConcurrency: reopened.draft.concurrencyToken,
    nowIso: '2026-01-02T03:00:00.000Z',
    draftPayload: {
      title: 'Polity Final Submission',
      description: 'Ready for admin approval',
      category: 'Weekly Test',
      subject: 'Indian Polity & Governance',
      topic: 'Union Executive',
      durationMinutes: 45,
      questions: reopened.draft.questions
    }
  });
  assert.equal(submitted.updatedTest.id, draftId);
  assert.equal(submitted.updatedTest.status, 'Pending Approval');
  assert.equal(submitted.updatedDraftVersion, 2);

  // Confirm NO duplicate tests exist in Firestore (only legacySource + draftId)
  const allTestsSnap = await assertSucceeds(getDocs(collection(adminDb, 'tests')));
  assert.deepEqual(
    allTestsSnap.docs.map(d => d.id).sort(),
    [draftId, sourceId].sort()
  );

  // Admin pending query sees the exact submitted Draft ID
  const pendingSnap = await assertSucceeds(
    getDocs(query(collection(adminDb, 'tests'), where('status', '==', 'Pending Approval')))
  );
  assert.deepEqual(
    pendingSnap.docs.map(d => d.id),
    [draftId]
  );

  // Original published legacy paper remains completely untouched
  const legacyAfter = (await assertSucceeds(getDoc(doc(adminDb, 'tests', sourceId)))).data()!;
  assert.equal(legacyAfter.status, 'Published');
  assert.equal(legacyAfter.marksPerCorrect, 2);
  assert.equal(legacyAfter.negativeMarks, 0.5);
  assert.equal(legacyAfter.maxMarks, 6);

  // Pending submission is denied to student & Teacher B, and no longer draft-editable by Teacher A
  await assertFails(getDoc(doc(studentDb, 'tests', draftId)));
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', draftId)));
  await assertFails(getDoc(doc(teacherBDb, 'tests', draftId)));

  const postSubmitTest = normalizeTestSnapshot(
    draftId,
    (await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)))).data()!
  );
  assert.equal(canTeacherEditDraftRow(postSubmitTest, TEACHER_A_UID), false);
  await assert.rejects(
    () =>
      runQuizContextDraftUpdate({
        db: teacherADb,
        testId: draftId,
        callerUid: TEACHER_A_UID,
        callerName: 'Prof. Asha',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'Cannot Edit Pending',
          description: 'Blocked',
          category: 'Weekly Test',
          subject: 'Indian Polity & Governance',
          topic: 'Union Executive',
          durationMinutes: 45,
          questions: reopened.draft.questions
        }
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'NOT_DRAFT'
  );
});

test('stale second editor is rejected inside real Firestore transaction and retry after reload succeeds', async () => {
  const teacherADb = testEnv
    .authenticatedContext(TEACHER_A_UID, { email: 'teacher-a@example.com', email_verified: true })
    .firestore();

  const draftId = 'test-stale-editor-1';
  const initial = buildCreateTestPayload({
    id: draftId,
    title: 'Initial Draft v0',
    description: 'Two tabs open this draft',
    category: 'Daily Test',
    subject: 'History',
    topic: 'Modern India',
    durationMinutes: 20,
    createdBy: TEACHER_A_UID,
    teacherName: 'Prof. Asha',
    questions: makeQuestions(2, 'hist', TEACHER_A_UID),
    status: 'Draft',
    nowIso: '2026-01-03T00:00:00.000Z'
  });
  await writeNewTestLikeCreateTest(teacherADb, initial, '2026-01-03T00:00:00.000Z');

  // Both Tab 1 and Tab 2 open v0
  const openSnap = await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)));
  const openTest = normalizeTestSnapshot(openSnap.id, openSnap.data()!);
  const tab1Token = extractDraftConcurrencyToken(openTest);
  const tab2Token = extractDraftConcurrencyToken(openTest);

  // Tab 1 commits first -> v1
  await runQuizContextDraftUpdate({
    db: teacherADb,
    testId: draftId,
    callerUid: TEACHER_A_UID,
    callerName: 'Prof. Asha',
    targetStatus: 'Draft',
    expectedConcurrency: tab1Token,
    nowIso: '2026-01-03T01:00:00.000Z',
    draftPayload: {
      title: 'Tab 1 Saved v1',
      description: 'First editor wins',
      category: 'Daily Test',
      subject: 'History',
      topic: 'Modern India',
      durationMinutes: 25,
      questions: makeQuestions(2, 'hist', TEACHER_A_UID)
    }
  });

  // Tab 2 tries to save with stale v0 token -> STALE_DRAFT, Tab 1 data preserved
  await assert.rejects(
    () =>
      runQuizContextDraftUpdate({
        db: teacherADb,
        testId: draftId,
        callerUid: TEACHER_A_UID,
        callerName: 'Prof. Asha',
        targetStatus: 'Draft',
        expectedConcurrency: tab2Token,
        nowIso: '2026-01-03T01:05:00.000Z',
        draftPayload: {
          title: 'Tab 2 Stale Clobber',
          description: 'Must be rejected',
          category: 'Daily Test',
          subject: 'History',
          topic: 'Modern India',
          durationMinutes: 30,
          questions: makeQuestions(1, 'hist', TEACHER_A_UID)
        }
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'STALE_DRAFT'
  );

  const afterConflict = (await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)))).data()!;
  assert.equal(afterConflict.title, 'Tab 1 Saved v1');
  assert.equal(afterConflict.draftVersion, 1);

  // Reload fresh token -> retry succeeds cleanly (v2)
  const freshSnap = await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)));
  const freshKeySnap = await assertSucceeds(getDoc(doc(teacherADb, 'testAnswerKeys', draftId)));
  const reopened = prepareEditableDraftState({
    sourceTest: normalizeTestSnapshot(freshSnap.id, freshSnap.data()!),
    answerKeyDoc: freshKeySnap.data() as TestAnswerKeyDoc,
    viewerUid: TEACHER_A_UID
  });
  assert.equal(reopened.ok, true);

  const retried = await runQuizContextDraftUpdate({
    db: teacherADb,
    testId: draftId,
    callerUid: TEACHER_A_UID,
    callerName: 'Prof. Asha',
    targetStatus: 'Draft',
    expectedConcurrency: reopened.draft.concurrencyToken,
    nowIso: '2026-01-03T01:10:00.000Z',
    draftPayload: {
      title: 'Tab 2 Rebased v2',
      description: 'Clean retry after reload',
      category: 'Daily Test',
      subject: 'History',
      topic: 'Modern India',
      durationMinutes: 30,
      questions: [...reopened.draft.questions, makeQuestion('hist-3', TEACHER_A_UID)]
    }
  });
  assert.equal(retried.updatedDraftVersion, 2);
  const finalDoc = (await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)))).data()!;
  assert.equal(finalDoc.title, 'Tab 2 Rebased v2');
  assert.equal(finalDoc.totalQuestions, 3);
});

test('long 45-question chunked draft reduces to 5-question inline draft with atomic stale chunk cleanup under Spark rules', async () => {
  const teacherADb = testEnv
    .authenticatedContext(TEACHER_A_UID, { email: 'teacher-a@example.com', email_verified: true })
    .firestore();
  const teacherBDb = testEnv
    .authenticatedContext(TEACHER_B_UID, { email: 'teacher-b@example.com', email_verified: true })
    .firestore();
  const studentDb = testEnv
    .authenticatedContext(STUDENT_UID, { email: 'student@example.com', email_verified: true })
    .firestore();
  const adminDb = testEnv
    .authenticatedContext(ADMIN_UID, { email: 'admin@example.com', email_verified: true })
    .firestore();

  const draftId = 'test-long-45-draft';
  const create45 = buildCreateTestPayload({
    id: draftId,
    title: 'Full GS 45Q Draft',
    description: 'Long chunked draft paper',
    category: 'Mock Test',
    subject: 'General Studies',
    topic: 'Mixed Syllabus',
    durationMinutes: 60,
    createdBy: TEACHER_A_UID,
    teacherName: 'Prof. Asha',
    questions: makeQuestions(45, 'gs', TEACHER_A_UID, 1),
    status: 'Draft',
    nowIso: '2026-01-04T00:00:00.000Z'
  });
  await writeNewTestLikeCreateTest(teacherADb, create45, '2026-01-04T00:00:00.000Z');

  // Verify chunked storage and student / Teacher B denials on chunks and private keys
  const preDoc = (await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)))).data()!;
  assert.equal(preDoc.questionStorage, 'chunks');
  assert.equal(preDoc.chunkCount, 2);
  assert.equal((preDoc.questions as unknown[]).length, 0);
  await assertFails(getDoc(doc(studentDb, 'tests', draftId, 'candidateChunks', '0')));
  await assertFails(getDoc(doc(teacherBDb, 'tests', draftId, 'candidateChunks', '0')));
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', draftId)));

  // Hydrate all 45Q chunks + private answer keys via authorized teacher reads
  const loadedQuestions = await fetchAuthorizedChunks(teacherADb, draftId);
  assert.equal(loadedQuestions.length, 45);
  const keySnap = await assertSucceeds(getDoc(doc(teacherADb, 'testAnswerKeys', draftId)));
  const opened = prepareEditableDraftState({
    sourceTest: normalizeTestSnapshot(draftId, preDoc),
    answerKeyDoc: keySnap.data() as TestAnswerKeyDoc,
    loadedQuestions,
    viewerUid: TEACHER_A_UID,
    fallbackTeacherName: 'Prof. Asha'
  });
  assert.equal(opened.ok, true);
  assert.equal(opened.draft.questions.length, 45);
  assert.equal(opened.draft.concurrencyToken.questionCount, 45);

  // Reduce 45Q (2 chunks) -> 5Q (inline), deleting stale chunks '0' and '1' atomically
  const reduced = await runQuizContextDraftUpdate({
    db: teacherADb,
    testId: draftId,
    callerUid: TEACHER_A_UID,
    callerName: 'Prof. Asha',
    targetStatus: 'Draft',
    expectedConcurrency: opened.draft.concurrencyToken,
    nowIso: '2026-01-04T01:00:00.000Z',
    draftPayload: {
      title: 'Trimmed 5Q Draft',
      description: 'Reduced from 45Q to 5Q',
      category: 'Daily Test',
      subject: 'General Studies',
      topic: 'Mixed Syllabus',
      durationMinutes: 10,
      questions: opened.draft.questions.slice(0, 5)
    }
  });
  assert.equal(reduced.storageMode, 'inline');
  assert.deepEqual(reduced.writtenChunkIds, []);
  assert.deepEqual(reduced.deletedStaleChunkIds, ['0', '1']);
  assert.equal(reduced.updatedDraftVersion, 1);

  // Confirm chunks 0 and 1 are deleted in Firestore and inline test + private keys match 5Q
  const postChunkSnap = await assertSucceeds(
    getDocs(collection(teacherADb, 'tests', draftId, 'candidateChunks'))
  );
  assert.equal(postChunkSnap.size, 0);
  const postDoc = (await assertSucceeds(getDoc(doc(teacherADb, 'tests', draftId)))).data()!;
  assert.equal(postDoc.questionStorage, 'inline');
  assert.equal(postDoc.chunkCount, 0);
  assert.equal(postDoc.totalQuestions, 5);
  assert.equal(postDoc.maxMarks, 5);
  assert.equal(postDoc.marksPerCorrect, 1);
  assert.equal(postDoc.negativeMarks, 0.33);
  assert.equal(postDoc.updatedAt, '2026-01-04T01:00:00.000Z');
  assert.equal(postDoc.draftVersion, 1);
  assert.equal((postDoc.questions as Array<Record<string, unknown>>).length, 5);
  for (const q of postDoc.questions as Array<Record<string, unknown>>) {
    assert.equal('correctAnswer' in q, false);
    assert.equal('explanation' in q, false);
  }
  const postKeyDoc = (await assertSucceeds(getDoc(doc(teacherADb, 'testAnswerKeys', draftId)))).data()!;
  assert.equal(postKeyDoc.questionCount, 5);
  assert.equal(Object.keys(postKeyDoc.questionKeys as Record<string, unknown>).length, 5);

  // Reopen the reduced 5Q inline draft and submit for Admin Approval -> visible in Admin pending queue
  const reopened5 = prepareEditableDraftState({
    sourceTest: normalizeTestSnapshot(draftId, postDoc),
    answerKeyDoc: postKeyDoc as TestAnswerKeyDoc,
    viewerUid: TEACHER_A_UID
  });
  assert.equal(reopened5.ok, true);
  await runQuizContextDraftUpdate({
    db: teacherADb,
    testId: draftId,
    callerUid: TEACHER_A_UID,
    callerName: 'Prof. Asha',
    targetStatus: 'Pending Approval',
    expectedConcurrency: reopened5.draft.concurrencyToken,
    nowIso: '2026-01-04T02:00:00.000Z',
    draftPayload: {
      title: 'Trimmed 5Q Final Submission',
      description: 'Ready after chunk cleanup',
      category: 'Daily Test',
      subject: 'General Studies',
      topic: 'Mixed Syllabus',
      durationMinutes: 10,
      questions: reopened5.draft.questions
    }
  });
  const pendingSnap = await assertSucceeds(
    getDocs(query(collection(adminDb, 'tests'), where('status', '==', 'Pending Approval')))
  );
  assert.deepEqual(pendingSnap.docs.map(d => d.id), [draftId]);
});

test('Spark rules allow updatedAt/draftVersion on teacher Draft while blocking spoofing and inline answer leaks', async () => {
  const teacherADb = testEnv
    .authenticatedContext(TEACHER_A_UID, { email: 'teacher-a@example.com', email_verified: true })
    .firestore();

  const draftId = 'test-rules-compat-1';
  const draft = buildCreateTestPayload({
    id: draftId,
    title: 'Rules Compatibility Draft',
    description: 'Verifies Spark rules compatibility',
    category: 'Daily Test',
    subject: 'Polity',
    topic: 'Fundamental Rights',
    durationMinutes: 15,
    createdBy: TEACHER_A_UID,
    teacherName: 'Prof. Asha',
    questions: makeQuestions(1, 'rc', TEACHER_A_UID),
    status: 'Draft',
    nowIso: '2026-01-05T00:00:00.000Z'
  });
  await writeNewTestLikeCreateTest(teacherADb, draft, '2026-01-05T00:00:00.000Z');

  // Cannot spoof approvalStatus, approvedBy, or Published status even with valid updatedAt/draftVersion
  await assertFails(
    updateDoc(doc(teacherADb, 'tests', draftId), {
      status: 'Published',
      updatedAt: '2026-01-05T01:00:00.000Z',
      draftVersion: 1
    })
  );
  await assertFails(
    updateDoc(doc(teacherADb, 'tests', draftId), {
      approvalStatus: 'Approved',
      approvedBy: TEACHER_A_UID,
      updatedAt: '2026-01-05T01:00:00.000Z',
      draftVersion: 1
    })
  );

  // Cannot leak correctAnswer inside public questions array during draft update
  const leakedQ = {
    id: 'rc-1',
    statement: 'Leaked Q',
    options: { A: '1', B: '2', C: '3', D: '4' },
    correctAnswer: 'A',
    subject: 'Polity',
    topic: 'FR',
    difficulty: 'Easy',
    marks: 1,
    createdBy: TEACHER_A_UID,
    createdByName: 'Prof. Asha'
  };
  await assertFails(
    updateDoc(doc(teacherADb, 'tests', draftId), {
      questions: [leakedQ],
      updatedAt: '2026-01-05T01:00:00.000Z',
      draftVersion: 1
    })
  );
});
