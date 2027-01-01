import type {
  Question,
  QuestionOptionKey,
  Test,
  TestAnswerKeyDoc,
  TestCategory
} from '../types/quiz.ts';
import {
  DEFAULT_QUESTION_MARKS,
  applyOfficialFixedMarkingScheme,
  resolveQuestionMarks
} from './questionMarks.ts';
import { isValidMcqForPersistence } from './questionPersistence.ts';
import {
  MAX_TOTAL_TEST_QUESTIONS,
  assembleQuestionsFromChunks,
  hydrateTestWithPrivateAnswerKeys,
  normalizeOptionKey
} from './testAnswerKeys.ts';

export interface ClonedTestDraft {
  title: string;
  description: string;
  category: TestCategory;
  subject: string;
  topic: string;
  durationMinutes: number;
  totalQuestions: number;
  maxMarks: number;
  marksPerCorrect: number;
  negativeMarkingEnabled: boolean;
  negativeMarks: number;
  status: 'Draft';
  questions: Question[];
}

export type PrepareClonedTestResult =
  | { ok: true; draft: ClonedTestDraft }
  | { ok: false; error: string };

const ALLOWED_TEST_CATEGORIES = new Set<TestCategory>([
  'Daily Test',
  'Weekly Test',
  'Mock Test',
  'PYQ Test',
  'Chapter Test',
  'Subject-wise Test'
]);

/**
 * Formats the cloned draft title by suffixing the source title with ` (Copy)`.
 */
export function formatClonedTestTitle(sourceTitle: string | undefined | null): string {
  const trimmed = String(sourceTitle || '').trim();
  const base = trimmed || 'Untitled Assessment';
  return `${base} (Copy)`;
}

/**
 * Returns true when a source test stores its candidate questions in subcollection chunks
 * that have not yet been hydrated into `sourceTest.questions`.
 */
export function testNeedsChunkFetchForClone(sourceTest: Pick<Test, 'questions' | 'questionStorage' | 'totalQuestions'>): boolean {
  const inlineQuestions = Array.isArray(sourceTest.questions) ? sourceTest.questions : [];
  if (inlineQuestions.length > 0) return false;
  return sourceTest.questionStorage === 'chunks' || Number(sourceTest.totalQuestions) > 0;
}

/**
 * Returns true when any question in `sourceTest` is missing a valid A-D answer key
 * (or questions have not been loaded yet), requiring an owner-authorized private key fetch.
 */
export function testNeedsAnswerKeyFetchForClone(sourceTest: Pick<Test, 'questions'>): boolean {
  const qs = Array.isArray(sourceTest.questions) ? sourceTest.questions : [];
  if (qs.length === 0) return true;
  return qs.some(q => normalizeOptionKey((q as Partial<Question>)?.correctAnswer) === null);
}

/**
 * Returns a fresh Question object containing only allowed authoring fields and
 * explicitly stripping any `testId` back-pointer to the source test.
 */
export function sanitizeClonedQuestion(
  q: Question,
  viewerUid: string,
  fallbackAuthorName: string
): Question {
  const normalizedKey = normalizeOptionKey(q.correctAnswer);
  if (!normalizedKey) {
    throw new Error(`Question "${q.id || 'unknown'}" is missing a valid A-D answer key.`);
  }

  const difficulty: 'Easy' | 'Medium' | 'Hard' =
    q.difficulty === 'Easy' || q.difficulty === 'Medium' || q.difficulty === 'Hard'
      ? q.difficulty
      : 'Medium';

  const cloned: Question = {
    id: String(q.id || '').trim(),
    statement: String(q.statement || '').trim(),
    options: {
      A: String(q.options?.A || '').trim(),
      B: String(q.options?.B || '').trim(),
      C: String(q.options?.C || '').trim(),
      D: String(q.options?.D || '').trim()
    },
    correctAnswer: normalizedKey as QuestionOptionKey,
    explanation: String(q.explanation || 'Refer to standard curriculum material for review.').trim(),
    subject: String(q.subject || 'General Studies').trim(),
    topic: String(q.topic || 'General Topic').trim(),
    difficulty,
    marks: resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS),
    createdBy: viewerUid,
    createdByName: String(q.createdByName || fallbackAuthorName || 'Faculty Educator').trim()
  };

  if (typeof q.statementHindi === 'string' && q.statementHindi.trim()) {
    cloned.statementHindi = q.statementHindi.trim();
  }
  if (typeof q.imageURL === 'string' && q.imageURL.trim()) {
    cloned.imageURL = q.imageURL.trim();
  }

  return cloned;
}

export type HydrateOwnedTestQuestionsResult =
  | {
      ok: true;
      questions: Question[];
      durationMinutes: number;
      category: TestCategory;
    }
  | { ok: false; error: string };

/**
 * Shared fail-closed hydration and validation pipeline for an educator's own test.
 * Reused safely by both Copy Test (creates a new draft) and Edit Draft (updates an existing draft in place).
 */
export function hydrateAndValidateOwnedTestQuestions(params: {
  sourceTest: Test | null | undefined;
  answerKeyDoc?: TestAnswerKeyDoc | null;
  loadedChunks?: Array<{ chunkIndex?: number; questions?: Question[] }>;
  loadedQuestions?: Question[];
  viewerUid: string | null | undefined;
  fallbackTeacherName?: string;
  actionLabel?: 'copy' | 'edit';
}): HydrateOwnedTestQuestionsResult {
  const {
    sourceTest,
    answerKeyDoc,
    loadedChunks,
    loadedQuestions,
    viewerUid,
    fallbackTeacherName = 'Faculty Educator',
    actionLabel = 'copy'
  } = params;

  const isEdit = actionLabel === 'edit';
  const actionHindi = isEdit ? 'ड्राफ्ट संपादन' : 'कॉपी';
  const actionVerbHindi = isEdit ? 'संपादित कर' : 'की ही कॉपी बना';
  const cancelVerbHindi = isEdit ? 'ड्राफ्ट खोलना रद्द किया गया।' : 'कॉपी रद्द की गई।';

  const cleanViewerUid = String(viewerUid || '').trim();
  if (!cleanViewerUid) {
    return {
      ok: false,
      error: isEdit
        ? 'Authentication required: कृपया ड्राफ्ट संपादित करने के लिए साइन इन करें।'
        : 'Authentication required: कृपया टेस्ट की कॉपी बनाने के लिए साइन इन करें।'
    };
  }

  if (!sourceTest || typeof sourceTest !== 'object') {
    return {
      ok: false,
      error: 'स्रोत टेस्ट उपलब्ध नहीं है। (Source assessment not found.)'
    };
  }

  if (sourceTest.createdBy !== cleanViewerUid) {
    return {
      ok: false,
      error: `Access Denied: आप केवल अपने स्वयं के बनाए हुए टेस्ट ${actionVerbHindi} सकते हैं। (You can only ${isEdit ? 'edit drafts' : 'copy tests'} you own.)`
    };
  }

  if (answerKeyDoc !== undefined && answerKeyDoc !== null) {
    if (answerKeyDoc.testId && answerKeyDoc.testId !== sourceTest.id) {
      return {
        ok: false,
        error: `Security Error: उत्तर कुंजी (answer key) इस टेस्ट से मेल नहीं खाती। ${actionHindi} रोका गया।`
      };
    }
    if (answerKeyDoc.createdBy && answerKeyDoc.createdBy !== cleanViewerUid) {
      return {
        ok: false,
        error: 'Access Denied: इस टेस्ट की प्राइवेट उत्तर कुंजी आपके खाते से संबंधित नहीं है।'
      };
    }
  }

  // Assemble candidate questions in exact source order
  let rawQuestions: Question[] = [];
  if (Array.isArray(loadedQuestions) && loadedQuestions.length > 0) {
    rawQuestions = loadedQuestions;
  } else if (Array.isArray(loadedChunks) && loadedChunks.length > 0) {
    rawQuestions = assembleQuestionsFromChunks<Question>(sourceTest.questions, loadedChunks);
  } else if (Array.isArray(sourceTest.questions)) {
    rawQuestions = sourceTest.questions;
  }

  if (rawQuestions.length === 0) {
    return {
      ok: false,
      error: isEdit
        ? 'इस ड्राफ्ट के प्रश्न पूरी तरह लोड नहीं हुए हैं, इसलिए सुरक्षित रूप से संपादन नहीं खोला जा सका। (Draft questions could not be loaded completely.)'
        : 'इस टेस्ट के प्रश्न पूरी तरह लोड नहीं हुए हैं, इसलिए सुरक्षित कॉपी नहीं बनाई जा सकी। (Source questions could not be loaded completely.)'
    };
  }

  if (
    sourceTest.questionStorage === 'chunks' &&
    typeof sourceTest.totalQuestions === 'number' &&
    sourceTest.totalQuestions > 0 &&
    rawQuestions.length !== sourceTest.totalQuestions
  ) {
    return {
      ok: false,
      error: `अपूर्ण प्रश्न लोड (${rawQuestions.length}/${sourceTest.totalQuestions})। सभी चंक लोड हुए बिना ${actionHindi} संभव नहीं है।`
    };
  }

  if (rawQuestions.length > MAX_TOTAL_TEST_QUESTIONS) {
    return {
      ok: false,
      error: `एक टेस्ट में अधिकतम ${MAX_TOTAL_TEST_QUESTIONS} प्रश्न ही रखे जा सकते हैं।`
    };
  }

  // Hydrate strictly from private answer key doc when supplied; otherwise require all existing keys to be valid A-D
  let hydratedQuestions: Question[];
  if (answerKeyDoc !== undefined) {
    if (!answerKeyDoc) {
      return {
        ok: false,
        error: isEdit
          ? 'इस ड्राफ्ट की प्राइवेट उत्तर कुंजी (private answer keys) नहीं मिली। अधूरा संपादन रोकने के लिए ड्राफ्ट नहीं खोला गया।'
          : 'इस टेस्ट की प्राइवेट उत्तर कुंजी (private answer keys) नहीं मिली। अधूरी कॉपी रोकने के लिए क्लोन रद्द किया गया।'
      };
    }
    const hydrated = hydrateTestWithPrivateAnswerKeys(
      {
        id: sourceTest.id,
        questions: rawQuestions
      } as Test,
      answerKeyDoc
    );
    if (!hydrated) {
      return {
        ok: false,
        error: isEdit
          ? 'इस ड्राफ्ट की प्राइवेट उत्तर कुंजी अधूरी या अमान्य है। सभी प्रश्नों की मान्य A–D कुंजी के बिना ड्राफ्ट संपादित नहीं किया जा सकता।'
          : 'इस टेस्ट की प्राइवेट उत्तर कुंजी अधूरी या अमान्य है। सभी प्रश्नों की मान्य A–D कुंजी के बिना कॉपी नहीं बनाई जा सकती।'
      };
    }
    hydratedQuestions = hydrated.questions;
  } else {
    const missingKeyIndex = rawQuestions.findIndex(
      q => normalizeOptionKey((q as Partial<Question>)?.correctAnswer) === null
    );
    if (missingKeyIndex >= 0) {
      return {
        ok: false,
        error: `प्रश्न #${missingKeyIndex + 1} की प्राइवेट उत्तर कुंजी लोड नहीं हुई है। सुरक्षित ${actionHindi} के लिए उत्तर कुंजी आवश्यक है।`
      };
    }
    hydratedQuestions = rawQuestions;
  }

  // Validate ownership, uniqueness, and MCQ completeness across every question
  const seenIds = new Set<string>();
  const sanitizedQuestions: Question[] = [];

  for (let idx = 0; idx < hydratedQuestions.length; idx++) {
    const q = hydratedQuestions[idx];
    if (!q || typeof q !== 'object') {
      return {
        ok: false,
        error: `प्रश्न #${idx + 1} अमान्य है। ${cancelVerbHindi}`
      };
    }
    if (q.createdBy && q.createdBy !== cleanViewerUid) {
      return {
        ok: false,
        error: `Access Denied: इस टेस्ट में किसी अन्य शिक्षक के खाते का प्रश्न शामिल है। ${actionHindi} रोका गया।`
      };
    }
    if (!isValidMcqForPersistence(q)) {
      return {
        ok: false,
        error: `प्रश्न #${idx + 1} मान्य MCQ नहीं है (विकल्प A–D, बिना Option E के, और मान्य A–D उत्तर कुंजी आवश्यक है)।`
      };
    }
    const qId = String(q.id || '').trim();
    if (!qId) {
      return {
        ok: false,
        error: `प्रश्न #${idx + 1} में मान्य प्रश्न आईडी उपलब्ध नहीं है। ${cancelVerbHindi}`
      };
    }
    if (seenIds.has(qId)) {
      return {
        ok: false,
        error: `इस टेस्ट में डुप्लिकेट प्रश्न आईडी ("${qId}") मिली। ${cancelVerbHindi}`
      };
    }
    seenIds.add(qId);
    sanitizedQuestions.push(sanitizeClonedQuestion(q, cleanViewerUid, fallbackTeacherName));
  }

  const rawDuration = Number(sourceTest.durationMinutes);
  const durationMinutes = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 15;

  const category: TestCategory = ALLOWED_TEST_CATEGORIES.has(sourceTest.category)
    ? sourceTest.category
    : 'Daily Test';

  return {
    ok: true,
    questions: sanitizedQuestions,
    durationMinutes,
    category
  };
}

/**
 * Validates ownership, private answer key completeness, and builds a sanitized,
 * unpublished `Draft` clone payload with NO source identity, schedule, approval,
 * submission, or attempt metadata. Fails closed if keys/chunks cannot be safely verified.
 */
export function prepareClonedTestDraft(params: {
  sourceTest: Test | null | undefined;
  answerKeyDoc?: TestAnswerKeyDoc | null;
  loadedChunks?: Array<{ chunkIndex?: number; questions?: Question[] }>;
  loadedQuestions?: Question[];
  viewerUid: string | null | undefined;
  fallbackTeacherName?: string;
}): PrepareClonedTestResult {
  const hydrated = hydrateAndValidateOwnedTestQuestions({
    ...params,
    actionLabel: 'copy'
  });
  if (!hydrated.ok) {
    return hydrated;
  }

  const sourceTest = params.sourceTest as Test;

  // A cloned test is a NEW official draft, so apply the fixed +1 / -0.33 / Option E = 0 scheme
  // while leaving the source test completely untouched.
  const fixedScheme = applyOfficialFixedMarkingScheme(hydrated.questions);

  return {
    ok: true,
    draft: {
      title: formatClonedTestTitle(sourceTest.title),
      description: String(sourceTest.description || '').trim(),
      category: hydrated.category,
      subject: String(sourceTest.subject || '').trim() || 'General Studies',
      topic: String(sourceTest.topic || '').trim() || 'General Topic',
      durationMinutes: hydrated.durationMinutes,
      totalQuestions: fixedScheme.totalQuestions,
      maxMarks: fixedScheme.maxMarks,
      marksPerCorrect: fixedScheme.marksPerCorrect,
      negativeMarkingEnabled: fixedScheme.negativeMarkingEnabled,
      negativeMarks: fixedScheme.negativeMarks,
      status: 'Draft',
      questions: fixedScheme.questions
    }
  };
}
