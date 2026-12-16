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
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore
} from 'firebase/firestore';

type EmulatorFirestore =
  | Firestore
  | ReturnType<ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']>;

const PROJECT_ID = 'demo-sanskar-narutoquiz-rules';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const OWNER_EMAIL = 'sandeepgarg6375494692@gmail.com';

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const [EMULATOR_HOSTNAME, EMULATOR_PORT_STR] = EMULATOR_HOST.split(':');

let testEnv: RulesTestEnvironment;

function makeSanitizedQuestion(testId: string, index: number) {
  return {
    id: `q-${index}`,
    testId,
    statement: `Sample question statement ${index + 1}`,
    statementHindi: `नमूना प्रश्न ${index + 1}`,
    imageURL: `https://example.com/q-${index}.png`,
    options: {
      A: 'Option A',
      B: 'Option B',
      C: 'Option C',
      D: 'Option D'
    },
    subject: 'Physics',
    topic: 'Mechanics',
    difficulty: 'Moderate',
    marks: 2,
    createdBy: 'teacher-1',
    createdByName: 'Teacher One'
  };
}

function makeAnswerKeysMap(count: number, startIndex = 0) {
  const keys: Record<string, { correctAnswer: 'A' | 'B' | 'C' | 'D'; explanation: string; marks: number }> = {};
  for (let i = startIndex; i < startIndex + count; i++) {
    keys[`q-${i}`] = {
      correctAnswer: (['A', 'B', 'C', 'D'] as const)[i % 4],
      explanation: `Verified explanation for q-${i}`,
      marks: 2
    };
  }
  return keys;
}

function makeInlineTestDoc(testId: string, createdBy: string, questionCount: number, overrides: Record<string, unknown> = {}) {
  const questions = Array.from({ length: questionCount }, (_, idx) => ({
    ...makeSanitizedQuestion(testId, idx),
    createdBy
  }));
  return {
    id: testId,
    title: `Inline Assessment ${testId}`,
    category: 'Mock Test',
    subject: 'Physics',
    topic: 'Mechanics',
    durationMinutes: 60,
    maxMarks: Math.max(2, questionCount * 2),
    status: 'Draft',
    createdBy,
    hasPrivateAnswerKeys: true,
    questionStorage: 'inline',
    chunkCount: 0,
    totalQuestions: questionCount,
    questions,
    ...overrides
  };
}

function makeChunkedTestDoc(
  testId: string,
  createdBy: string,
  totalQuestions: number,
  chunkCount: number,
  overrides: Record<string, unknown> = {}
) {
  return {
    id: testId,
    title: `Chunked Assessment ${testId}`,
    category: 'Mock Test',
    subject: 'Physics',
    topic: 'Full Syllabus',
    durationMinutes: 180,
    maxMarks: totalQuestions * 2,
    status: 'Draft',
    createdBy,
    hasPrivateAnswerKeys: true,
    questionStorage: 'chunks',
    chunkCount,
    totalQuestions,
    questions: [],
    ...overrides
  };
}

function makeAnswerKeyDoc(testId: string, createdBy: string, totalQuestions: number) {
  return {
    testId,
    createdBy,
    questionKeys: makeAnswerKeysMap(totalQuestions),
    questionCount: totalQuestions,
    updatedAt: '2026-12-12T00:00:00.000Z'
  };
}

async function seedUserAndRoles() {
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
      setDoc(doc(db, 'users', 'student-2'), {
        id: 'student-2',
        uid: 'student-2',
        email: 'student2@example.com',
        role: 'student',
        accountStatus: 'Active'
      }),
      setDoc(doc(db, 'users', 'suspended-user'), {
        id: 'suspended-user',
        uid: 'suspended-user',
        email: 'suspended@example.com',
        role: 'student',
        accountStatus: 'Suspended'
      }),
      setDoc(doc(db, 'users', 'teacher-1'), {
        id: 'teacher-1',
        uid: 'teacher-1',
        email: 'teacher1@example.com',
        role: 'teacher',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Approved'
      }),
      setDoc(doc(db, 'teacherProfiles', 'teacher-1'), {
        id: 'teacher-1',
        name: 'Teacher One',
        email: 'teacher1@example.com',
        status: 'Approved'
      }),
      setDoc(doc(db, 'users', 'teacher-2'), {
        id: 'teacher-2',
        uid: 'teacher-2',
        email: 'teacher2@example.com',
        role: 'teacher',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Approved'
      }),
      setDoc(doc(db, 'teacherProfiles', 'teacher-2'), {
        id: 'teacher-2',
        name: 'Teacher Two',
        email: 'teacher2@example.com',
        status: 'Approved'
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
        name: 'Pending Teacher',
        email: 'pending@example.com',
        status: 'Pending'
      }),
      setDoc(doc(db, 'users', 'split-teacher'), {
        id: 'split-teacher',
        uid: 'split-teacher',
        email: 'split@example.com',
        role: 'teacher',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Approved'
      }),
      setDoc(doc(db, 'teacherProfiles', 'split-teacher'), {
        id: 'split-teacher',
        name: 'Suspended Profile Teacher',
        email: 'split@example.com',
        status: 'Suspended'
      }),
      setDoc(doc(db, 'users', 'admin-1'), {
        id: 'admin-1',
        uid: 'admin-1',
        email: 'admin1@example.com',
        role: 'admin',
        accountStatus: 'Active'
      })
    ]);
  });
}

async function writeChunkedTestBatch(
  db: EmulatorFirestore,
  testId: string,
  createdBy: string,
  totalQuestions: number,
  overrides: Record<string, unknown> = {}
) {
  const firestoreDb = db as unknown as Firestore;
  const chunkCount = Math.ceil(totalQuestions / 40);
  const batch = writeBatch(firestoreDb);
  batch.set(doc(firestoreDb, 'tests', testId), makeChunkedTestDoc(testId, createdBy, totalQuestions, chunkCount, overrides));
  batch.set(doc(firestoreDb, 'testAnswerKeys', testId), makeAnswerKeyDoc(testId, createdBy, totalQuestions));
  for (let c = 0; c < chunkCount; c++) {
    const start = c * 40;
    const count = Math.min(40, totalQuestions - start);
    const chunkQuestions = Array.from({ length: count }, (_, idx) => ({
      ...makeSanitizedQuestion(testId, start + idx),
      createdBy
    }));
    batch.set(doc(firestoreDb, 'tests', testId, 'candidateChunks', String(c)), {
      testId,
      chunkIndex: c,
      questions: chunkQuestions,
      updatedAt: '2026-12-12T00:00:00.000Z'
    });
  }
  await batch.commit();
}

before(async () => {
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
  await seedUserAndRoles();
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

test('Unauthenticated & Student read/write boundaries, PII isolation, and privilege escalation prevention', async () => {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const adminDb = ctx.firestore();
    await setDoc(doc(adminDb, 'tests', 'pub-test'), makeInlineTestDoc('pub-test', 'teacher-1', 2, { status: 'Published' }));
    await setDoc(doc(adminDb, 'testAnswerKeys', 'pub-test'), makeAnswerKeyDoc('pub-test', 'teacher-1', 2));
    await setDoc(doc(adminDb, 'tests', 'draft-test'), makeInlineTestDoc('draft-test', 'teacher-1', 2, { status: 'Draft' }));
    await setDoc(
      doc(adminDb, 'tests', 'legacy-pub'),
      makeInlineTestDoc('legacy-pub', 'teacher-1', 1, { status: 'Published', hasPrivateAnswerKeys: false })
    );
    await setDoc(doc(adminDb, 'examSessions', 'sess-1'), { testId: 'pub-test', studentId: 'student-1' });
    await setDoc(doc(adminDb, 'testAttempts', 'att-1'), {
      id: 'att-1',
      testId: 'pub-test',
      studentId: 'student-1',
      obtainedMarks: 4,
      maxMarks: 4,
      submittedAt: '2026-12-12T00:00:00.000Z'
    });
    await setDoc(doc(adminDb, 'testAttempts', 'att-2'), {
      id: 'att-2',
      testId: 'pub-test',
      studentId: 'student-2',
      obtainedMarks: 2,
      maxMarks: 4,
      submittedAt: '2026-12-12T00:00:00.000Z'
    });
    await setDoc(doc(adminDb, 'leaderboardEntries', 'student-1'), {
      id: 'student-1',
      studentId: 'student-1',
      name: 'Student One',
      lifetimePoints: 10,
      dailyPoints: 10,
      weeklyPoints: 10,
      testsAttempted: 1,
      updatedAt: '2026-12-12T00:00:00.000Z'
    });
  });

  const anonDb = testEnv.unauthenticatedContext().firestore();
  const s1Db = testEnv.authenticatedContext('student-1', { email: 'student1@example.com' }).firestore();
  const suspendedDb = testEnv.authenticatedContext('suspended-user', { email: 'suspended@example.com' }).firestore();

  // Public/Student test reading: Published+migrated allowed; Draft and Legacy denied
  await assertSucceeds(getDoc(doc(anonDb, 'tests', 'pub-test')));
  await assertSucceeds(getDoc(doc(s1Db, 'tests', 'pub-test')));
  await assertFails(getDoc(doc(anonDb, 'tests', 'draft-test')));
  await assertFails(getDoc(doc(s1Db, 'tests', 'draft-test')));
  await assertFails(getDoc(doc(s1Db, 'tests', 'legacy-pub')));

  // Unauthenticated list query must fail unless filtered to Published + hasPrivateAnswerKeys==true
  await assertFails(getDocs(collection(anonDb, 'tests')));
  await assertSucceeds(
    getDocs(query(collection(anonDb, 'tests'), where('status', '==', 'Published'), where('hasPrivateAnswerKeys', '==', true)))
  );

  // Answer keys & exam sessions strictly blocked from students/public
  await assertFails(getDoc(doc(anonDb, 'testAnswerKeys', 'pub-test')));
  await assertFails(getDoc(doc(s1Db, 'testAnswerKeys', 'pub-test')));
  await assertFails(getDocs(collection(s1Db, 'testAnswerKeys')));
  await assertFails(getDoc(doc(s1Db, 'examSessions', 'sess-1')));

  // Attempts: student can read own, CANNOT read other student's, CANNOT create own attempt directly
  await assertSucceeds(getDoc(doc(s1Db, 'testAttempts', 'att-1')));
  await assertFails(getDoc(doc(s1Db, 'testAttempts', 'att-2')));
  await assertFails(
    setDoc(doc(s1Db, 'testAttempts', 'forged-att'), {
      id: 'forged-att',
      testId: 'pub-test',
      studentId: 'student-1',
      obtainedMarks: 999,
      maxMarks: 4,
      submittedAt: '2026-12-12T00:00:00.000Z'
    })
  );

  // Leaderboard: student can update display name/avatar only, CANNOT inflate points
  await assertSucceeds(
    updateDoc(doc(s1Db, 'leaderboardEntries', 'student-1'), {
      name: 'Student One Renamed',
      updatedAt: '2026-12-12T01:00:00.000Z'
    })
  );
  await assertFails(
    updateDoc(doc(s1Db, 'leaderboardEntries', 'student-1'), {
      lifetimePoints: 9999
    })
  );

  // Privilege escalation & cross-user read checks
  await assertFails(getDoc(doc(s1Db, 'users', 'student-2')));
  await assertFails(updateDoc(doc(s1Db, 'users', 'student-1'), { role: 'admin' }));
  await assertFails(
    setDoc(doc(s1Db, 'teacherProfiles', 'student-1'), {
      id: 'student-1',
      name: 'Fake Prof',
      email: 'student1@example.com',
      status: 'Approved'
    })
  );

  // Suspended user blocked from mutating bookmarks
  await assertFails(
    setDoc(doc(suspendedDb, 'bookmarks', 'bm-1'), {
      id: 'bm-1',
      userId: 'suspended-user',
      questionId: 'q-0'
    })
  );

  // Unauthenticated reads on contactMessages must fail cleanly (PERMISSION_DENIED, no Null evaluation error)
  await assertFails(getDoc(doc(anonDb, 'contactMessages', 'msg-1')));
});

test('Teacher RBAC: unapproved/split-brain denied, approved isolated to own Draft/Pending tests, Admin can publish', async () => {
  const pendingDb = testEnv.authenticatedContext('pending-teacher').firestore();
  const splitDb = testEnv.authenticatedContext('split-teacher').firestore();
  const t1Db = testEnv.authenticatedContext('teacher-1').firestore();
  const t2Db = testEnv.authenticatedContext('teacher-2').firestore();
  const adminDb = testEnv.authenticatedContext('admin-1').firestore();
  const ownerDb = testEnv
    .authenticatedContext('root-owner-uid', { email: OWNER_EMAIL, email_verified: true })
    .firestore();

  // Unapproved & split-brain suspended-profile teachers cannot write tests
  const writeInlineDraft = async (db: EmulatorFirestore, testId: string, uid: string, status = 'Draft') => {
    const firestoreDb = db as unknown as Firestore;
    const batch = writeBatch(firestoreDb);
    batch.set(doc(firestoreDb, 'tests', testId), makeInlineTestDoc(testId, uid, 3, { status }));
    batch.set(doc(firestoreDb, 'testAnswerKeys', testId), makeAnswerKeyDoc(testId, uid, 3));
    await batch.commit();
  };

  await assertFails(writeInlineDraft(pendingDb, 't-pending', 'pending-teacher'));
  await assertFails(writeInlineDraft(splitDb, 't-split', 'split-teacher'));

  // Approved teacher-1 succeeds creating Draft inline test + keys
  await assertSucceeds(writeInlineDraft(t1Db, 't1-draft', 'teacher-1', 'Draft'));

  // Approved teacher-1 CANNOT self-publish
  await assertFails(writeInlineDraft(t1Db, 't1-selfpub', 'teacher-1', 'Published'));

  // Approved teacher-2 CANNOT read, modify, or delete teacher-1's Draft test or testAnswerKeys
  await assertFails(getDoc(doc(t2Db, 'tests', 't1-draft')));
  await assertFails(getDoc(doc(t2Db, 'testAnswerKeys', 't1-draft')));
  await assertFails(updateDoc(doc(t2Db, 'tests', 't1-draft'), { title: 'Hijacked' }));
  await assertFails(deleteDoc(doc(t2Db, 'tests', 't1-draft')));

  // Admin can read teacher-1's keys & publish the test; root owner email also works
  await assertSucceeds(getDoc(doc(adminDb, 'testAnswerKeys', 't1-draft')));
  await assertSucceeds(updateDoc(doc(adminDb, 'tests', 't1-draft'), { status: 'Published' }));
  await assertSucceeds(getDoc(doc(ownerDb, 'tests', 't1-draft')));

  // Teacher-1 CANNOT delete already-Published test
  await assertFails(deleteDoc(doc(t1Db, 'tests', 't1-draft')));
});

test('Inline secret smuggling fails closed at indices 0, 39, 40, 49, 50, and 199 (real Firestore Rules engine)', async () => {
  const t1Db = testEnv.authenticatedContext('teacher-1').firestore();

  // Index 0 inline with correctAnswer
  {
    const batch = writeBatch(t1Db);
    const badDoc = makeInlineTestDoc('bad-idx-0', 'teacher-1', 2);
    (badDoc.questions[0] as Record<string, unknown>).correctAnswer = 'A';
    batch.set(doc(t1Db, 'tests', 'bad-idx-0'), badDoc);
    batch.set(doc(t1Db, 'testAnswerKeys', 'bad-idx-0'), makeAnswerKeyDoc('bad-idx-0', 'teacher-1', 2));
    await assertFails(batch.commit());
  }

  // Index 39 (40th element of inline test) with explanation or unknown field
  {
    const batch = writeBatch(t1Db);
    const badDoc = makeInlineTestDoc('bad-idx-39', 'teacher-1', 40);
    (badDoc.questions[39] as Record<string, unknown>).explanation = 'Leaked secret at index 39!';
    batch.set(doc(t1Db, 'tests', 'bad-idx-39'), badDoc);
    batch.set(doc(t1Db, 'testAnswerKeys', 'bad-idx-39'), makeAnswerKeyDoc('bad-idx-39', 'teacher-1', 40));
    await assertFails(batch.commit());
  }

  // Index 40 (first element of chunk 1) & Index 49 / 50 inside chunk 1 with secret key
  for (const targetIdx of [40, 49, 50]) {
    const tid = `bad-idx-${targetIdx}`;
    const total = targetIdx + 1;
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', tid), makeChunkedTestDoc(tid, 'teacher-1', total, 2));
    batch.set(doc(t1Db, 'testAnswerKeys', tid), makeAnswerKeyDoc(tid, 'teacher-1', total));
    batch.set(doc(t1Db, 'tests', tid, 'candidateChunks', '0'), {
      testId: tid,
      chunkIndex: 0,
      questions: Array.from({ length: 40 }, (_, i) => makeSanitizedQuestion(tid, i))
    });
    const chunk1Qs = Array.from({ length: total - 40 }, (_, i) => {
      const q = makeSanitizedQuestion(tid, 40 + i) as Record<string, unknown>;
      if (40 + i === targetIdx) q.answer = 'B';
      return q;
    });
    batch.set(doc(t1Db, 'tests', tid, 'candidateChunks', '1'), {
      testId: tid,
      chunkIndex: 1,
      questions: chunk1Qs
    });
    await assertFails(batch.commit());
  }

  // Index 199 (last element of chunk 4 in 200-question test) with correctAnswer
  {
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', 'bad-idx-199'), makeChunkedTestDoc('bad-idx-199', 'teacher-1', 200, 5));
    batch.set(doc(t1Db, 'testAnswerKeys', 'bad-idx-199'), makeAnswerKeyDoc('bad-idx-199', 'teacher-1', 200));
    for (let c = 0; c < 5; c++) {
      const qs = Array.from({ length: 40 }, (_, i) => {
        const q = makeSanitizedQuestion('bad-idx-199', c * 40 + i) as Record<string, unknown>;
        if (c === 4 && i === 39) q.correctAnswer = 'D';
        return q;
      });
      batch.set(doc(t1Db, 'tests', 'bad-idx-199', 'candidateChunks', String(c)), {
        testId: 'bad-idx-199',
        chunkIndex: c,
        questions: qs
      });
    }
    await assertFails(batch.commit());
  }
});

test('Malicious orphan chunks, partial chunk deletions, and answer-key desync are blocked by real Firestore Rules', async () => {
  const t1Db = testEnv.authenticatedContext('teacher-1').firestore();

  // 1. Orphan candidateChunks/0 without tests/{testId}
  await assertFails(
    setDoc(doc(t1Db, 'tests', 'orphan-test', 'candidateChunks', '0'), {
      testId: 'orphan-test',
      chunkIndex: 0,
      questions: [makeSanitizedQuestion('orphan-test', 0)]
    })
  );

  // 2. Writing candidateChunks/0 with test doc but WITHOUT testAnswerKeys doc
  {
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', 'no-keys-chunk'), makeChunkedTestDoc('no-keys-chunk', 'teacher-1', 41, 2));
    batch.set(doc(t1Db, 'tests', 'no-keys-chunk', 'candidateChunks', '0'), {
      testId: 'no-keys-chunk',
      chunkIndex: 0,
      questions: Array.from({ length: 40 }, (_, i) => makeSanitizedQuestion('no-keys-chunk', i))
    });
    batch.set(doc(t1Db, 'tests', 'no-keys-chunk', 'candidateChunks', '1'), {
      testId: 'no-keys-chunk',
      chunkIndex: 1,
      questions: [makeSanitizedQuestion('no-keys-chunk', 40)]
    });
    await assertFails(batch.commit());
  }

  // 3. Writing extra unused chunk candidateChunks/2 when chunkCount == 2
  {
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', 'extra-chunk'), makeChunkedTestDoc('extra-chunk', 'teacher-1', 41, 2));
    batch.set(doc(t1Db, 'testAnswerKeys', 'extra-chunk'), makeAnswerKeyDoc('extra-chunk', 'teacher-1', 41));
    batch.set(doc(t1Db, 'tests', 'extra-chunk', 'candidateChunks', '0'), {
      testId: 'extra-chunk',
      chunkIndex: 0,
      questions: Array.from({ length: 40 }, (_, i) => makeSanitizedQuestion('extra-chunk', i))
    });
    batch.set(doc(t1Db, 'tests', 'extra-chunk', 'candidateChunks', '1'), {
      testId: 'extra-chunk',
      chunkIndex: 1,
      questions: [makeSanitizedQuestion('extra-chunk', 40)]
    });
    batch.set(doc(t1Db, 'tests', 'extra-chunk', 'candidateChunks', '2'), {
      testId: 'extra-chunk',
      chunkIndex: 2,
      questions: [makeSanitizedQuestion('extra-chunk', 41)]
    });
    await assertFails(batch.commit());
  }

  // Seed a valid 41-question chunked Draft test
  await assertSucceeds(writeChunkedTestBatch(t1Db, 'chunk-valid-41', 'teacher-1', 41));

  // 4. Single-chunk orphan delete leaving test claiming chunkCount==2 must FAIL
  await assertFails(deleteDoc(doc(t1Db, 'tests', 'chunk-valid-41', 'candidateChunks', '1')));

  // 5. Desynced testAnswerKeys update with mismatched questionCount must FAIL
  await assertFails(updateDoc(doc(t1Db, 'testAnswerKeys', 'chunk-valid-41'), { questionCount: 0, questionKeys: {} }));

  // 6. Full cleanup batch deleting test + all chunks + answer keys succeeds
  {
    const batch = writeBatch(t1Db);
    batch.delete(doc(t1Db, 'tests', 'chunk-valid-41', 'candidateChunks', '0'));
    batch.delete(doc(t1Db, 'tests', 'chunk-valid-41', 'candidateChunks', '1'));
    batch.delete(doc(t1Db, 'testAnswerKeys', 'chunk-valid-41'));
    batch.delete(doc(t1Db, 'tests', 'chunk-valid-41'));
    await assertSucceeds(batch.commit());
  }
});

test('Exact 38 / 39 / 40 / 41 / 200 / 201 boundaries, CEL 1000-expression ceiling, and Firestore batch access limits', async () => {
  const t1Db = testEnv.authenticatedContext('teacher-1').firestore();
  const adminDb = testEnv.authenticatedContext('admin-1').firestore();
  const studentDb = testEnv.authenticatedContext('student-1').firestore();

  // A. 38, 39 (Tail4 worst-case), and exact 40-question inline tests + teacher update MUST succeed under 1,000 CEL limit
  for (const n of [38, 39, 40]) {
    const tid = `inline-${n}`;
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', tid), makeInlineTestDoc(tid, 'teacher-1', n));
    batch.set(doc(t1Db, 'testAnswerKeys', tid), makeAnswerKeyDoc(tid, 'teacher-1', n));
    await assertSucceeds(batch.commit());
  }
  await assertSucceeds(updateDoc(doc(t1Db, 'tests', 'inline-40'), { title: 'Updated Inline 40 Title' }));

  // B. 41-question inline bypass attempt MUST fail
  {
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', 'inline-41'), makeInlineTestDoc('inline-41', 'teacher-1', 41));
    batch.set(doc(t1Db, 'testAnswerKeys', 'inline-41'), makeAnswerKeyDoc('inline-41', 'teacher-1', 41));
    await assertFails(batch.commit());
  }

  // C. 41-question & 51-question chunked tests MUST succeed
  await assertSucceeds(writeChunkedTestBatch(t1Db, 'chunked-41', 'teacher-1', 41));
  await assertSucceeds(writeChunkedTestBatch(t1Db, 'chunked-51', 'teacher-1', 51));

  // D. Exact 200-question max chunked test (7-doc batch: test + answerKeys + 5 chunks x 40 items)
  // Proves BOTH real Firestore batch/single-op document-access limits (<= 9 <= 10/20) AND per-chunk 40-item CEL < 1,000 limit!
  await assertSucceeds(writeChunkedTestBatch(t1Db, 'chunked-200', 'teacher-1', 200));

  // D2. Approved Teacher can perform a single-doc update on the Draft 200-question chunked test (accesses 8 docs <= 10)
  await assertSucceeds(updateDoc(doc(t1Db, 'tests', 'chunked-200'), { title: 'Updated Chunked 200 Draft' }));

  // E. Admin publishes the 200-question test (single-doc write accessing <= 7 distinct docs); Student reads test + all 5 chunks, fails on keys
  await assertSucceeds(updateDoc(doc(adminDb, 'tests', 'chunked-200'), { status: 'Published' }));
  await assertSucceeds(getDoc(doc(studentDb, 'tests', 'chunked-200')));
  const chunksSnap = await assertSucceeds(getDocs(collection(studentDb, 'tests', 'chunked-200', 'candidateChunks')));
  assert.equal(chunksSnap.size, 5);
  await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', 'chunked-200')));

  // F. Teacher creates, shrinks (200 -> 41 deleting stale chunks 2..4), and deletes a 200-question Draft test cleanly
  await assertSucceeds(writeChunkedTestBatch(t1Db, 'chunked-shrink', 'teacher-1', 200));
  {
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', 'chunked-shrink'), makeChunkedTestDoc('chunked-shrink', 'teacher-1', 41, 2));
    batch.set(doc(t1Db, 'testAnswerKeys', 'chunked-shrink'), makeAnswerKeyDoc('chunked-shrink', 'teacher-1', 41));
    batch.set(doc(t1Db, 'tests', 'chunked-shrink', 'candidateChunks', '1'), {
      testId: 'chunked-shrink',
      chunkIndex: 1,
      questions: [{ ...makeSanitizedQuestion('chunked-shrink', 40), createdBy: 'teacher-1' }],
      updatedAt: '2026-12-12T01:00:00.000Z'
    });
    batch.delete(doc(t1Db, 'tests', 'chunked-shrink', 'candidateChunks', '2'));
    batch.delete(doc(t1Db, 'tests', 'chunked-shrink', 'candidateChunks', '3'));
    batch.delete(doc(t1Db, 'tests', 'chunked-shrink', 'candidateChunks', '4'));
    await assertSucceeds(batch.commit());
  }
  {
    const batch = writeBatch(t1Db);
    batch.delete(doc(t1Db, 'tests', 'chunked-shrink', 'candidateChunks', '0'));
    batch.delete(doc(t1Db, 'tests', 'chunked-shrink', 'candidateChunks', '1'));
    batch.delete(doc(t1Db, 'testAnswerKeys', 'chunked-shrink'));
    batch.delete(doc(t1Db, 'tests', 'chunked-shrink'));
    await assertSucceeds(batch.commit());
  }

  // G. 201-question chunked attempt MUST fail
  {
    const batch = writeBatch(t1Db);
    batch.set(doc(t1Db, 'tests', 'chunked-201'), makeChunkedTestDoc('chunked-201', 'teacher-1', 201, 5));
    batch.set(doc(t1Db, 'testAnswerKeys', 'chunked-201'), makeAnswerKeyDoc('chunked-201', 'teacher-1', 201));
    for (let c = 0; c < 5; c++) {
      const len = c === 4 ? 41 : 40;
      batch.set(doc(t1Db, 'tests', 'chunked-201', 'candidateChunks', String(c)), {
        testId: 'chunked-201',
        chunkIndex: c,
        questions: Array.from({ length: len }, (_, i) => makeSanitizedQuestion('chunked-201', c * 40 + i))
      });
    }
    await assertFails(batch.commit());
  }
});

test('Migration of legacy Published 41-50 inline & 50-item chunked (200) tests prevents answer exposure and preserves Published access & rollback', async () => {
  const { planTestAnswerKeyMigration, rollbackTestAnswerKeyMigration, runTestAnswerKeyMigration } = await import(
    './migrateTestAnswerKeys.ts'
  );
  const { sanitizeQuestionsForCandidatePure } = await import('../src/lib/testAnswerKeys.ts');
  type LegacyStoreTypes = import('./migrateTestAnswerKeys.ts').MigrationStoreAdapter;
  type LegacyBackupEntry = import('./migrateTestAnswerKeys.ts').MigrationBackupEntry;
  type QuizTest = import('../src/types/quiz.ts').Test;
  type QuizChunk = import('../src/types/quiz.ts').CandidateQuestionChunkDoc;
  type QuizKeyDoc = import('../src/types/quiz.ts').TestAnswerKeyDoc;

  const makeFullQs = (tid: string, count: number) =>
    Array.from({ length: count }, (_, idx) => ({
      ...makeSanitizedQuestion(tid, idx),
      difficulty: 'Medium' as const,
      correctAnswer: (['A', 'B', 'C', 'D'] as const)[idx % 4],
      explanation: `Secret explanation ${idx}`
    }));

  const full45 = makeFullQs('pub-legacy-45', 45);
  const full200 = makeFullQs('pub-old50-200', 200);
  const sanitized200 = sanitizeQuestionsForCandidatePure(full200);

  // Seed legacy Published 45-question inline test (unmigrated) + previously stored 200-question 50x4 chunked Published test
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'tests', 'pub-legacy-45'), {
      id: 'pub-legacy-45',
      title: 'Legacy 45 Published Inline',
      description: 'Legacy inline',
      category: 'Mock Test',
      subject: 'Physics',
      topic: 'Optics',
      durationMinutes: 60,
      totalQuestions: 45,
      maxMarks: 90,
      marksPerCorrect: 2,
      negativeMarkingEnabled: false,
      negativeMarks: 0,
      status: 'Published',
      createdBy: 'teacher-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      questions: full45
    });

    await setDoc(doc(db, 'tests', 'pub-old50-200'), {
      id: 'pub-old50-200',
      title: 'Old 50-Item Chunked 200 Published',
      description: 'Previous 50x4 chunk layout',
      category: 'Mock Test',
      subject: 'Physics',
      topic: 'Full Syllabus',
      durationMinutes: 180,
      totalQuestions: 200,
      maxMarks: 400,
      marksPerCorrect: 2,
      negativeMarkingEnabled: false,
      negativeMarks: 0,
      status: 'Published',
      hasPrivateAnswerKeys: true,
      questionStorage: 'chunks',
      chunkCount: 4,
      createdBy: 'teacher-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      questions: []
    });
    await setDoc(doc(db, 'testAnswerKeys', 'pub-old50-200'), makeAnswerKeyDoc('pub-old50-200', 'teacher-1', 200));
    for (let c = 0; c < 4; c++) {
      await setDoc(doc(db, 'tests', 'pub-old50-200', 'candidateChunks', String(c)), {
        testId: 'pub-old50-200',
        chunkIndex: c,
        questions: sanitized200.slice(c * 50, (c + 1) * 50),
        updatedAt: '2026-05-01T00:00:00.000Z'
      });
    }
  });

  const anonDb = testEnv.unauthenticatedContext().firestore();
  const studentDb = testEnv.authenticatedContext('student-1').firestore();
  const adminDb = testEnv.authenticatedContext('admin-1').firestore();

  // 1. Before migration: legacy Published 45-inline test (containing secrets) MUST be blocked from public/student reads
  await assertFails(getDoc(doc(anonDb, 'tests', 'pub-legacy-45')));
  await assertFails(getDoc(doc(studentDb, 'tests', 'pub-legacy-45')));
  // Old 50-item chunked layout cannot pass a write under new 40-item rules until migrated
  await assertFails(updateDoc(doc(adminDb, 'tests', 'pub-old50-200'), { title: 'Blocked Pre-Migration' }));

  // 2. Execute migration through emulator Admin privileges
  const { getDocs: getDocsModular, collection: colModular } = await import('firebase/firestore');
  const buildEmulatorAdminAdapter = (): LegacyStoreTypes => ({
    async listAllTests() {
      let out: QuizTest[] = [];
      await testEnv.withSecurityRulesDisabled(async ctx => {
        const db = ctx.firestore() as unknown as Firestore;
        const snap = await getDocsModular(colModular(db, 'tests'));
        out = snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<QuizTest, 'id'>) }));
      });
      return out;
    },
    async getAnswerKeyDoc(testId: string) {
      let out: QuizKeyDoc | null = null;
      await testEnv.withSecurityRulesDisabled(async ctx => {
        const db = ctx.firestore() as unknown as Firestore;
        const snap = await getDoc(doc(db, 'testAnswerKeys', testId));
        out = snap.exists() ? (snap.data() as QuizKeyDoc) : null;
      });
      return out;
    },
    async getCandidateChunkEntries(testId: string) {
      let entries: Array<{ chunkId: string; doc: QuizChunk }> = [];
      await testEnv.withSecurityRulesDisabled(async ctx => {
        const db = ctx.firestore() as unknown as Firestore;
        const snap = await getDocsModular(colModular(db, 'tests', testId, 'candidateChunks'));
        entries = snap.docs
          .map(d => ({ chunkId: d.id, doc: d.data() as QuizChunk }))
          .sort((a, b) => Number(a.doc?.chunkIndex ?? a.chunkId) - Number(b.doc?.chunkIndex ?? b.chunkId));
      });
      return entries;
    },
    async writeAnswerKeyDoc(testId: string, keyDoc: QuizKeyDoc) {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await setDoc(doc(ctx.firestore(), 'testAnswerKeys', testId), keyDoc);
      });
    },
    async writeCandidateChunk(testId: string, chunkId: string, chunkDoc: QuizChunk) {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await setDoc(doc(ctx.firestore(), 'tests', testId, 'candidateChunks', chunkId), chunkDoc);
      });
    },
    async deleteCandidateChunk(testId: string, chunkId: string) {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await deleteDoc(doc(ctx.firestore(), 'tests', testId, 'candidateChunks', chunkId));
      });
    },
    async updateSanitizedTestDoc(testId: string, patch) {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await updateDoc(doc(ctx.firestore(), 'tests', testId), patch as Record<string, unknown>);
      });
    },
    async restoreTestSnapshotAtomic(entry: LegacyBackupEntry) {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        const db = ctx.firestore() as unknown as Firestore;
        await setDoc(doc(db, 'tests', entry.testId), entry.originalTest);
        if (entry.originalAnswerKeyExisted && entry.originalAnswerKey) {
          await setDoc(doc(db, 'testAnswerKeys', entry.testId), entry.originalAnswerKey);
        } else {
          await deleteDoc(doc(db, 'testAnswerKeys', entry.testId));
        }
        const existingSnap = await getDocsModular(colModular(db, 'tests', entry.testId, 'candidateChunks'));
        for (const d of existingSnap.docs) {
          await deleteDoc(d.ref);
        }
        for (const chunkEntry of entry.originalChunkEntries || []) {
          await setDoc(doc(db, 'tests', entry.testId, 'candidateChunks', chunkEntry.chunkId), chunkEntry.doc);
        }
      });
    }
  });

  const adapter = buildEmulatorAdminAdapter();
  const migrationResult = await runTestAnswerKeyMigration({
    store: adapter,
    dryRun: false,
    nowIso: '2026-12-12T00:00:00.000Z'
  });
  assert.equal(migrationResult.migrated, 2);
  assert.ok(migrationResult.backupSnapshot);

  // 3. After migration: BOTH Published tests & chunks are student-readable with ZERO exposed answer keys
  for (const [tid, expectedChunks, expectedQuestions] of [
    ['pub-legacy-45', 2, 45],
    ['pub-old50-200', 5, 200]
  ] as const) {
    const tSnap = await assertSucceeds(getDoc(doc(studentDb, 'tests', tid)));
    const tData = tSnap.data();
    assert.equal(tData?.questionStorage, 'chunks');
    assert.equal(tData?.chunkCount, expectedChunks);
    assert.equal(tData?.questions.length, 0);

    const cSnap = await assertSucceeds(getDocs(collection(studentDb, 'tests', tid, 'candidateChunks')));
    assert.equal(cSnap.size, expectedChunks);
    let totalRead = 0;
    for (const d of cSnap.docs) {
      const cData = d.data();
      totalRead += cData.questions.length;
      assert.ok(cData.questions.length <= 40);
      const rawJson = JSON.stringify(cData);
      assert.equal(rawJson.includes('correctAnswer'), false);
      assert.equal(rawJson.includes('explanation'), false);
      assert.equal(rawJson.includes('Secret explanation'), false);
    }
    assert.equal(totalRead, expectedQuestions);

    // Private answer key doc stays strictly denied for students & unauthenticated users
    await assertFails(getDoc(doc(studentDb, 'testAnswerKeys', tid)));
    await assertFails(getDoc(doc(anonDb, 'testAnswerKeys', tid)));

    // Admin updates on migrated 40-item chunked layout now SUCCEED under real Firestore Rules
    await assertSucceeds(updateDoc(doc(adminDb, 'tests', tid), { title: `Verified Post-Migration ${tid}` }));
  }

  // Re-running migration is idempotent (planTestAnswerKeyMigration sees already_migrated)
  const postTests = await adapter.listAllTests();
  for (const pt of postTests) {
    const k = await adapter.getAnswerKeyDoc(pt.id);
    const ce = (await adapter.getCandidateChunkEntries?.(pt.id)) || [];
    const plan = planTestAnswerKeyMigration(
      pt,
      k,
      '2026-12-12T00:10:00.000Z',
      ce.map(x => x.doc),
      ce.map(x => x.chunkId)
    );
    assert.equal(plan.action, 'already_migrated');
  }

  // 4. Rollback restores exact pre-migration legacy 45-inline and 50x4-chunked state
  const rb = await rollbackTestAnswerKeyMigration({
    store: adapter,
    backup: migrationResult.backupSnapshot
  });
  assert.equal(rb.restored, 2);

  // Legacy 45-inline returns to hidden/blocked state under rules (never exposes inline keys!)
  await assertFails(getDoc(doc(studentDb, 'tests', 'pub-legacy-45')));
  const restored200Chunks = await adapter.getCandidateChunkEntries?.('pub-old50-200');
  assert.equal(restored200Chunks?.length, 4);
  assert.equal(restored200Chunks?.[0].doc.questions.length, 50);
});

test('Client onboarding rules: student self-onboarding, pending teacher request, self-escalation block, and Admin approval unlocking teacher authoring', async () => {
  const applicantDb = testEnv
    .authenticatedContext('applicant-1', { email: 'applicant1@example.com' })
    .firestore();
  const adminDb = testEnv.authenticatedContext('admin-1').firestore();

  // 1. Self-escalation on users/{uid} create MUST fail
  await assertFails(
    setDoc(doc(applicantDb, 'users', 'applicant-1'), {
      id: 'applicant-1',
      uid: 'applicant-1',
      email: 'applicant1@example.com',
      role: 'admin',
      accountStatus: 'Active'
    })
  );
  await assertFails(
    setDoc(doc(applicantDb, 'users', 'applicant-1'), {
      id: 'applicant-1',
      uid: 'applicant-1',
      email: 'applicant1@example.com',
      role: 'teacher',
      accountStatus: 'Active'
    })
  );
  await assertFails(
    setDoc(doc(applicantDb, 'users', 'applicant-1'), {
      id: 'applicant-1',
      uid: 'applicant-1',
      email: 'applicant1@example.com',
      role: 'student',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Approved'
    })
  );

  // 2. Valid onboarding as student requesting teacher access + zeroed studentProfile + Pending teacherProfile SUCCEEDS
  await assertSucceeds(
    setDoc(doc(applicantDb, 'users', 'applicant-1'), {
      id: 'applicant-1',
      uid: 'applicant-1',
      name: 'Applicant One',
      email: 'applicant1@example.com',
      role: 'student',
      requestedRole: 'teacher',
      accountStatus: 'Active',
      teacherApprovalStatus: 'Pending'
    })
  );

  // Inflated studentProfiles initialization MUST fail; zeroed initialization MUST succeed
  await assertFails(
    setDoc(doc(applicantDb, 'studentProfiles', 'applicant-1'), {
      uid: 'applicant-1',
      totalTestsAttempted: 0,
      lifetimePoints: 500
    })
  );
  await assertSucceeds(
    setDoc(doc(applicantDb, 'studentProfiles', 'applicant-1'), {
      uid: 'applicant-1',
      rankTitle: 'Teacher Applicant (Student Access)',
      totalTestsAttempted: 0,
      totalQuestionsSolved: 0,
      averageAccuracy: 0,
      lifetimePoints: 0,
      currentDailyPoints: 0,
      currentWeeklyPoints: 0,
      currentGlobalRank: 0,
      streakDays: 0
    })
  );

  // Self-approved teacherProfiles create MUST fail; Pending teacherProfiles create MUST succeed
  await assertFails(
    setDoc(doc(applicantDb, 'teacherProfiles', 'applicant-1'), {
      id: 'applicant-1',
      name: 'Applicant One',
      email: 'applicant1@example.com',
      status: 'Approved'
    })
  );
  await assertSucceeds(
    setDoc(doc(applicantDb, 'teacherProfiles', 'applicant-1'), {
      id: 'applicant-1',
      name: 'Applicant One',
      email: 'applicant1@example.com',
      qualification: 'M.A. Political Science',
      specialization: 'GS Paper II',
      status: 'Pending'
    })
  );

  // 3. Before Admin approval, applicant CANNOT author tests
  const writeDraft = async (testId: string) => {
    const batch = writeBatch(applicantDb);
    batch.set(doc(applicantDb, 'tests', testId), makeInlineTestDoc(testId, 'applicant-1', 2, { status: 'Pending Approval' }));
    batch.set(doc(applicantDb, 'testAnswerKeys', testId), makeAnswerKeyDoc(testId, 'applicant-1', 2));
    await batch.commit();
  };
  await assertFails(writeDraft('applicant-before-approval'));

  // 4. Admin approves teacher request -> applicant unlocks Pending Approval test authoring
  await assertSucceeds(
    updateDoc(doc(adminDb, 'users', 'applicant-1'), {
      role: 'teacher',
      teacherApprovalStatus: 'Approved'
    })
  );
  await assertSucceeds(
    updateDoc(doc(adminDb, 'teacherProfiles', 'applicant-1'), {
      status: 'Approved'
    })
  );
  await assertSucceeds(writeDraft('applicant-after-approval'));

  // 5. Revoking/suspending teacherProfiles immediately blocks further authoring
  await assertSucceeds(
    updateDoc(doc(adminDb, 'teacherProfiles', 'applicant-1'), {
      status: 'Suspended'
    })
  );
  await assertFails(writeDraft('applicant-after-suspend'));
});

test('Phase 3 buildOnboardingPayloads produces zero undefined fields and passes real Firestore Rules for Student and Teacher tracks, plus Suspended & cross-teacher ownership enforcement', async () => {
  const { buildOnboardingPayloads } = await import('../src/lib/authConfig.ts');

  const stuDb = testEnv.authenticatedContext('onb-stu-1', { email: 'onbstu@example.com' }).firestore();
  const tchApplicantDb = testEnv
    .authenticatedContext('onb-tch-1', { email: 'onbtch@example.com' })
    .firestore();
  const teacher1Db = testEnv.authenticatedContext('teacher-1', { email: 't1@example.com' }).firestore();
  const teacher2Db = testEnv.authenticatedContext('teacher-2', { email: 't2@example.com' }).firestore();

  // 1. Student onboarding with undefined optional fields -> zero undefined keys & rules allow
  const stuPayloads = buildOnboardingPayloads({
    uid: 'onb-stu-1',
    name: 'Onboard Student',
    email: 'onbstu@example.com',
    photoURL: null,
    requestedTrack: 'student',
    qualification: undefined,
    specialization: undefined,
    nowIso: '2026-04-01T00:00:00.000Z'
  });
  assert.equal('qualification' in stuPayloads.userDoc, false);
  assert.equal('specialization' in stuPayloads.userDoc, false);
  assert.equal(stuPayloads.teacherProfileDoc, null);

  await assertSucceeds(setDoc(doc(stuDb, 'users', 'onb-stu-1'), stuPayloads.userDoc));
  await assertSucceeds(setDoc(doc(stuDb, 'studentProfiles', 'onb-stu-1'), stuPayloads.studentProfileDoc));

  // 2. Teacher onboarding with omitted optional qualification/specialization -> defaults safely, zero undefined
  const tchPayloads = buildOnboardingPayloads({
    uid: 'onb-tch-1',
    name: 'Onboard Teacher Applicant',
    email: 'onbtch@example.com',
    requestedTrack: 'teacher',
    qualification: undefined,
    specialization: undefined,
    nowIso: '2026-04-01T00:00:00.000Z'
  });
  assert.equal(tchPayloads.userDoc.role, 'student');
  assert.equal(tchPayloads.userDoc.teacherApprovalStatus, 'Pending');
  assert.equal(tchPayloads.userDoc.qualification, 'Academic Faculty');
  assert.ok(tchPayloads.teacherProfileDoc);
  assert.equal(tchPayloads.teacherProfileDoc?.qualification, 'Academic Faculty');
  assert.equal(
    Object.values(tchPayloads.teacherProfileDoc || {}).some(v => v === undefined),
    false
  );

  await assertSucceeds(setDoc(doc(tchApplicantDb, 'users', 'onb-tch-1'), tchPayloads.userDoc));
  await assertSucceeds(
    setDoc(doc(tchApplicantDb, 'studentProfiles', 'onb-tch-1'), tchPayloads.studentProfileDoc)
  );
  await assertSucceeds(
    setDoc(doc(tchApplicantDb, 'teacherProfiles', 'onb-tch-1'), tchPayloads.teacherProfileDoc!)
  );

  // 3. Seed approved teacher-1, approved teacher-2, suspended student, and teacher-1 owned assets
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await Promise.all([
      setDoc(doc(db, 'users', 'teacher-1'), {
        uid: 'teacher-1',
        id: 'teacher-1',
        email: 't1@example.com',
        role: 'teacher',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Approved'
      }),
      setDoc(doc(db, 'teacherProfiles', 'teacher-1'), {
        id: 'teacher-1',
        name: 'Teacher One',
        email: 't1@example.com',
        status: 'Approved'
      }),
      setDoc(doc(db, 'users', 'teacher-2'), {
        uid: 'teacher-2',
        id: 'teacher-2',
        email: 't2@example.com',
        role: 'teacher',
        accountStatus: 'Active',
        teacherApprovalStatus: 'Approved'
      }),
      setDoc(doc(db, 'teacherProfiles', 'teacher-2'), {
        id: 'teacher-2',
        name: 'Teacher Two',
        email: 't2@example.com',
        status: 'Approved'
      }),
      setDoc(doc(db, 'questions', 'q-owned-1'), {
        id: 'q-owned-1',
        statement: 'Teacher 1 private bank question?',
        options: { A: '1', B: '2', C: '3', D: '4' },
        correctAnswer: 'A',
        subject: 'History',
        marks: 2,
        createdBy: 'teacher-1'
      }),
      setDoc(doc(db, 'tests', 't1-private-draft'), makeInlineTestDoc('t1-private-draft', 'teacher-1', 2, { status: 'Draft' })),
      setDoc(doc(db, 'testAnswerKeys', 't1-private-draft'), makeAnswerKeyDoc('t1-private-draft', 'teacher-1', 2)),
      setDoc(doc(db, 'leaderboardEntries', 'onb-stu-1'), {
        id: 'onb-stu-1',
        studentId: 'onb-stu-1',
        name: 'Onboard Student',
        lifetimePoints: 100,
        dailyPoints: 50,
        weeklyPoints: 100,
        testsAttempted: 1,
        updatedAt: '2026-04-01T00:00:00.000Z'
      })
    ]);
  });

  // Cross-teacher ownership isolation: teacher-1 reads own, teacher-2 denied
  await assertSucceeds(getDoc(doc(teacher1Db, 'questions', 'q-owned-1')));
  await assertSucceeds(getDoc(doc(teacher1Db, 'testAnswerKeys', 't1-private-draft')));
  await assertFails(getDoc(doc(teacher2Db, 'questions', 'q-owned-1')));
  await assertFails(getDoc(doc(teacher2Db, 'tests', 't1-private-draft')));
  await assertFails(getDoc(doc(teacher2Db, 'testAnswerKeys', 't1-private-draft')));
  await assertFails(deleteDoc(doc(teacher2Db, 'questions', 'q-owned-1')));

  // 4. Suspend onb-stu-1 and teacher-1 -> rules immediately block mutations/protected teacher reads
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await updateDoc(doc(db, 'users', 'onb-stu-1'), { accountStatus: 'Suspended' });
    await updateDoc(doc(db, 'users', 'teacher-1'), { accountStatus: 'Suspended' });
  });

  await assertFails(
    setDoc(doc(stuDb, 'bookmarks', 'bm-susp-1'), {
      id: 'bm-susp-1',
      userId: 'onb-stu-1',
      questionId: 'q-0'
    })
  );
  await assertFails(
    updateDoc(doc(stuDb, 'studentProfiles', 'onb-stu-1'), {
      rankTitle: 'Tampered',
      lifetimePoints: 0,
      totalTestsAttempted: 0
    })
  );
  await assertFails(
    updateDoc(doc(stuDb, 'leaderboardEntries', 'onb-stu-1'), {
      name: 'Suspended Edit',
      updatedAt: '2026-04-01T01:00:00.000Z'
    })
  );
  await assertFails(
    setDoc(doc(stuDb, 'auditLogs', 'log-susp-1'), {
      id: 'log-susp-1',
      actor: 'Student',
      action: 'Self log',
      target: 'onb-stu-1',
      status: 'Success'
    })
  );

  // Suspended approved teacher loses private bank/key reads & authoring
  await assertFails(getDoc(doc(teacher1Db, 'questions', 'q-owned-1')));
  await assertFails(getDoc(doc(teacher1Db, 'testAnswerKeys', 't1-private-draft')));
  await assertFails(deleteDoc(doc(teacher1Db, 'tests', 't1-private-draft')));
});


