import {
  collection,
  getDocs,
  query,
  where,
  limit
} from 'firebase/firestore';
import { db } from './firebase';
import {
  Test,
  Question,
  TestAttempt,
  StudentResponseKey,
  QuestionState,
  SanitizedExamQuestion,
  ActiveExamTest
} from '../types/quiz';

const ATTEMPTS_COLLECTION = 'testAttempts';

export type { SanitizedExamQuestion };

export interface ActiveExamSession {
  testId: string;
  studentId: string;
  startedAt: string;
  serverDeadlineMs: number;
  answers: Record<string, StudentResponseKey>;
  questionStates: Record<string, QuestionState>;
  currentQuestionIndex: number;
  isSubmitted?: boolean;
  lastSavedAt?: string;
}

/**
 * Strips answer keys and explanations from questions before sending to candidate examination view.
 * Security Invariant: Students must NEVER receive correctAnswer or explanation during an active examination.
 */
export function sanitizeQuestionsForCandidate(questions: Question[]): SanitizedExamQuestion[] {
  return questions.map(q => ({
    id: q.id,
    testId: q.testId,
    statement: q.statement,
    statementHindi: q.statementHindi,
    imageURL: q.imageURL,
    options: {
      A: q.options.A,
      B: q.options.B,
      C: q.options.C,
      D: q.options.D
    },
    subject: q.subject,
    topic: q.topic,
    difficulty: q.difficulty,
    marks: q.marks
  }));
}

export function sanitizeTestForCandidate(test: Test): ActiveExamTest {
  return {
    ...test,
    questions: sanitizeQuestionsForCandidate(test.questions)
  };
}

/**
 * Checks if a candidate has already attempted a test.
 * One Student + One Test = One Attempt.
 */
export async function checkStudentAttempted(testId: string, studentId: string): Promise<TestAttempt | null> {
  if (!studentId || !testId) return null;

  try {
    const q = query(
      collection(db, ATTEMPTS_COLLECTION),
      where('testId', '==', testId),
      where('studentId', '==', studentId),
      limit(1)
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const docData = snap.docs[0].data();
      return docData as TestAttempt;
    }
    return null;
  } catch (error) {
    console.warn('Attempt check error:', error);
    const localAttemptKey = `attempt_completed_${testId}_${studentId}`;
    const cached = localStorage.getItem(localAttemptKey);
    if (cached) {
      try {
        return JSON.parse(cached) as TestAttempt;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Fetch all official submissions made by a candidate for performance records.
 */
export async function fetchCandidateSubmissions(studentId: string): Promise<TestAttempt[]> {
  if (!studentId) return [];

  const q = query(
    collection(db, ATTEMPTS_COLLECTION),
    where('studentId', '==', studentId)
  );
  const snap = await getDocs(q);
  const results: TestAttempt[] = [];
  snap.forEach(d => {
    results.push(d.data() as TestAttempt);
  });
  results.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
  return results;
}

export function persistExamSession(
  sessionOrTestId: ActiveExamSession | string,
  studentId?: string,
  data?: Partial<ActiveExamSession>
): void {
  if (typeof sessionOrTestId === 'string') {
    const sId = studentId || 'anonymous';
    const sessionKey = `active_session_${sessionOrTestId}_${sId}`;
    let existingObj: Record<string, unknown> = {};
    try {
      const stored = localStorage.getItem(sessionKey);
      if (stored) existingObj = JSON.parse(stored);
    } catch {
      existingObj = {};
    }
    const merged: ActiveExamSession = {
      testId: sessionOrTestId,
      studentId: sId,
      startedAt: String(data?.startedAt ?? existingObj.startedAt ?? ''),
      serverDeadlineMs: Number(data?.serverDeadlineMs ?? existingObj.serverDeadlineMs ?? 0),
      answers: (data?.answers ?? existingObj.answers ?? {}) as Record<string, StudentResponseKey>,
      questionStates: (data?.questionStates ?? existingObj.questionStates ?? {}) as Record<string, QuestionState>,
      currentQuestionIndex: Number(data?.currentQuestionIndex ?? existingObj.currentQuestionIndex ?? 0),
      isSubmitted: Boolean(data?.isSubmitted ?? existingObj.isSubmitted ?? false),
      lastSavedAt: data?.lastSavedAt
    };
    localStorage.setItem(sessionKey, JSON.stringify(merged));
  } else {
    const sessionKey = `active_session_${sessionOrTestId.testId}_${sessionOrTestId.studentId}`;
    const sanitizedSession: ActiveExamSession = {
      testId: sessionOrTestId.testId,
      studentId: sessionOrTestId.studentId,
      startedAt: sessionOrTestId.startedAt,
      serverDeadlineMs: sessionOrTestId.serverDeadlineMs,
      answers: sessionOrTestId.answers,
      questionStates: sessionOrTestId.questionStates,
      currentQuestionIndex: sessionOrTestId.currentQuestionIndex,
      isSubmitted: sessionOrTestId.isSubmitted,
      lastSavedAt: sessionOrTestId.lastSavedAt
    };
    localStorage.setItem(sessionKey, JSON.stringify(sanitizedSession));
  }
}

/**
 * Clears the active exam session upon final test submission or cancellation.
 */
export function clearExamSession(testId: string, studentId: string): void {
  const sessionKey = `active_session_${testId}_${studentId}`;
  localStorage.removeItem(sessionKey);
}
