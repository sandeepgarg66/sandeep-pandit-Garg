import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import { doc, getDoc, updateDoc, writeBatch } from 'firebase/firestore';
import type {
  Question,
  QuestionOptionKey,
  Test,
  TestAttempt,
  TestCategory,
  UserAccount
} from '../src/types/quiz.ts';
import { normalizeStatementKey, parseBulkTextToQuestionsPure } from '../src/lib/questionParser.ts';
import { PUBLIC_PRACTICE_QUESTIONS } from '../src/lib/publicPractice.ts';
import { splitTestForPrivateAnswerKeys } from '../src/lib/testAnswerKeys.ts';
import { createApiApp } from '../server/apiApp.ts';
import { createAdminExamStoreForDb, type VerifiedCallerToken } from '../server/firebaseAdmin.ts';

const DEMO_PROJECT_ID = 'demo-sanskar-private-rehearsal';
const LOOPBACK_HOST_PATTERN = /^127\.0\.0\.1:([1-9][0-9]{0,4})$/;
const MAX_PAPER_FILE_BYTES = 128 * 1024;
const EXPECTED_QUESTIONS_PER_FILE = 5;
const EXPECTED_MARKS_PER_QUESTION = 2;
const EXPECTED_MAX_MARKS = EXPECTED_QUESTIONS_PER_FILE * EXPECTED_MARKS_PER_QUESTION;
const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;

const SLOT_CATEGORIES: ReadonlyArray<{ prefix: string; category: TestCategory }> = [
  { prefix: '01-', category: 'Daily Test' },
  { prefix: '02-', category: 'Weekly Test' },
  { prefix: '03-', category: 'Mock Test' },
  { prefix: '04-', category: 'Chapter Test' },
  { prefix: '05-', category: 'Subject-wise Test' },
  { prefix: '06-', category: 'PYQ Test' }
];

const FORBIDDEN_CLOUD_ENV_VARS = [
  'GOOGLE_APPLICATION_CREDENTIALS',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'FIREBASE_PRIVATE_KEY',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_CONFIG'
] as const;

interface ParsedPaperSet {
  slot: string;
  category: TestCategory;
  questions: Question[];
}

function resolveLocalEmulatorHost(): { host: string; port: number; hostPort: string } {
  assert.match(DEMO_PROJECT_ID, /^demo-[a-z0-9-]+$/, 'Project ID must use a demo- prefix.');

  for (const key of FORBIDDEN_CLOUD_ENV_VARS) {
    const val = process.env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      throw new Error('Cloud credential environment overrides are not permitted for local rehearsal.');
    }
  }

  const rawHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (typeof rawHost !== 'string' || rawHost.length === 0) {
    throw new Error('FIRESTORE_EMULATOR_HOST must be explicitly set to 127.0.0.1:<port>.');
  }

  const match = LOOPBACK_HOST_PATTERN.exec(rawHost);
  if (!match) {
    throw new Error('FIRESTORE_EMULATOR_HOST must use literal 127.0.0.1:<numeric-port>.');
  }

  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('FIRESTORE_EMULATOR_HOST port must be an integer between 1 and 65535.');
  }

  return { host: '127.0.0.1', port, hostPort: `127.0.0.1:${port}` };
}

function readRegularBoundedUtf8File(baseRealDir: string, entryName: string): string {
  if (entryName.includes('/') || entryName.includes('\\') || entryName === '.' || entryName === '..') {
    throw new Error('Invalid paper entry name.');
  }

  const candidatePath = path.resolve(baseRealDir, entryName);
  if (!candidatePath.startsWith(baseRealDir + path.sep)) {
    throw new Error('Paper path escaped supplied folder.');
  }

  const stat = fs.lstatSync(candidatePath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
    throw new Error('Paper files must be non-linked regular files.');
  }
  if (stat.size <= 0 || stat.size > MAX_PAPER_FILE_BYTES) {
    throw new Error('Paper file size is outside allowed bounds.');
  }

  const fd = fs.openSync(candidatePath, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile() || fdStat.nlink > 1 || fdStat.size <= 0 || fdStat.size > MAX_PAPER_FILE_BYTES) {
      throw new Error('Paper file failed safety verification.');
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function loadAndValidatePaperSets(folderArg: string, teacherUid: string): ParsedPaperSet[] {
  const resolvedFolder = path.resolve(folderArg);
  const folderStat = fs.lstatSync(resolvedFolder);
  if (folderStat.isSymbolicLink() || !folderStat.isDirectory()) {
    throw new Error('Private folder argument must be a real directory (not a symlink).');
  }

  const realFolder = fs.realpathSync(resolvedFolder);
  const txtEntries = fs
    .readdirSync(realFolder, { withFileTypes: true })
    .filter(entry => entry.name.toLowerCase().endsWith('.txt'))
    .map(entry => {
      if (entry.isSymbolicLink() || !entry.isFile()) {
        throw new Error('Private folder may only contain regular non-symlink .txt files.');
      }
      return entry.name;
    })
    .sort((a, b) => a.localeCompare(b));

  if (txtEntries.length !== SLOT_CATEGORIES.length) {
    throw new Error(`Expected exactly ${SLOT_CATEGORIES.length} .txt files in private folder.`);
  }

  const seenStatements = new Set<string>();
  for (const pub of PUBLIC_PRACTICE_QUESTIONS) {
    for (const text of [pub.statement, pub.statementHindi]) {
      if (typeof text === 'string') {
        const key = normalizeStatementKey(text);
        if (key) seenStatements.add(key);
      }
    }
  }

  const matchedNames = new Set<string>();
  const paperSets: ParsedPaperSet[] = [];

  for (const slotDef of SLOT_CATEGORIES) {
    const matches = txtEntries.filter(name => name.startsWith(slotDef.prefix));
    if (matches.length !== 1 || matchedNames.has(matches[0])) {
      throw new Error(`Expected exactly one file matching prefix ${slotDef.prefix}.`);
    }
    matchedNames.add(matches[0]);

    const rawText = readRegularBoundedUtf8File(realFolder, matches[0]);
    const parsed = parseBulkTextToQuestionsPure(
      rawText,
      'General Studies',
      slotDef.category,
      'Medium',
      'file',
      EXPECTED_MARKS_PER_QUESTION
    );

    if (parsed.length !== EXPECTED_QUESTIONS_PER_FILE) {
      throw new Error(`Slot ${slotDef.prefix} must contain exactly ${EXPECTED_QUESTIONS_PER_FILE} parsed MCQs.`);
    }

    const slotLabel = slotDef.prefix.slice(0, 2);
    const questions: Question[] = parsed.map((item, idx) => {
      const label = `slot ${slotLabel} question ${idx + 1}`;
      const options = (['A', 'B', 'C', 'D'] as const).map(k => item.options[k].trim());
      if (options.some(opt => opt.length === 0) || new Set(options.map(o => o.toLowerCase())).size !== 4) {
        throw new Error(`Invalid or duplicate options in ${label}.`);
      }

      if (Object.values(item.validationFlags).some(Boolean)) {
        throw new Error(`Validation flag raised in ${label}.`);
      }
      if (!item.selected) {
        throw new Error(`Parsed item not selected in ${label}.`);
      }
      if (item.correctAnswer !== 'A' && item.correctAnswer !== 'B' && item.correctAnswer !== 'C' && item.correctAnswer !== 'D') {
        throw new Error(`Invalid answer key in ${label}.`);
      }
      if (!item.explanation.trim()) {
        throw new Error(`Missing explanation in ${label}.`);
      }
      if (item.marks !== EXPECTED_MARKS_PER_QUESTION) {
        throw new Error(`Expected ${EXPECTED_MARKS_PER_QUESTION} marks in ${label}.`);
      }

      const stmtKeys = [item.statement, item.statementHindi ?? '']
        .map(normalizeStatementKey)
        .filter(Boolean);
      if (stmtKeys.length === 0 || stmtKeys.some(key => seenStatements.has(key))) {
        throw new Error(`Empty or duplicate question statement in ${label}.`);
      }
      stmtKeys.forEach(key => seenStatements.add(key));

      return {
        id: `q-${slotLabel}-${idx + 1}`,
        statement: item.statement.trim(),
        ...(item.statementHindi?.trim() ? { statementHindi: item.statementHindi.trim() } : {}),
        options: {
          A: options[0],
          B: options[1],
          C: options[2],
          D: options[3]
        },
        correctAnswer: item.correctAnswer as QuestionOptionKey,
        explanation: item.explanation.trim(),
        subject: item.subject || 'General Studies',
        topic: item.topic || slotDef.category,
        difficulty: item.difficulty,
        marks: EXPECTED_MARKS_PER_QUESTION,
        createdBy: teacherUid
      };
    });

    paperSets.push({
      slot: slotLabel,
      category: slotDef.category,
      questions
    });
  }

  return paperSets;
}

function makeMockUser(uid: string, role: UserAccount['role'], approvedTeacher: boolean, nowIso: string): UserAccount {
  return {
    uid,
    id: uid,
    name: `Rehearsal ${role}`,
    displayName: `Rehearsal ${role}`,
    email: `${uid}@example.com`,
    role,
    accountStatus: 'Active',
    teacherApprovalStatus: approvedTeacher ? 'Approved' : 'None',
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

async function main(): Promise<void> {
  if (process.argv.length !== 3 || !process.argv[2]?.trim()) {
    throw new Error('Usage: node --import tsx scripts/rehearsePrivatePapers.ts <private-folder>');
  }

  const emulator = resolveLocalEmulatorHost();
  const runId = crypto.randomBytes(8).toString('hex');
  const nowIso = new Date().toISOString();

  const teacherUid = `teacher-${runId}`;
  const adminUid = `admin-${runId}`;
  const studentUid = `student-${runId}`;
  const studentToken = `mock-student-token-${runId}`;

  const paperSets = loadAndValidatePaperSets(process.argv[2], teacherUid);

  const rulesPath = path.resolve(path.dirname(path.dirname(path.resolve(process.argv[1]))), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  let testEnv: RulesTestEnvironment | undefined;
  let adminApp: App | undefined;
  let server: ReturnType<ReturnType<typeof createApiApp>['listen']> | undefined;

  try {
    testEnv = await initializeTestEnvironment({
      projectId: DEMO_PROJECT_ID,
      firestore: {
        rules,
        host: emulator.host,
        port: emulator.port
      }
    });

    adminApp = initializeApp({ projectId: DEMO_PROJECT_ID }, `rehearsal-admin-${runId}`);
    const adminDb: AdminFirestore = getFirestore(adminApp);

    await Promise.all([
      adminDb.collection('users').doc(teacherUid).set(makeMockUser(teacherUid, 'teacher', true, nowIso)),
      adminDb.collection('teacherProfiles').doc(teacherUid).set({
        id: teacherUid,
        name: 'Rehearsal teacher',
        email: `${teacherUid}@example.com`,
        status: 'Approved'
      }),
      adminDb.collection('users').doc(adminUid).set(makeMockUser(adminUid, 'admin', false, nowIso)),
      adminDb.collection('users').doc(studentUid).set(makeMockUser(studentUid, 'student', false, nowIso))
    ]);

    const mockCallerToken: VerifiedCallerToken = {
      uid: studentUid,
      email: `${studentUid}@example.com`,
      emailVerified: true,
      name: 'Rehearsal student',
      claims: {}
    };

    const app = createApiApp({
      verifyIdToken: async idToken => {
        if (idToken !== studentToken) {
          throw new Error('Invalid mock token.');
        }
        return mockCallerToken;
      },
      createExamStore: () => createAdminExamStoreForDb(adminDb),
      isAdminSdkConfigured: () => true
    });

    server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const teacherDb = testEnv.authenticatedContext(teacherUid, { email: `${teacherUid}@example.com` }).firestore();
    const adminClientDb = testEnv.authenticatedContext(adminUid, { email: `${adminUid}@example.com` }).firestore();
    const studentClientDb = testEnv.authenticatedContext(studentUid, { email: `${studentUid}@example.com` }).firestore();

    for (const set of paperSets) {
      const testId = `rehearsal-${set.slot}-${runId}`;
      const fullTest: Test = {
        id: testId,
        title: `${set.category} Rehearsal ${set.slot}`,
        description: 'Local emulator private paper rehearsal',
        category: set.category,
        subject: 'General Studies',
        topic: set.category,
        durationMinutes: 15,
        totalQuestions: EXPECTED_QUESTIONS_PER_FILE,
        maxMarks: EXPECTED_MAX_MARKS,
        marksPerCorrect: EXPECTED_MARKS_PER_QUESTION,
        negativeMarkingEnabled: true,
        negativeMarks: 0.5,
        status: 'Pending Approval',
        approvalStatus: 'Pending',
        createdBy: teacherUid,
        createdAt: nowIso,
        questions: set.questions.map(q => ({ ...q, testId }))
      };

      const split = splitTestForPrivateAnswerKeys(fullTest, nowIso);

      // 1. Approved teacher saves private-key draft via real Firestore rules
      const batch = writeBatch(teacherDb);
      batch.set(doc(teacherDb, 'tests', testId), split.sanitizedTest);
      batch.set(doc(teacherDb, 'testAnswerKeys', testId), split.answerKeyDoc);
      for (const chunk of split.candidateChunks) {
        batch.set(doc(teacherDb, 'tests', testId, 'candidateChunks', chunk.chunkId), chunk.doc);
      }
      await assertSucceeds(batch.commit());

      // Draft and private keys are inaccessible to student
      await assertFails(getDoc(doc(studentClientDb, 'tests', testId)));
      await assertFails(getDoc(doc(studentClientDb, 'testAnswerKeys', testId)));

      // 2. Admin publishes test via real Firestore rules
      await assertSucceeds(
        updateDoc(doc(adminClientDb, 'tests', testId), {
          status: 'Published',
          approvalStatus: 'Approved',
          approvedBy: adminUid,
          approvedAt: nowIso
        })
      );

      // Private answer keys remain blocked for student after publishing
      await assertFails(getDoc(doc(studentClientDb, 'testAnswerKeys', testId)));

      // 3. HTTP start exam (mock student identity + real emulator store)
      const startRes = await fetch(`${baseUrl}/api/exams/${testId}/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` }
      });
      assert.equal(startRes.status, 200, `Slot ${set.slot}: start returned ${startRes.status}`);
      const startBody = (await startRes.json()) as {
        test: { questions: Array<Record<string, unknown>> };
      };
      assert.equal(startBody.test.questions.length, EXPECTED_QUESTIONS_PER_FILE);
      for (const q of startBody.test.questions) {
        assert.equal('correctAnswer' in q, false, `Slot ${set.slot}: answer key leaked on start`);
      }

      // 4. Submit exact correct choices read from private server answer key doc
      const answers: Record<string, QuestionOptionKey> = {};
      for (const [qId, priv] of Object.entries(split.answerKeyDoc.questionKeys)) {
        answers[qId] = priv.correctAnswer;
      }

      const submitRes = await fetch(`${baseUrl}/api/exams/${testId}/submit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ answers })
      });
      assert.equal(submitRes.status, 200, `Slot ${set.slot}: submit returned ${submitRes.status}`);
      const submitBody = (await submitRes.json()) as { attempt: TestAttempt };
      assert.equal(submitBody.attempt.obtainedMarks, EXPECTED_MAX_MARKS);
      assert.equal(submitBody.attempt.maxMarks, EXPECTED_MAX_MARKS);

      // 5. Verify persisted score and duplicate submit rejection (409)
      const attemptsSnap = await adminDb
        .collection('testAttempts')
        .where('testId', '==', testId)
        .where('studentId', '==', studentUid)
        .get();
      assert.equal(attemptsSnap.size, 1, `Slot ${set.slot}: expected single persisted attempt`);
      assert.equal(attemptsSnap.docs[0].data().obtainedMarks, EXPECTED_MAX_MARKS);

      const dupRes = await fetch(`${baseUrl}/api/exams/${testId}/submit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ answers })
      });
      assert.equal(dupRes.status, 409, `Slot ${set.slot}: duplicate submit must return 409`);

      process.stdout.write(
        `PASS | ${set.slot} | ${set.category} | score=${EXPECTED_MAX_MARKS}/${EXPECTED_MAX_MARKS} | attempts=1 | duplicate=${dupRes.status}\n`
      );
    }

    process.stdout.write(`SUMMARY: ${paperSets.length}/${paperSets.length} categories passed.\n`);
  } finally {
    if (server) {
      await new Promise<void>(resolve => server!.close(() => resolve()));
    }
    if (testEnv) {
      await testEnv.cleanup();
    }
    if (adminApp) {
      await deleteApp(adminApp);
    }
  }
}

main().catch(err => {
  const safeMessage =
    err instanceof Error && err.message
      ? err.message
      : 'Private paper rehearsal failed.';
  process.stderr.write(`FAIL: ${safeMessage}\n`);
  process.exitCode = 1;
});
