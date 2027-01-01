import React, { useState, useMemo } from 'react';
import {
  BookOpen,
  PlusCircle,
  FileCheck,
  CheckCircle,
  Clock,
  Send,
  Trash2,
  Edit,
  ArrowRight,
  Shield,
  Layers,
  HelpCircle,
  Sparkles,
  Search,
  Filter,
  CheckSquare,
  Square,
  AlertCircle,
  X,
  Eye,
  Check,
  Copy,
  Save,
  Loader2
} from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { Test, Question, TestCategory, QuestionOptionKey, TestAnswerKeyDoc } from '../../types/quiz';
import { AIBulkQuestionManager } from './AIBulkQuestionManager';
import {
  DEFAULT_QUESTION_MARKS,
  formatMarksBadge,
  resolveQuestionMarks,
  summarizeTestMarkingScheme,
  validatePositiveMarks
} from '../../lib/questionMarks';
import { MAX_TOTAL_TEST_QUESTIONS } from '../../lib/testAnswerKeys';
import {
  evaluateEducatorTestHealth,
  summarizeLegacyMigrationWarnings
} from '../../lib/testEligibility';
import { isValidMcqForPersistence } from '../../lib/questionPersistence';
import {
  formatAssessmentCreatedNotice,
  resolveSubmittedAssessmentSummary,
  type SubmittedAssessmentSummary
} from '../../lib/teacherAssessmentNotice';
import {
  fetchTeacherTestAnswerKeyById,
  fetchTestCandidateChunks
} from '../../lib/productionDataService';
import {
  prepareClonedTestDraft,
  testNeedsAnswerKeyFetchForClone,
  testNeedsChunkFetchForClone
} from '../../lib/testClone';

export const TeacherDashboard: React.FC = () => {
  const {
    tests,
    createTest,
    deleteTest,
    questions,
    addQuestion,
    updateQuestion,
    deleteQuestion,
    setActiveSection,
    firebaseUser
  } = useQuiz();
  const [activeTab, setActiveTab] = useState<'tests' | 'create-test' | 'question-bank' | 'ai-bulk-import'>('tests');

  // Test creation form state
  const [testTitle, setTestTitle] = useState('');
  const [testDescription, setTestDescription] = useState('');
  const [testCategory, setTestCategory] = useState<TestCategory>('Daily Test');
  const [testSubject, setTestSubject] = useState('Indian Polity & Governance');
  const [testTopic, setTestTopic] = useState('Constitutional Bodies');
  const [testDuration, setTestDuration] = useState(15);
  const [negativeMarking, setNegativeMarking] = useState(true);
  const [testNegativeMarks, setTestNegativeMarks] = useState(0.5);
  const [testCreatedNotice, setTestCreatedNotice] = useState<SubmittedAssessmentSummary | null>(null);
  const [draftSavedNotice, setDraftSavedNotice] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSavingTest, setIsSavingTest] = useState(false);

  // Copy Test / Clone Draft state (no Firestore writes occur until explicit Save Draft)
  const [copyingTestId, setCopyingTestId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [isCloneDraft, setIsCloneDraft] = useState(false);
  const [cloneSourceTitle, setCloneSourceTitle] = useState<string | null>(null);
  const [clonedQuestionMap, setClonedQuestionMap] = useState<Map<string, Question>>(() => new Map());

  // Question Selection State for Create Assessment Form
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [questionSearchQuery, setQuestionSearchQuery] = useState('');
  const [questionSubjectFilter, setQuestionSubjectFilter] = useState('All');
  const [questionDifficultyFilter, setQuestionDifficultyFilter] = useState('All');
  const [expandedPreviewQId, setExpandedPreviewQId] = useState<string | null>(null);

  // Question builder state
  const [qStatement, setQStatement] = useState('');
  const [optA, setOptA] = useState('');
  const [optB, setOptB] = useState('');
  const [optC, setOptC] = useState('');
  const [optD, setOptD] = useState('');
  const [correctKey, setCorrectKey] = useState<QuestionOptionKey>('A');
  const [qExplanation, setQExplanation] = useState('');
  const [qSubject, setQSubject] = useState('Indian Polity & Governance');
  const [qDifficulty, setQDifficulty] = useState<'Easy' | 'Medium' | 'Hard'>('Medium');
  const [qMarks, setQMarks] = useState('1');
  const [qSavedNotice, setQSavedNotice] = useState(false);
  const [qBuilderError, setQBuilderError] = useState<string | null>(null);

  // Question Bank management & deletion confirmation modals
  const [bankSearch, setBankSearch] = useState('');
  const [editingBankQuestion, setEditingBankQuestion] = useState<Question | null>(null);
  const [editMarksInput, setEditMarksInput] = useState('1');
  const [editQuestionError, setEditQuestionError] = useState<string | null>(null);
  const [isSavingEditQuestion, setIsSavingEditQuestion] = useState(false);
  const [deleteTestTarget, setDeleteTestTarget] = useState<Test | null>(null);
  const [isDeletingTest, setIsDeletingTest] = useState(false);
  const [deleteTestError, setDeleteTestError] = useState<string | null>(null);
  const [deleteQuestionTarget, setDeleteQuestionTarget] = useState<Question | null>(null);

  // STRICT TEACHER ISOLATION:
  // 1. My Tests: only tests where createdBy === current authenticated teacher's UID
  const currentTeacherUid = firebaseUser?.uid;
  const myTests = useMemo(() => {
    if (!currentTeacherUid) return [];
    return tests.filter(t => t.createdBy === currentTeacherUid);
  }, [tests, currentTeacherUid]);

  const legacyMigrationSummary = useMemo(
    () => summarizeLegacyMigrationWarnings(myTests),
    [myTests]
  );

  // 2. My Questions Bank: only questions created by the currently authenticated teacher
  // Questions with no verified owner or created by another teacher are strictly excluded!
  const myQuestions = useMemo(() => {
    if (!currentTeacherUid) return [];
    return questions.filter(q => q.createdBy === currentTeacherUid);
  }, [questions, currentTeacherUid]);

  // Distinct subjects available in the teacher's own question bank
  const mySubjects = useMemo(() => {
    const set = new Set<string>();
    myQuestions.forEach(q => {
      if (q.subject) set.add(q.subject);
    });
    return Array.from(set);
  }, [myQuestions]);

  // Filtered Questions for Selection
  const filteredMyQuestions = useMemo(() => {
    return myQuestions.filter(q => {
      const matchSearch = questionSearchQuery.trim() === '' ||
        q.statement.toLowerCase().includes(questionSearchQuery.toLowerCase()) ||
        q.topic?.toLowerCase().includes(questionSearchQuery.toLowerCase());
      const matchSubject = questionSubjectFilter === 'All' || q.subject === questionSubjectFilter;
      const matchDiff = questionDifficultyFilter === 'All' || q.difficulty === questionDifficultyFilter;
      return matchSearch && matchSubject && matchDiff;
    });
  }, [myQuestions, questionSearchQuery, questionSubjectFilter, questionDifficultyFilter]);

  // Selected Question Objects (preserve cloned snapshots & exact order even if absent/edited in bank)
  const selectedQuestionObjects = useMemo(() => {
    const bankMap = new Map<string, Question>();
    myQuestions.forEach(q => bankMap.set(q.id, q));
    return selectedQuestionIds
      .map(id => clonedQuestionMap.get(id) || bankMap.get(id))
      .filter((q): q is Question => Boolean(q));
  }, [myQuestions, clonedQuestionMap, selectedQuestionIds]);

  // Automatic calculations using teacher-controlled per-question marks
  const calculatedTotalQuestions = selectedQuestionObjects.length;
  const markingSummary = summarizeTestMarkingScheme(selectedQuestionObjects, DEFAULT_QUESTION_MARKS);
  const marksPerCorrect = markingSummary.minMark;
  const calculatedMaxMarks = markingSummary.totalMarks;
  const parsedNegMarks = Number(testNegativeMarks);
  const calculatedNegativeMarks =
    negativeMarking && Number.isFinite(parsedNegMarks) && parsedNegMarks >= 0
      ? parsedNegMarks
      : 0;

  // Toggle selection for an individual question
  const toggleSelectQuestion = (qId: string) => {
    setValidationError(null);
    setSelectedQuestionIds(prev =>
      prev.includes(qId) ? prev.filter(id => id !== qId) : [...prev, qId]
    );
  };

  // Select all visible / Deselect all
  const handleSelectAllVisible = () => {
    setValidationError(null);
    const visibleIds = filteredMyQuestions.map(q => q.id);
    setSelectedQuestionIds(prev => {
      const combined = new Set([...prev, ...visibleIds]);
      return Array.from(combined);
    });
  };

  const handleDeselectAll = () => {
    setValidationError(null);
    setSelectedQuestionIds([]);
  };

  const handleRemoveSelectedQuestion = (qId: string) => {
    setSelectedQuestionIds(prev => prev.filter(id => id !== qId));
  };

  const resetTestForm = () => {
    setTestTitle('');
    setTestDescription('');
    setTestCategory('Daily Test');
    setTestSubject('Indian Polity & Governance');
    setTestTopic('Constitutional Bodies');
    setTestDuration(15);
    setNegativeMarking(true);
    setTestNegativeMarks(0.5);
    setSelectedQuestionIds([]);
    setIsCloneDraft(false);
    setCloneSourceTitle(null);
    setClonedQuestionMap(new Map());
    setValidationError(null);
  };

  const handleCancelCloneDraft = () => {
    resetTestForm();
    setDraftSavedNotice(null);
    setTestCreatedNotice(null);
    setActiveTab('tests');
  };

  const handleCopyTest = async (sourceTest: Test) => {
    setCopyError(null);
    setValidationError(null);
    setDraftSavedNotice(null);
    setTestCreatedNotice(null);

    if (!currentTeacherUid) {
      setCopyError('Authentication required: कृपया टेस्ट की कॉपी बनाने के लिए साइन इन करें।');
      return;
    }

    if (sourceTest.createdBy !== currentTeacherUid) {
      setCopyError('Access Denied: आप केवल अपने स्वयं के बनाए हुए टेस्ट की ही कॉपी बना सकते हैं।');
      return;
    }

    setCopyingTestId(sourceTest.id);
    try {
      const needsChunks = testNeedsChunkFetchForClone(sourceTest);
      let loadedQuestions: Question[] | undefined;
      if (needsChunks) {
        loadedQuestions = await fetchTestCandidateChunks(sourceTest.id, { allowCacheFallback: false });
      }

      const effectiveForKeyCheck: Pick<Test, 'questions'> = loadedQuestions
        ? { questions: loadedQuestions }
        : sourceTest;
      const needsKeyFetch = needsChunks || testNeedsAnswerKeyFetchForClone(effectiveForKeyCheck);
      let answerKeyDoc: TestAnswerKeyDoc | null | undefined = undefined;
      if (needsKeyFetch) {
        answerKeyDoc = await fetchTeacherTestAnswerKeyById(sourceTest.id);
      }

      const prepared = prepareClonedTestDraft({
        sourceTest,
        answerKeyDoc,
        loadedQuestions,
        viewerUid: currentTeacherUid,
        fallbackTeacherName: firebaseUser?.displayName || 'Faculty Educator'
      });

      if (!prepared.ok) {
        setCopyError(prepared.error);
        return;
      }

      const draft = prepared.draft;
      const snapshotMap = new Map<string, Question>();
      draft.questions.forEach(q => snapshotMap.set(q.id, q));

      // Preload editable draft strictly in local UI state — NO Firestore writes until Save Draft
      setTestTitle(draft.title);
      setTestDescription(draft.description);
      setTestCategory(draft.category);
      setTestSubject(draft.subject);
      setTestTopic(draft.topic);
      setTestDuration(draft.durationMinutes);
      setNegativeMarking(draft.negativeMarkingEnabled);
      setTestNegativeMarks(draft.negativeMarkingEnabled ? draft.negativeMarks : 0.5);
      setClonedQuestionMap(snapshotMap);
      setSelectedQuestionIds(draft.questions.map(q => q.id));
      setIsCloneDraft(true);
      setCloneSourceTitle(sourceTest.title);
      setQuestionSearchQuery('');
      setQuestionSubjectFilter('All');
      setQuestionDifficultyFilter('All');
      setExpandedPreviewQId(null);
      setActiveTab('create-test');
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unable to load source test answer keys.';
      setCopyError(`टेस्ट की कॉपी तैयार नहीं हो सकी (Copy failed safely): ${detail}`);
    } finally {
      setCopyingTestId(null);
    }
  };

  const saveTestWithStatus = async (targetStatus: 'Draft' | 'Pending Approval') => {
    setValidationError(null);
    setDraftSavedNotice(null);
    setTestCreatedNotice(null);

    if (!currentTeacherUid) {
      setValidationError('Authentication required: You must be logged in as a teacher.');
      return;
    }

    if (!testTitle.trim()) {
      setValidationError('Test Title is required.');
      return;
    }

    if (!Number.isFinite(Number(testDuration)) || Number(testDuration) <= 0) {
      setValidationError('कृपया टेस्ट की समय-सीमा 0 मिनट से अधिक दर्ज करें। (Duration must be greater than 0 minutes.)');
      return;
    }

    if (negativeMarking && (!Number.isFinite(Number(testNegativeMarks)) || Number(testNegativeMarks) < 0)) {
      setValidationError('कृपया नेगेटिव मार्किंग के लिए 0 या उससे अधिक मान्य संख्या दर्ज करें। (Negative marks must be 0 or positive.)');
      return;
    }

    if (selectedQuestionObjects.length === 0) {
      setValidationError('Question Bank Selection Required: You must select at least 1 question from your Question Bank to create a test.');
      return;
    }

    if (selectedQuestionObjects.length > MAX_TOTAL_TEST_QUESTIONS) {
      setValidationError(`एक टेस्ट में अधिकतम ${MAX_TOTAL_TEST_QUESTIONS} प्रश्न ही शामिल किए जा सकते हैं। (Maximum ${MAX_TOTAL_TEST_QUESTIONS} questions allowed per test.)`);
      return;
    }

    const invalidQuestion = selectedQuestionObjects.find(q => !isValidMcqForPersistence(q));
    if (invalidQuestion) {
      setValidationError(
        `Invalid MCQ detected ("${invalidQuestion.statement.slice(0, 40)}..."): all options A–D must be non-empty without Option E labels and have a valid A–D key.`
      );
      return;
    }

    // Verify all selected questions strictly belong to the current teacher
    const unauthorizedQ = selectedQuestionObjects.find(q => q.createdBy !== currentTeacherUid);
    if (unauthorizedQ) {
      setValidationError('Security Violation: One or more selected questions do not belong to your account.');
      return;
    }

    // Check for duplicate questions
    const qIdsSet = new Set<string>();
    for (const q of selectedQuestionObjects) {
      if (qIdsSet.has(q.id)) {
        setValidationError(`Duplicate question detected: "${q.statement.slice(0, 40)}..."`);
        return;
      }
      qIdsSet.add(q.id);
    }

    const submittedFallback: SubmittedAssessmentSummary = {
      totalQuestions: calculatedTotalQuestions,
      maxMarks: calculatedMaxMarks
    };

    setIsSavingTest(true);
    try {
      const savedTest = await createTest({
        title: testTitle.trim(),
        description: testDescription.trim(),
        category: testCategory,
        subject: testSubject.trim(),
        topic: testTopic.trim(),
        durationMinutes: Number(testDuration),
        totalQuestions: calculatedTotalQuestions,
        maxMarks: calculatedMaxMarks,
        marksPerCorrect: marksPerCorrect,
        negativeMarkingEnabled: negativeMarking,
        negativeMarks: calculatedNegativeMarks,
        createdBy: currentTeacherUid,
        teacherName: firebaseUser?.displayName || 'Faculty Educator',
        questions: selectedQuestionObjects,
        status: targetStatus
      });

      if (targetStatus === 'Draft') {
        const summary = resolveSubmittedAssessmentSummary(savedTest, submittedFallback);
        setDraftSavedNotice(
          `ड्राफ्ट सुरक्षित रूप से सहेजा गया (${summary.totalQuestions} Qs, ${summary.maxMarks} M)। यह अभी विद्यार्थियों के लिए प्रकाशित नहीं है। (Saved as unpublished Draft.)`
        );
      } else {
        setTestCreatedNotice(resolveSubmittedAssessmentSummary(savedTest, submittedFallback));
      }

      // Reset selection and clone state only after confirmed save
      resetTestForm();
      setTimeout(() => {
        setTestCreatedNotice(null);
        setDraftSavedNotice(null);
        setActiveTab('tests');
      }, 2200);
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : 'टेस्ट सहेजने में त्रुटि हुई। कृपया पुनः प्रयास करें।'
      );
    } finally {
      setIsSavingTest(false);
    }
  };

  const handleCreateTestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveTestWithStatus(isCloneDraft ? 'Draft' : 'Pending Approval');
  };

  const handleAddQuestionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setQBuilderError(null);
    if (!currentTeacherUid) {
      setQBuilderError('Authentication required: You must be signed in as an educator.');
      return;
    }

    const marksCheck = validatePositiveMarks(qMarks);
    if (!marksCheck.valid || marksCheck.value === undefined) {
      setQBuilderError(
        marksCheck.error || 'कृपया प्रश्न के लिए 0 से बड़ा मान्य अंक (positive number) दर्ज करें।'
      );
      return;
    }

    const candidateQ = {
      statement: qStatement.trim(),
      options: { A: optA.trim(), B: optB.trim(), C: optC.trim(), D: optD.trim() },
      correctAnswer: correctKey,
      explanation: qExplanation.trim(),
      subject: qSubject.trim(),
      topic: 'General Topic',
      difficulty: qDifficulty,
      marks: marksCheck.value
    };
    if (!isValidMcqForPersistence(candidateQ)) {
      setQBuilderError('कृपया प्रश्न, 4 वैध विकल्प (A–D, बिना Option E के) और उत्तर कुंजी दर्ज करें।');
      return;
    }

    try {
      await addQuestion({
        ...candidateQ,
        createdBy: currentTeacherUid,
        createdByName: firebaseUser?.displayName || 'Faculty Educator'
      });
      setQSavedNotice(true);
      setQStatement('');
      setOptA('');
      setOptB('');
      setOptC('');
      setOptD('');
      setQExplanation('');
      setQMarks('1');
      setTimeout(() => setQSavedNotice(false), 2500);
    } catch (err) {
      setQBuilderError(
        err instanceof Error ? err.message : 'प्रश्न सहेजने में त्रुटि हुई। कृपया पुनः प्रयास करें।'
      );
    }
  };

  return (
    <div className="w-full max-w-6xl mx-auto py-6 sm:py-8 px-3 sm:px-6 space-y-6 sm:space-y-8 overflow-x-hidden">
      {/* Teacher Profile Header */}
      <div className="glass-panel p-5 sm:p-8 rounded-2xl sm:rounded-3xl border border-white/10 flex flex-col md:flex-row items-start md:items-center justify-between gap-5 w-full">
        <div className="flex items-center gap-3.5 sm:gap-4 min-w-0 w-full md:w-auto">
          <div className="w-13 h-13 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-tr from-[#EA580C] to-[#FF8C32] p-0.5 shadow-lg shrink-0">
            <div className="w-full h-full bg-slate-900 rounded-[14px] flex items-center justify-center text-xl sm:text-2xl font-bold text-[#FF8C32]">
              {(firebaseUser?.displayName ? firebaseUser.displayName.charAt(0).toUpperCase() : '忍')}
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] sm:text-xs uppercase font-bold text-[#FF8C32] bg-[#FF8C32]/10 px-2 py-0.5 rounded">
                Verified Educator
              </span>
              <span className="text-[10px] sm:text-xs text-slate-400 font-mono">Academic Faculty</span>
            </div>
            <h2 className="font-heading text-lg sm:text-2xl lg:text-3xl font-extrabold text-white mt-1 truncate">
              {firebaseUser?.displayName || 'Faculty Educator'}
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-400 truncate">
              {firebaseUser?.email || 'Department of Competitive Examination & Shastra Pedagogy'}
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full md:w-auto">
          {/* Part 4: Teacher Can Use Student Panel */}
          <button
            onClick={() => setActiveSection('student-dashboard')}
            className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-white font-bold text-xs shadow transition flex items-center justify-center gap-1.5 cursor-pointer min-h-[40px]"
            title="Practice MCQs, attempt exams, track rank using your faculty account"
          >
            <BookOpen className="w-4 h-4 text-[#FF8C32] shrink-0" />
            <span>Open Student Panel</span>
          </button>
          <button
            onClick={() => setActiveTab('ai-bulk-import')}
            className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-[#FF8C32] hover:opacity-95 text-white font-bold text-xs shadow transition flex items-center justify-center gap-1.5 cursor-pointer min-h-[40px]"
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            <span>AI Question Generator</span>
          </button>
          <button
            onClick={() => setActiveTab('create-test')}
            className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow transition flex items-center justify-center gap-1.5 cursor-pointer min-h-[40px]"
          >
            <PlusCircle className="w-4 h-4 shrink-0" />
            <span>Create New Test</span>
          </button>
        </div>
      </div>

      {/* 4 Stat Cards - Filtered Strictly to Current Teacher */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 w-full">
        <div className="glass-card p-4 sm:p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold">My Authored Tests</span>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-white">{myTests.length}</div>
          <span className="text-[10px] text-slate-400">Created by you</span>
        </div>

        <div className="glass-card p-4 sm:p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold">Published</span>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-emerald-400">
            {myTests.filter(t => t.status === 'Published').length}
          </div>
          <span className="text-[10px] text-emerald-400 font-medium">Live for students</span>
        </div>

        <div className="glass-card p-4 sm:p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold">Pending Approval</span>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-amber-400">
            {myTests.filter(t => t.status === 'Pending Approval').length}
          </div>
          <span className="text-[10px] text-amber-300">Under Admin review</span>
        </div>

        <div className="glass-card p-4 sm:p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold">My Question Bank</span>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-[#FF8C32]">{myQuestions.length}</div>
          <span className="text-[10px] text-slate-400">Your private MCQs</span>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="w-full max-w-full overflow-x-auto pb-1 scrollbar-none flex border-b border-white/10 gap-2 text-xs font-semibold">
        <button
          onClick={() => setActiveTab('tests')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition cursor-pointer ${
            activeTab === 'tests' ? 'border-[#FF8C32] text-[#FF8C32]' : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          My Tests Catalog ({myTests.length})
        </button>
        <button
          onClick={() => setActiveTab('create-test')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 ${
            activeTab === 'create-test' ? 'border-[#FF8C32] text-[#FF8C32]' : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <PlusCircle className="w-3.5 h-3.5 text-[#FF8C32]" />
          <span>Create Assessment Form</span>
        </button>
        <button
          onClick={() => setActiveTab('ai-bulk-import')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'ai-bulk-import' ? 'border-[#FF8C32] text-[#FF8C32]' : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 text-[#FF8C32]" />
          <span>AI Question Generator & Bulk Import</span>
        </button>
        <button
          onClick={() => setActiveTab('question-bank')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition cursor-pointer ${
            activeTab === 'question-bank' ? 'border-[#FF8C32] text-[#FF8C32]' : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          MCQ Builder (Manual)
        </button>
      </div>

      {/* Tab 1: My Tests Catalog (Strictly Isolated to Current Teacher) */}
      {activeTab === 'tests' && (
        <div className="space-y-4">
          {legacyMigrationSummary.totalUnmigratedCount > 0 && (
            <div className="p-4 rounded-2xl border border-amber-500/40 bg-amber-500/10 text-amber-100 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <div className="font-bold text-white">
                  Legacy Answer-Key Migration Warning ({legacyMigrationSummary.totalUnmigratedCount} Test{legacyMigrationSummary.totalUnmigratedCount > 1 ? 's' : ''})
                </div>
                <p className="text-amber-100/90 leading-relaxed">
                  {legacyMigrationSummary.publishedHiddenCount > 0
                    ? `${legacyMigrationSummary.publishedHiddenCount} legacy assessment(s) lack private server answer keys (hasPrivateAnswerKeys) and remain hidden from students until an Administrator approves/migrates keys.`
                    : `${legacyMigrationSummary.totalUnmigratedCount} assessment(s) require private answer-key migration before candidates can start them.`}
                </p>
              </div>
            </div>
          )}

          {copyError && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-bold flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words">{copyError}</span>
              </div>
              <button
                type="button"
                onClick={() => setCopyError(null)}
                className="p-1 rounded text-rose-200/80 hover:text-white hover:bg-white/10 shrink-0 cursor-pointer"
                aria-label="Dismiss copy error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="glass-panel rounded-2xl border border-white/10 overflow-hidden">
            <div className="overflow-x-auto scrollbar-thin scrollbar-thumb-white/10">
              <table className="w-full text-left text-xs sm:text-sm border-collapse min-w-[760px]">
                <thead className="bg-slate-900/90 text-slate-400 text-xs uppercase tracking-wider border-b border-white/10">
                  <tr>
                    <th className="px-5 py-3.5 min-w-[220px]">Test Title</th>
                    <th className="px-5 py-3.5 min-w-[120px]">Category</th>
                    <th className="px-5 py-3.5 min-w-[140px]">Subject</th>
                    <th className="px-5 py-3.5 min-w-[110px] text-center">Questions</th>
                    <th className="px-5 py-3.5 min-w-[140px] text-center">Status</th>
                    <th className="px-5 py-3.5 min-w-[200px] text-left">Approval Workflow</th>
                    <th className="px-5 py-3.5 min-w-[140px] text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 font-medium">
                  {myTests.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-12 text-center text-slate-400">
                        <BookOpen className="w-10 h-10 text-slate-600 mx-auto mb-3" />
                        <p className="text-sm font-semibold text-slate-300">You haven't created any tests yet.</p>
                        <p className="text-xs text-slate-500 mt-1">
                          Use the <strong>Create Assessment Form</strong> to select questions from your private Question Bank and submit your first test for institutional review.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    myTests.map((t) => {
                      const canDelete = t.status !== 'Published';
                      const isPending = t.status === 'Pending Approval';
                      const isPublished = t.status === 'Published';
                      const isRejected = t.status === 'Rejected';
                      const hasAdminApproval = Boolean(t.approvedBy || t.approvalStatus === 'Approved');
                      const health = evaluateEducatorTestHealth(t);
                      const questionCountDisplay = t.questions.length || Number(t.totalQuestions) || 0;

                      return (
                        <tr key={t.id} className="hover:bg-white/5 transition">
                          <td className="px-5 py-3.5 font-bold text-white max-w-[260px] break-words">
                            <div>{t.title}</div>
                            <span className="text-[10px] text-slate-400 font-normal">
                              Author: {t.teacherName || firebaseUser?.displayName || 'Educator'}
                              {(t.startDate || t.endDate) && ` • Window: ${t.startDate || 'Now'} → ${t.endDate || 'Open'}`}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-[#FF8C32] whitespace-nowrap">
                            {t.category}
                          </td>
                          <td className="px-5 py-3.5 text-slate-300">
                            {t.subject}
                          </td>
                          <td className="px-5 py-3.5 text-center font-mono whitespace-nowrap">
                            {questionCountDisplay} Qs <span className="text-slate-400 text-[11px]">({t.maxMarks} M)</span>
                          </td>
                          <td className="px-5 py-3.5 text-center whitespace-nowrap">
                            <div className="flex flex-col items-center gap-1">
                              <span className={`inline-block px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                                isPublished
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : isPending
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                  : isRejected
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                                  : 'bg-slate-800 text-slate-300 border border-white/10'
                              }`}>
                                {t.status}
                              </span>
                              <span
                                title={health.actionableHint}
                                className={`inline-block px-2 py-0.5 rounded text-[9px] font-bold border ${
                                  health.severity === 'success'
                                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                                    : health.severity === 'warning'
                                    ? 'bg-amber-500/10 text-amber-300 border-amber-500/25'
                                    : health.severity === 'error'
                                    ? 'bg-rose-500/10 text-rose-300 border-rose-500/25'
                                    : 'bg-white/5 text-slate-400 border-white/10'
                                }`}
                              >
                                {health.label}
                              </span>
                            </div>
                          </td>
                          <td className="px-5 py-3.5 text-left">
                            {isPending && (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/10 text-amber-300 text-[11px] font-semibold border border-amber-500/20 whitespace-nowrap">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Awaiting Admin Review</span>
                              </span>
                            )}
                            {isPublished && hasAdminApproval && (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-300 text-[11px] font-semibold border border-emerald-500/20 whitespace-nowrap">
                                <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>Approved by Admin</span>
                              </span>
                            )}
                            {isPublished && !hasAdminApproval && (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-300 text-[11px] font-semibold border border-emerald-500/20 whitespace-nowrap">
                                <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>Published (Institutional)</span>
                              </span>
                            )}
                            {isRejected && (
                              <div className="space-y-0.5">
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/10 text-rose-300 text-[11px] font-semibold border border-rose-500/20 whitespace-nowrap">
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                  <span>Rejected by Admin</span>
                                </span>
                                {t.rejectionReason && (
                                  <p className="text-[10px] text-rose-300/80 max-w-[200px] truncate" title={t.rejectionReason}>
                                    Note: {t.rejectionReason}
                                  </p>
                                )}
                              </div>
                            )}
                            {t.status === 'Draft' && (
                              <span className="text-[11px] text-slate-400">
                                Unsubmitted Draft
                              </span>
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleCopyTest(t)}
                                disabled={copyingTestId !== null}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FF8C32]/15 hover:bg-[#FF8C32]/25 border border-[#FF8C32]/30 text-[#FF8C32] text-[11px] font-bold transition disabled:opacity-50 cursor-pointer"
                                title="Copy Test / टेस्ट की कॉपी बनाएं"
                                aria-label={`Copy Test / टेस्ट की कॉपी बनाएं: ${t.title}`}
                              >
                                {copyingTestId === t.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>Copy</span>
                              </button>
                              {canDelete ? (
                                <button
                                  type="button"
                                  onClick={() => setDeleteTestTarget(t)}
                                  className="p-1.5 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition cursor-pointer"
                                  title="Delete Test"
                                  aria-label={`Delete Test: ${t.title}`}
                                >
                                  <Trash2 className="w-4 h-4 inline" />
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-500 italic pl-1">Locked</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Structured Test Creation Form with Integrated Question Bank Selector */}
      {activeTab === 'create-test' && (
        <form onSubmit={handleCreateTestSubmit} className="space-y-6">
          {/* Card 1: Test Metadata & Configuration */}
          <div className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-6">
            <div className="border-b border-white/5 pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-heading font-bold text-lg text-white">
                  {isCloneDraft ? 'Edit Copied Assessment Draft / कॉपी ड्राफ्ट संपादित करें' : 'Create New Assessment Configuration'}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {isCloneDraft
                    ? 'Review and edit the cloned draft below. Nothing is saved to Firestore until you explicitly click Save Draft.'
                    : 'Configure test information, syllabus parameters, and select questions from your verified Question Bank.'}
                </p>
              </div>
              {isCloneDraft && (
                <button
                  type="button"
                  onClick={handleCancelCloneDraft}
                  className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300 transition shrink-0 cursor-pointer"
                >
                  Cancel Copy / रद्द करें
                </button>
              )}
            </div>

            {isCloneDraft && cloneSourceTitle && (
              <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 text-xs flex items-start gap-2.5">
                <Copy className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                <div className="space-y-0.5 min-w-0">
                  <p className="font-bold">
                    Unsaved Draft Copy of “{cloneSourceTitle}” — टेस्ट की कॉपी ड्राफ्ट (अभी सहेजी नहीं गई है)
                  </p>
                  <p className="text-[11px] text-amber-100/80">
                    The original test, its schedule, approval status, and student records are untouched. Click <strong>Save Draft</strong> below to store a brand-new unpublished Draft copy.
                  </p>
                </div>
              </div>
            )}

            {draftSavedNotice && (
              <div className="p-4 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-xs font-bold flex items-center gap-2">
                <CheckCircle className="w-5 h-5 shrink-0" />
                <span>{draftSavedNotice}</span>
              </div>
            )}

            {testCreatedNotice && (
              <div className="p-4 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-xs font-bold flex items-center gap-2">
                <CheckCircle className="w-5 h-5 shrink-0" />
                <span>{formatAssessmentCreatedNotice(testCreatedNotice)}</span>
              </div>
            )}

            {validationError && (
              <div className="p-4 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-bold flex items-center gap-2">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{validationError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Test Title *
                </label>
                <input
                  type="text"
                  required
                  value={testTitle}
                  onChange={(e) => {
                    setTestTitle(e.target.value);
                    setValidationError(null);
                  }}
                  placeholder="e.g. Daily Speed Drill — Parliament & Union Executive"
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Description & Target Audience *
                </label>
                <textarea
                  rows={2}
                  required
                  value={testDescription}
                  onChange={(e) => setTestDescription(e.target.value)}
                  placeholder="Brief guidelines regarding syllabus coverage, exam pattern and time limits..."
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Test Category *
                </label>
                <select
                  value={testCategory}
                  onChange={(e) => setTestCategory(e.target.value as TestCategory)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                >
                  <option value="Daily Test">Daily Test (प्रतिदिन अभ्यास)</option>
                  <option value="Weekly Test">Weekly Test (साप्ताहिक परीक्षा)</option>
                  <option value="Mock Test">Mock Test (सम्पूर्ण मॉक)</option>
                  <option value="PYQ Test">PYQ Test (विगत वर्ष प्रश्न)</option>
                  <option value="Chapter Test">Chapter Test (अध्याय-वार)</option>
                  <option value="Subject-wise Test">Subject-wise Test (विषय-वार)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Subject Domain *
                </label>
                <input
                  type="text"
                  required
                  value={testSubject}
                  onChange={(e) => setTestSubject(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Topic / Syllabus Scope *
                </label>
                <input
                  type="text"
                  required
                  value={testTopic}
                  onChange={(e) => setTestTopic(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Duration (Minutes) *
                </label>
                <input
                  type="number"
                  min={5}
                  max={180}
                  required
                  value={testDuration}
                  onChange={(e) => setTestDuration(Number(e.target.value))}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div className="sm:col-span-2 flex flex-col sm:flex-row sm:items-center gap-3 pt-2">
                <div className="flex items-center gap-3 flex-1">
                  <input
                    type="checkbox"
                    id="negMark"
                    checked={negativeMarking}
                    onChange={(e) => setNegativeMarking(e.target.checked)}
                    className="rounded accent-[#FF8C32] w-4 h-4 cursor-pointer"
                  />
                  <label htmlFor="negMark" className="text-xs text-slate-200 cursor-pointer">
                    Enable Negative Marking ({negativeMarking ? `-${calculatedNegativeMarks}` : '0'} per wrong answer; Option E has 0 penalty as per Ninja Rule)
                  </label>
                </div>
                {negativeMarking && (
                  <div className="flex items-center gap-2 shrink-0">
                    <label htmlFor="negMarkVal" className="text-[11px] font-semibold text-slate-400">
                      Penalty: −
                    </label>
                    <input
                      id="negMarkVal"
                      type="number"
                      step="0.01"
                      min={0}
                      max={10}
                      value={testNegativeMarks}
                      onChange={(e) => setTestNegativeMarks(Number(e.target.value))}
                      className="w-24 px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs font-mono focus:border-[#FF8C32] outline-none"
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Card 2: Select Questions from My Question Bank (Strictly Teacher Isolated) */}
          <div className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/5 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <Layers className="w-5 h-5 text-[#FF8C32]" />
                  <h3 className="font-heading font-bold text-lg text-white">
                    Select Questions from My Question Bank
                  </h3>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Showing only questions created by your account ({firebaseUser?.email || 'Authenticated Faculty'}). Strict teacher isolation is active.
                </p>
              </div>

              {/* Counts Badge */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono font-bold px-3 py-1.5 rounded-xl bg-[#FF8C32]/20 text-[#FF8C32] border border-[#FF8C32]/30">
                  {selectedQuestionIds.length} Selected
                </span>
                <span className="text-xs font-mono text-slate-400 bg-white/5 px-3 py-1.5 rounded-xl border border-white/10">
                  {myQuestions.length} Available in Bank
                </span>
              </div>
            </div>

            {/* Search, Filter & Bulk Select Controls */}
            <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-3 text-xs">
              {/* Search input */}
              <div className="flex-1 relative min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={questionSearchQuery}
                  onChange={(e) => setQuestionSearchQuery(e.target.value)}
                  placeholder="Search question statement or topic..."
                  className="w-full pl-9 pr-3 py-2.5 bg-slate-900 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-[#FF8C32]"
                />
              </div>

              {/* Subject filter */}
              <div className="w-full lg:w-48">
                <select
                  value={questionSubjectFilter}
                  onChange={(e) => setQuestionSubjectFilter(e.target.value)}
                  className="w-full px-3 py-2.5 bg-slate-900 border border-white/10 rounded-xl text-white focus:outline-none focus:border-[#FF8C32]"
                >
                  <option value="All">All Subjects ({mySubjects.length})</option>
                  {mySubjects.map(sub => (
                    <option key={sub} value={sub}>{sub}</option>
                  ))}
                </select>
              </div>

              {/* Difficulty filter */}
              <div className="w-full lg:w-36">
                <select
                  value={questionDifficultyFilter}
                  onChange={(e) => setQuestionDifficultyFilter(e.target.value)}
                  className="w-full px-3 py-2.5 bg-slate-900 border border-white/10 rounded-xl text-white focus:outline-none focus:border-[#FF8C32]"
                >
                  <option value="All">All Difficulties</option>
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>

              {/* Select All / Deselect Controls */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleSelectAllVisible}
                  disabled={filteredMyQuestions.length === 0}
                  className="flex-1 sm:flex-initial px-3 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-30 text-white font-semibold text-xs transition cursor-pointer flex items-center justify-center gap-1.5"
                  title="Select all currently filtered questions"
                >
                  <CheckSquare className="w-3.5 h-3.5 text-[#FF8C32]" />
                  <span>Select All</span>
                </button>
                <button
                  type="button"
                  onClick={handleDeselectAll}
                  disabled={selectedQuestionIds.length === 0}
                  className="flex-1 sm:flex-initial px-3 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-30 text-slate-300 font-semibold text-xs transition cursor-pointer flex items-center justify-center gap-1.5"
                  title="Deselect all"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Clear</span>
                </button>
              </div>
            </div>

            {/* Questions List from Teacher's Bank */}
            {myQuestions.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-white/[0.02] border border-white/5 space-y-3">
                <HelpCircle className="w-10 h-10 text-slate-500 mx-auto" />
                <h4 className="font-heading font-bold text-sm text-white">Your Question Bank is Empty</h4>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  You haven't authored any questions yet. Use the <strong>MCQ Builder (Manual)</strong> tab or the <strong>AI Question Generator</strong> to create and save questions to your private bank first.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('question-bank')}
                  className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow transition cursor-pointer"
                >
                  Open MCQ Builder (Manual)
                </button>
              </div>
            ) : filteredMyQuestions.length === 0 ? (
              <div className="p-6 text-center text-slate-400 text-xs">
                No questions match your current search and filter criteria.
              </div>
            ) : (
              <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1 custom-scrollbar">
                {filteredMyQuestions.map((q, idx) => {
                  const isSelected = selectedQuestionIds.includes(q.id);
                  const isExpanded = expandedPreviewQId === q.id;

                  return (
                    <div
                      key={q.id}
                      className={`p-4 rounded-2xl border transition ${
                        isSelected
                          ? 'bg-[#FF8C32]/10 border-[#FF8C32]/50 shadow-md shadow-orange-500/5'
                          : 'bg-white/[0.02] border-white/5 hover:border-white/15'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        {/* Checkbox */}
                        <button
                          type="button"
                          onClick={() => toggleSelectQuestion(q.id)}
                          className="mt-0.5 shrink-0 text-[#FF8C32] cursor-pointer"
                          aria-label={isSelected ? 'Deselect question' : 'Select question'}
                        >
                          {isSelected ? (
                            <CheckSquare className="w-5 h-5 text-[#FF8C32] fill-[#FF8C32]/20" />
                          ) : (
                            <Square className="w-5 h-5 text-slate-500 hover:text-slate-300" />
                          )}
                        </button>

                        {/* Question Content */}
                        <div className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-[10px]">
                            <span className="font-mono text-slate-400 font-bold">#{idx + 1}</span>
                            <span className="px-2 py-0.5 rounded bg-white/5 text-slate-300 font-semibold">{q.subject}</span>
                            <span className="text-slate-500">•</span>
                            <span className="text-slate-400">{q.topic}</span>
                            <span className="text-slate-500">•</span>
                            <span className={`px-2 py-0.5 rounded uppercase font-bold ${
                              q.difficulty === 'Easy' ? 'text-emerald-400 bg-emerald-500/10' :
                              q.difficulty === 'Hard' ? 'text-rose-400 bg-rose-500/10' :
                              'text-amber-400 bg-amber-500/10'
                            }`}>
                              {q.difficulty}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 font-mono font-bold">
                              {formatMarksBadge(q.marks)}
                            </span>
                            <span className="text-[10px] text-emerald-400 font-mono font-bold">
                              Key: {q.correctAnswer}
                            </span>
                          </div>

                          <div
                            onClick={() => setExpandedPreviewQId(isExpanded ? null : q.id)}
                            className="font-heading text-xs sm:text-sm font-semibold text-white leading-relaxed cursor-pointer hover:text-[#FF8C32] transition"
                          >
                            {q.statement}
                          </div>

                          {/* 4 Options Preview */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                            {(['A', 'B', 'C', 'D'] as const).map(optKey => {
                              const isCorrect = q.correctAnswer === optKey;
                              return (
                                <div
                                  key={optKey}
                                  className={`p-2.5 rounded-xl border flex items-start gap-2.5 transition min-h-[38px] ${
                                    isCorrect
                                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 font-medium'
                                      : 'bg-white/5 border-white/5 text-slate-300'
                                  }`}
                                >
                                  <span className={`w-5 h-5 rounded text-[10px] font-mono flex items-center justify-center font-bold shrink-0 mt-0.5 ${
                                    isCorrect ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                                  }`}>
                                    {optKey}
                                  </span>
                                  <span className="break-words leading-relaxed flex-1">{q.options[optKey]}</span>
                                  {isCorrect && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />}
                                </div>
                              );
                            })}
                          </div>

                          {/* Expanded Explanation Preview */}
                          {isExpanded && q.explanation && (
                            <div className="p-3 rounded-xl bg-slate-900 border border-white/10 text-xs text-slate-300 mt-2 space-y-1">
                              <span className="font-bold text-[#FF8C32] text-[10px] uppercase">Author Explanation:</span>
                              <p className="text-[11px] leading-relaxed text-slate-300">{q.explanation}</p>
                            </div>
                          )}
                        </div>

                        {/* Quick Action: Toggle Selection */}
                        <button
                          type="button"
                          onClick={() => toggleSelectQuestion(q.id)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer ${
                            isSelected
                              ? 'bg-[#FF8C32] text-slate-950 shadow'
                              : 'bg-white/5 hover:bg-white/10 text-slate-300'
                          }`}
                        >
                          {isSelected ? 'Selected' : 'Select'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Card 3: Complete Test Preview & Live Calculation Bar */}
          <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-[#FF8C32]/30 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
              <div>
                <span className="text-[10px] font-bold text-[#FF8C32] uppercase tracking-wider font-mono">
                  Live Test Blueprint Preview
                </span>
                <h4 className="font-heading font-extrabold text-xl text-white mt-0.5">
                  {testTitle.trim() || 'Untitled Assessment'}
                </h4>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 mt-1">
                  <span>Category: <strong className="text-white">{testCategory}</strong></span>
                  <span>•</span>
                  <span>Subject: <strong className="text-white">{testSubject || 'Not set'}</strong></span>
                  <span>•</span>
                  <span>Duration: <strong className="text-white">{testDuration} Minutes</strong></span>
                </div>
              </div>

              {/* 3 Summary Stat Pills */}
              <div className="grid grid-cols-3 gap-2 sm:gap-3 shrink-0 text-center w-full sm:w-auto">
                <div className="p-2.5 sm:p-3 rounded-2xl bg-white/5 border border-white/10 min-w-[75px]">
                  <span className="text-[10px] text-slate-400 block font-semibold uppercase">Questions</span>
                  <span className="text-base sm:text-xl font-extrabold font-mono text-white">{calculatedTotalQuestions}</span>
                </div>
                <div className="p-2.5 sm:p-3 rounded-2xl bg-white/5 border border-white/10 min-w-[75px]">
                  <span className="text-[10px] text-slate-400 block font-semibold uppercase">Total Marks</span>
                  <span className="text-base sm:text-xl font-extrabold font-mono text-emerald-400">{calculatedMaxMarks}</span>
                  {calculatedTotalQuestions > 0 && (
                    <span className="block text-[9px] text-slate-400 font-mono mt-0.5">
                      {markingSummary.isUniform
                        ? `+${markingSummary.minMark}/Q`
                        : `+${markingSummary.minMark}–${markingSummary.maxMark}/Q`}
                    </span>
                  )}
                </div>
                <div className="p-2.5 sm:p-3 rounded-2xl bg-white/5 border border-white/10 min-w-[75px]">
                  <span className="text-[10px] text-slate-400 block font-semibold uppercase">Negative</span>
                  <span className="text-base sm:text-xl font-extrabold font-mono text-amber-400">
                    {negativeMarking ? `-${calculatedNegativeMarks}` : '0'}
                  </span>
                </div>
              </div>
            </div>

            {/* Selected Questions Chip Tray with Remove Button */}
            {selectedQuestionObjects.length > 0 && (
              <div className="space-y-2">
                <span className="text-xs font-bold text-slate-300">
                  Attached Questions ({selectedQuestionObjects.length}):
                </span>
                <div className="flex flex-wrap gap-2 max-h-48 overflow-y-auto custom-scrollbar p-1">
                  {selectedQuestionObjects.map((q, idx) => (
                    <div
                      key={q.id}
                      className="px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 flex items-center gap-2 text-xs text-slate-200"
                    >
                      <span className="w-5 h-5 rounded-full bg-[#FF8C32]/20 text-[#FF8C32] font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="max-w-[180px] sm:max-w-xs truncate">{q.statement}</span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px] font-bold shrink-0">
                        +{resolveQuestionMarks(q.marks)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveSelectedQuestion(q.id)}
                        className="p-0.5 rounded text-slate-400 hover:text-rose-400 transition cursor-pointer"
                        title="Remove question from test"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Submit Action Bar */}
            <div className="pt-4 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="text-xs text-slate-400">
                {selectedQuestionIds.length === 0 ? (
                  <span className="text-amber-400 flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Please select at least 1 question from your Question Bank above to enable saving.</span>
                  </span>
                ) : isCloneDraft ? (
                  <span className="text-amber-300 flex items-center gap-1.5">
                    <CheckCircle className="w-4 h-4 shrink-0" />
                    <span>Ready to save as a new unpublished <strong>Draft</strong> copy (not visible to students or admin queue).</span>
                  </span>
                ) : (
                  <span className="text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle className="w-4 h-4 shrink-0" />
                    <span>Test is valid. Save as Draft or submit into Pending Approval review queue.</span>
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
                {isCloneDraft ? (
                  <button
                    type="button"
                    disabled={isSavingTest || selectedQuestionIds.length === 0 || !testTitle.trim()}
                    onClick={() => saveTestWithStatus('Draft')}
                    className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-extrabold text-sm shadow-xl transition flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isSavingTest ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>Save Draft / ड्राफ्ट सहेजें</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isSavingTest || selectedQuestionIds.length === 0 || !testTitle.trim()}
                      onClick={() => saveTestWithStatus('Draft')}
                      className="w-full sm:w-auto px-5 py-3.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 disabled:opacity-40 disabled:cursor-not-allowed text-slate-200 font-bold text-sm transition flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Save className="w-4 h-4" />
                      <span>Save Draft</span>
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingTest || selectedQuestionIds.length === 0 || !testTitle.trim()}
                      className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-extrabold text-sm shadow-xl transition flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {isSavingTest ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4 fill-slate-950" />}
                      <span>Submit Complete Test for Admin Approval</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Tab 3: MCQ Question Builder (Manual) - Tags Questions with createdBy UID */}
      {activeTab === 'question-bank' && (
        <form onSubmit={handleAddQuestionSubmit} className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-6">
          <div className="border-b border-white/5 pb-3">
            <h3 className="font-heading font-bold text-lg text-white">
              MCQ Question Builder (Manual)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              <strong>Mandatory Rule:</strong> Educators create exactly 4 factual answer choices (A, B, C, D). Option E is reserved in the student test interface as "No Response / Unattempted". Saved questions will be stored in your private bank (Owner: <code className="text-[#FF8C32]">{firebaseUser?.email}</code>).
            </p>
          </div>

          {qSavedNotice && (
            <div className="p-4 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-xs font-bold flex items-center gap-2">
              <CheckCircle className="w-5 h-5 shrink-0" />
              <span>Question saved to your verified Question Bank! It is now selectable in the Create Assessment Form.</span>
            </div>
          )}

          {qBuilderError && (
            <div className="p-4 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-bold flex items-center gap-2">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{qBuilderError}</span>
            </div>
          )}

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Question Statement *
              </label>
              <textarea
                rows={3}
                required
                value={qStatement}
                onChange={(e) => setQStatement(e.target.value)}
                placeholder="Enter clear, factual question statement..."
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Option A *</label>
                <input
                  type="text"
                  required
                  value={optA}
                  onChange={(e) => setOptA(e.target.value)}
                  placeholder="Choice A"
                  className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white text-xs focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Option B *</label>
                <input
                  type="text"
                  required
                  value={optB}
                  onChange={(e) => setOptB(e.target.value)}
                  placeholder="Choice B"
                  className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white text-xs focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Option C *</label>
                <input
                  type="text"
                  required
                  value={optC}
                  onChange={(e) => setOptC(e.target.value)}
                  placeholder="Choice C"
                  className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white text-xs focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Option D *</label>
                <input
                  type="text"
                  required
                  value={optD}
                  onChange={(e) => setOptD(e.target.value)}
                  placeholder="Choice D"
                  className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white text-xs focus:border-[#FF8C32] outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Correct Answer Key *
                </label>
                <select
                  value={correctKey}
                  onChange={(e) => setCorrectKey(e.target.value as QuestionOptionKey)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/10 text-white text-xs focus:border-[#FF8C32] outline-none"
                >
                  <option value="A">Option A</option>
                  <option value="B">Option B</option>
                  <option value="C">Option C</option>
                  <option value="D">Option D</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Subject</label>
                <input
                  type="text"
                  value={qSubject}
                  onChange={(e) => setQSubject(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white text-xs focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Difficulty</label>
                <select
                  value={qDifficulty}
                  onChange={(e) => setQDifficulty(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/10 text-white text-xs focus:border-[#FF8C32] outline-none"
                >
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Marks (Default 1) *
                </label>
                <input
                  type="number"
                  step="any"
                  required
                  value={qMarks}
                  onChange={(e) => {
                    setQMarks(e.target.value);
                    setQBuilderError(null);
                  }}
                  placeholder="1"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/10 text-emerald-300 font-mono font-bold text-xs focus:border-[#FF8C32] outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Detailed Authoritative Explanation *
              </label>
              <textarea
                rows={3}
                required
                value={qExplanation}
                onChange={(e) => setQExplanation(e.target.value)}
                placeholder="Explain why the key is correct and provide background references..."
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              />
            </div>
          </div>

          <div className="pt-4 border-t border-white/10 flex justify-end">
            <button
              type="submit"
              className="px-6 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow-md transition flex items-center gap-1.5 cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Add to My Question Bank</span>
            </button>
          </div>
        </form>
      )}

      {/* Manage Saved Question Bank Section */}
      {activeTab === 'question-bank' && (
        <div className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/5 pb-4">
            <div>
              <h3 className="font-heading font-bold text-lg text-white">
                My Question Bank ({myQuestions.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Edit or remove questions created by you. All changes sync directly with Firestore.
              </p>
            </div>
            <div className="relative w-full sm:w-64 text-xs">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={bankSearch}
                onChange={e => setBankSearch(e.target.value)}
                placeholder="Search my questions..."
                className="w-full pl-9 pr-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-[#FF8C32]"
              />
            </div>
          </div>

          {myQuestions.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-6">
              No questions in your Question Bank yet. Use the form above or AI Generator to add MCQs.
            </p>
          ) : (
            <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1 custom-scrollbar">
              {myQuestions
                .filter(q =>
                  !bankSearch.trim() ||
                  q.statement.toLowerCase().includes(bankSearch.toLowerCase()) ||
                  q.subject.toLowerCase().includes(bankSearch.toLowerCase()) ||
                  q.topic?.toLowerCase().includes(bankSearch.toLowerCase())
                )
                .map((q, idx) => (
                  <div
                    key={q.id}
                    className="p-4 rounded-2xl bg-white/[0.02] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[10px]">
                        <span className="font-mono text-slate-400 font-bold">#{idx + 1}</span>
                        <span className="px-2 py-0.5 rounded bg-[#FF8C32]/10 text-[#FF8C32] font-semibold">
                          {q.subject}
                        </span>
                        <span className="text-slate-400">{q.difficulty}</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 font-mono font-bold">
                          {formatMarksBadge(q.marks)}
                        </span>
                        <span className="text-emerald-400 font-mono font-bold">Key: {q.correctAnswer}</span>
                      </div>
                      <p className="text-xs sm:text-sm font-medium text-white break-words">
                        {q.statement}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBankQuestion({ ...q, options: { ...q.options } });
                          setEditMarksInput(String(resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS)));
                          setEditQuestionError(null);
                        }}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 transition cursor-pointer"
                        title="Edit Question"
                      >
                        <Edit className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteQuestionTarget(q)}
                        className="p-2 rounded-xl bg-rose-950/30 hover:bg-rose-900/60 text-rose-300 border border-rose-500/20 transition cursor-pointer"
                        title="Delete Question"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: AI Question Generator & Bulk Import */}
      {activeTab === 'ai-bulk-import' && <AIBulkQuestionManager />}

      {/* Delete Test Confirmation Modal */}
      {deleteTestTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <div className="glass-panel p-6 rounded-3xl border border-rose-500/30 max-w-md w-full space-y-4">
            <h3 className="font-heading font-bold text-lg text-white">Delete Assessment?</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Are you sure you want to permanently delete <strong>"{deleteTestTarget.title}"</strong>? This action cannot be undone.
            </p>
            {deleteTestError && (
              <div className="p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-bold">
                {deleteTestError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isDeletingTest}
                onClick={() => {
                  setDeleteTestTarget(null);
                  setDeleteTestError(null);
                }}
                className="px-4 py-2 rounded-xl bg-white/10 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingTest}
                onClick={async () => {
                  const target = deleteTestTarget;
                  setDeleteTestError(null);
                  setIsDeletingTest(true);
                  try {
                    await deleteTest(target.id);
                    setDeleteTestTarget(null);
                  } catch (err) {
                    setDeleteTestError(err instanceof Error ? err.message : 'टेस्ट हटाने में त्रुटि हुई।');
                  } finally {
                    setIsDeletingTest(false);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {isDeletingTest ? 'Deleting…' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Question Confirmation Modal */}
      {deleteQuestionTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <div className="glass-panel p-6 rounded-3xl border border-rose-500/30 max-w-md w-full space-y-4">
            <h3 className="font-heading font-bold text-lg text-white">Delete Question?</h3>
            <p className="text-xs text-slate-300 leading-relaxed line-clamp-3">
              Delete "{deleteQuestionTarget.statement}" from your Question Bank?
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteQuestionTarget(null)}
                className="px-4 py-2 rounded-xl bg-white/10 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const qId = deleteQuestionTarget.id;
                  try {
                    await deleteQuestion(qId);
                    setSelectedQuestionIds(prev => prev.filter(id => id !== qId));
                    setDeleteQuestionTarget(null);
                  } catch {
                    setDeleteQuestionTarget(null);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
              >
                Delete Question
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Question Modal */}
      {editingBankQuestion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (isSavingEditQuestion) return;
              setEditQuestionError(null);
              const marksCheck = validatePositiveMarks(editMarksInput);
              if (!marksCheck.valid || marksCheck.value === undefined) {
                setEditQuestionError(
                  marksCheck.error ||
                    'कृपया प्रश्न के लिए 0 से बड़ा मान्य अंक (positive number) दर्ज करें।'
                );
                return;
              }
              const patchedPayload = {
                statement: editingBankQuestion.statement.trim(),
                options: {
                  A: editingBankQuestion.options.A.trim(),
                  B: editingBankQuestion.options.B.trim(),
                  C: editingBankQuestion.options.C.trim(),
                  D: editingBankQuestion.options.D.trim()
                },
                correctAnswer: editingBankQuestion.correctAnswer,
                explanation: editingBankQuestion.explanation.trim(),
                subject: editingBankQuestion.subject.trim(),
                difficulty: editingBankQuestion.difficulty,
                marks: marksCheck.value
              };
              if (!isValidMcqForPersistence(patchedPayload)) {
                setEditQuestionError(
                  'कृपया मान्य प्रश्न, 4 रिक्त-रहित विकल्प (A–D, बिना Option E के) और उत्तर कुंजी (A–D) दर्ज करें।'
                );
                return;
              }
              setIsSavingEditQuestion(true);
              try {
                await updateQuestion(editingBankQuestion.id, patchedPayload);
                setEditingBankQuestion(null);
              } catch (err) {
                setEditQuestionError(
                  err instanceof Error ? err.message : 'प्रश्न अपडेट करने में त्रुटि हुई।'
                );
              } finally {
                setIsSavingEditQuestion(false);
              }
            }}
            className="glass-panel p-6 sm:p-8 rounded-3xl border border-white/20 max-w-xl w-full space-y-4 max-h-[90vh] overflow-y-auto custom-scrollbar text-xs"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-heading font-bold text-lg text-white">Edit Bank Question</h3>
              <button
                type="button"
                onClick={() => setEditingBankQuestion(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editQuestionError && (
              <div className="p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-bold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{editQuestionError}</span>
              </div>
            )}

            <div>
              <label className="block font-bold text-slate-300 mb-1">Statement *</label>
              <textarea
                rows={3}
                required
                value={editingBankQuestion.statement}
                onChange={e =>
                  setEditingBankQuestion(prev => (prev ? { ...prev, statement: e.target.value } : prev))
                }
                className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(['A', 'B', 'C', 'D'] as const).map(k => (
                <div key={k}>
                  <label className="block font-bold text-slate-300 mb-1">Option {k} *</label>
                  <input
                    type="text"
                    required
                    value={editingBankQuestion.options[k]}
                    onChange={e =>
                      setEditingBankQuestion(prev =>
                        prev ? { ...prev, options: { ...prev.options, [k]: e.target.value } } : prev
                      )
                    }
                    className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-white"
                  />
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block font-bold text-slate-300 mb-1">Correct Answer *</label>
                <select
                  value={editingBankQuestion.correctAnswer}
                  onChange={e =>
                    setEditingBankQuestion(prev =>
                      prev ? { ...prev, correctAnswer: e.target.value as QuestionOptionKey } : prev
                    )
                  }
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-white"
                >
                  <option value="A">Option A</option>
                  <option value="B">Option B</option>
                  <option value="C">Option C</option>
                  <option value="D">Option D</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-300 mb-1">Subject</label>
                <input
                  type="text"
                  value={editingBankQuestion.subject}
                  onChange={e =>
                    setEditingBankQuestion(prev => (prev ? { ...prev, subject: e.target.value } : prev))
                  }
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-white"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-300 mb-1">Difficulty</label>
                <select
                  value={editingBankQuestion.difficulty}
                  onChange={e =>
                    setEditingBankQuestion(prev =>
                      prev ? { ...prev, difficulty: e.target.value as 'Easy' | 'Medium' | 'Hard' } : prev
                    )
                  }
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-white"
                >
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-300 mb-1">Marks *</label>
                <input
                  type="number"
                  step="any"
                  required
                  value={editMarksInput}
                  onChange={e => {
                    setEditMarksInput(e.target.value);
                    setEditQuestionError(null);
                  }}
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-emerald-300 font-mono font-bold"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-300 mb-1">Explanation</label>
              <textarea
                rows={2}
                value={editingBankQuestion.explanation}
                onChange={e =>
                  setEditingBankQuestion(prev => (prev ? { ...prev, explanation: e.target.value } : prev))
                }
                className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => setEditingBankQuestion(null)}
                className="px-4 py-2 rounded-xl bg-white/10 text-white font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
