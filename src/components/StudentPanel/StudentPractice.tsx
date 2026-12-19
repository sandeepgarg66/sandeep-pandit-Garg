import React, { useState, useMemo, useEffect, useRef } from 'react';
import { BookOpen, Layers, Zap, FileText, AlertCircle, Bookmark, CheckCircle2, XCircle, ChevronRight, AlertTriangle, RefreshCw, Shuffle } from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { Question, Test } from '../../types/quiz';
import { formatMarksBadge } from '../../lib/questionMarks';
import { fetchOfficialExamReviewViaApi } from '../../lib/examService';
import {
  isStudentFacingQuestionTextUsable,
  PUBLIC_PRACTICE_UNAVAILABLE_MESSAGE,
  sanitizeStudentFacingError
} from '../../lib/studentMetrics';
import { filterEligibleCandidatePublishedTests } from '../../lib/testEligibility';
import {
  commitReviewCacheUpdates,
  computePrivatePracticeScope,
  createEmptyReviewCache,
  hasPracticeAuthoritativeAnswerKey,
  OwnerScopedReviewCache,
  pruneReviewCacheForOwner,
  reconcileActivePracticeSelection,
  resolveOfficialReviewFetchPlan,
  resolveOwnerCompletedAttempts,
  resolveSafeExplanationDisplay,
  resolveVisibleBookmarks,
  resolveVisibleReviewedTests,
  shouldCommitAsyncReviewResult
} from '../../lib/privatePracticeState';
import {
  evaluatePracticeDrillVerdict,
  isPublicPracticeQuestion,
  mergeAuthorizedAndPublicPracticeQuestions
} from '../../lib/publicPractice';

export const StudentPractice: React.FC = () => {
  const {
    questions,
    tests,
    demoTests,
    isDemoMode,
    completedAttempts,
    bookmarks,
    toggleBookmark,
    isBookmarked,
    dataLoading,
    dataError,
    dataErrorType,
    retryLoadData,
    firebaseUser,
    verifiedRole,
    accountStatus,
    teacherStatus,
    officialExamServerStatus,
    retryExamServerCheck
  } = useQuiz();

  const [selectedPracticeMode, setSelectedPracticeMode] = useState<string>('Subject-wise Practice');
  const [selectedSubject, setSelectedSubject] = useState<string>('All');
  const [selectedTopic, setSelectedTopic] = useState<string>('All');
  const [shuffleSeed, setShuffleSeed] = useState<number>(0);
  const [activePracticeQuestion, setActivePracticeQuestion] = useState<Question | null>(null);
  const [selectedPracticeAnswer, setSelectedPracticeAnswer] = useState<string | null>(null);
  const [showExplanation, setShowExplanation] = useState<boolean>(false);
  const [reviewCache, setReviewCache] = useState<OwnerScopedReviewCache>(() =>
    createEmptyReviewCache(null)
  );

  const privateScope = useMemo(
    () =>
      computePrivatePracticeScope({
        isAuthenticated: Boolean(firebaseUser?.uid),
        uid: firebaseUser?.uid ?? null,
        verifiedRole,
        accountStatus,
        teacherStatus
      }),
    [firebaseUser?.uid, verifiedRole, accountStatus, teacherStatus]
  );

  const myCompletedAttempts = useMemo(
    () =>
      resolveOwnerCompletedAttempts({
        canAccessPrivateRecords: privateScope.canAccessPrivateRecords,
        ownerUid: privateScope.ownerKey,
        completedAttempts
      }),
    [privateScope.canAccessPrivateRecords, privateScope.ownerKey, completedAttempts]
  );

  const allowedAttemptTestIds = useMemo(
    () => new Set(myCompletedAttempts.map(a => a.testId).filter(Boolean)),
    [myCompletedAttempts]
  );

  const reviewFetchEpochRef = useRef<number>(0);
  const latestScopeOwnerRef = useRef<string | null>(privateScope.ownerKey);
  const latestAllowedIdsRef = useRef<ReadonlySet<string>>(allowedAttemptTestIds);
  latestScopeOwnerRef.current = privateScope.ownerKey;
  latestAllowedIdsRef.current = allowedAttemptTestIds;

  // Synchronously resolve cached reviewed tests at render time to guarantee ZERO 1-frame leak
  const visibleReviewedTestsById = useMemo(
    () =>
      resolveVisibleReviewedTests({
        cache: reviewCache,
        expectedOwnerKey: privateScope.ownerKey,
        allowedTestIds: allowedAttemptTestIds
      }),
    [reviewCache, privateScope.ownerKey, allowedAttemptTestIds]
  );

  // Prune stale cache entries whenever owner/role/suspension/attempt list shrinks,
  // and fetch only missing reviews for the verified current owner when server is ready.
  useEffect(() => {
    reviewFetchEpochRef.current += 1;
    const requestEpoch = reviewFetchEpochRef.current;
    const requestOwnerKey = privateScope.ownerKey;
    const attemptIds = Array.from(allowedAttemptTestIds);
    const allowedSet = new Set(attemptIds);

    setReviewCache(prev => pruneReviewCacheForOwner(prev, requestOwnerKey, allowedSet));

    const currentCachedIds = new Set(
      reviewCache.ownerKey === requestOwnerKey ? Object.keys(reviewCache.testsById) : []
    );
    const fetchPlan = resolveOfficialReviewFetchPlan({
      ownerKey: requestOwnerKey,
      serverStatus: officialExamServerStatus,
      allowedAttemptTestIds,
      cachedReviewedTestIds: currentCachedIds
    });

    if (!fetchPlan.shouldFetch || fetchPlan.missingTestIds.length === 0) {
      return;
    }

    let active = true;
    Promise.allSettled(
      fetchPlan.missingTestIds.map(id =>
        fetchOfficialExamReviewViaApi(id, { expectedUid: requestOwnerKey ?? undefined })
      )
    ).then(results => {
      if (!active) return;
      const updates: Record<string, Test> = {};
      results.forEach((res, idx) => {
        const testId = fetchPlan.missingTestIds[idx];
        if (
          res.status === 'fulfilled' &&
          res.value?.test &&
          shouldCommitAsyncReviewResult({
            requestEpoch,
            activeEpoch: reviewFetchEpochRef.current,
            requestOwnerKey,
            activeOwnerKey: latestScopeOwnerRef.current,
            testId,
            currentAllowedTestIds: latestAllowedIdsRef.current
          })
        ) {
          updates[testId] = res.value.test;
        }
      });
      if (Object.keys(updates).length > 0) {
        setReviewCache(prev =>
          commitReviewCacheUpdates({
            cache: prev,
            expectedOwnerKey: latestScopeOwnerRef.current,
            allowedTestIds: latestAllowedIdsRef.current,
            updates
          })
        );
      }
    });

    return () => {
      active = false;
    };
  }, [privateScope.ownerKey, allowedAttemptTestIds, officialExamServerStatus]);

  const publishedTests = useMemo(
    () => filterEligibleCandidatePublishedTests(tests),
    [tests]
  );

  const visibleEducatorQuestions = useMemo(
    () => (privateScope.canAccessEducatorBank ? questions : []),
    [privateScope.canAccessEducatorBank, questions]
  );

  // Authorized pool NEVER exposes unattempted official answer keys:
  // sources are authorized educator question bank, verified owner completed-attempt reviews, or preview Demo tests.
  const authorizedPracticePool = useMemo(() => {
    const map = new Map<string, Question>();
    visibleEducatorQuestions.forEach(q => {
      if (hasPracticeAuthoritativeAnswerKey(q)) map.set(q.id, q);
    });
    Object.values(visibleReviewedTestsById).forEach(t => {
      t.questions.forEach(q => {
        if (!map.has(q.id) && hasPracticeAuthoritativeAnswerKey(q)) map.set(q.id, q);
      });
    });
    publishedTests.forEach(t => {
      t.questions.forEach(q => {
        if (!map.has(q.id) && hasPracticeAuthoritativeAnswerKey(q)) map.set(q.id, q);
      });
    });
    if (isDemoMode) {
      demoTests.forEach(t => {
        t.questions.forEach(q => {
          if (!map.has(q.id) && hasPracticeAuthoritativeAnswerKey(q)) map.set(q.id, q);
        });
      });
    }
    return Array.from(map.values()).filter(q => isStudentFacingQuestionTextUsable(q.statement));
  }, [visibleEducatorQuestions, visibleReviewedTestsById, publishedTests, isDemoMode, demoTests]);

  // Blend already-filtered authorized questions with independent public self-practice curriculum.
  const practicePool = useMemo(
    () => mergeAuthorizedAndPublicPracticeQuestions(authorizedPracticePool),
    [authorizedPracticePool]
  );

  const pyqQuestions = useMemo(() => {
    const map = new Map<string, Question>();
    [...Object.values(visibleReviewedTestsById), ...publishedTests, ...(isDemoMode ? demoTests : [])]
      .filter(t => t.category === 'PYQ Test')
      .forEach(t =>
        t.questions.forEach(q => {
          if (hasPracticeAuthoritativeAnswerKey(q)) map.set(q.id, q);
        })
      );
    return Array.from(map.values()).filter(q => isStudentFacingQuestionTextUsable(q.statement));
  }, [visibleReviewedTestsById, publishedTests, isDemoMode, demoTests]);

  const wrongQuestions = useMemo(() => {
    if (!privateScope.canAccessPrivateRecords) return [];
    const wrongIds = new Set<string>();
    myCompletedAttempts.forEach(attempt => {
      const test = visibleReviewedTestsById[attempt.testId] || publishedTests.find(t => t.id === attempt.testId);
      if (!test) return;
      test.questions.forEach(q => {
        if (!hasPracticeAuthoritativeAnswerKey(q)) return;
        const chosen = attempt.answers[q.id];
        if (chosen && chosen !== 'E' && chosen !== q.correctAnswer) {
          wrongIds.add(q.id);
        }
      });
    });
    // Strictly draw wrong-answer revision from authorized exam/bank records, never public self-practice items.
    return authorizedPracticePool.filter(q => wrongIds.has(q.id));
  }, [privateScope.canAccessPrivateRecords, myCompletedAttempts, visibleReviewedTestsById, publishedTests, authorizedPracticePool]);

  const { practiceableBookmarks, withheldKeyBookmarksCount } = useMemo(
    () =>
      resolveVisibleBookmarks({
        canAccessPrivateRecords: privateScope.canAccessPrivateRecords,
        ownerUid: privateScope.ownerKey,
        bookmarks
      }),
    [privateScope.canAccessPrivateRecords, privateScope.ownerKey, bookmarks]
  );

  const practiceSubjects = useMemo(() => {
    const s = new Set<string>();
    practicePool.forEach(q => {
      if (q.subject?.trim()) s.add(q.subject.trim());
    });
    return ['All', ...Array.from(s)];
  }, [practicePool]);

  const practiceTopics = useMemo(() => {
    const s = new Set<string>();
    practicePool.forEach(q => {
      if (q.topic?.trim()) s.add(q.topic.trim());
    });
    return ['All', ...Array.from(s)];
  }, [practicePool]);

  const topicCount = practiceTopics.length - 1;

  const practiceModes = [
    {
      title: 'Subject-wise Practice',
      desc: 'Filter self-practice and authorized practice questions by subject.',
      icon: BookOpen,
      count: `${practicePool.length} Questions`
    },
    {
      title: 'Topic-wise Practice',
      desc: 'Target specific topics across public self-practice and authorized question modules.',
      icon: Layers,
      count: `${topicCount} Topics`
    },
    {
      title: 'Random Questions Drill',
      desc: 'Shuffle available self-practice and authorized questions for mixed revision.',
      icon: Zap,
      count: `${practicePool.length} Available`
    },
    {
      title: 'PYQ Practice',
      desc: 'Solve selected MCQs directly sourced from published PYQ examinations.',
      icon: FileText,
      count: `${pyqQuestions.length} PYQs`
    },
    {
      title: 'Wrong Questions Revision',
      desc: 'Re-attempt tricky questions you previously made errors on to solidify concepts.',
      icon: AlertCircle,
      count: `${wrongQuestions.length} Errata`
    },
    {
      title: 'Bookmarked Questions',
      desc: 'Review questions you flagged for last-minute conceptual revision.',
      icon: Bookmark,
      count: `${practiceableBookmarks.length} Saved`
    }
  ];

  const effectiveSelectedSubject = practiceSubjects.includes(selectedSubject) ? selectedSubject : 'All';
  const effectiveSelectedTopic = practiceTopics.includes(selectedTopic) ? selectedTopic : 'All';

  const displayedPracticeQuestions = useMemo(() => {
    if (selectedPracticeMode === 'Bookmarked Questions') {
      return practiceableBookmarks.map(b => b.question);
    }
    if (selectedPracticeMode === 'Wrong Questions Revision') {
      return wrongQuestions;
    }
    if (selectedPracticeMode === 'PYQ Practice') {
      return pyqQuestions;
    }
    if (selectedPracticeMode === 'Subject-wise Practice') {
      return effectiveSelectedSubject === 'All'
        ? practicePool
        : practicePool.filter(q => q.subject?.trim() === effectiveSelectedSubject);
    }
    if (selectedPracticeMode === 'Topic-wise Practice') {
      return effectiveSelectedTopic === 'All'
        ? practicePool
        : practicePool.filter(q => q.topic?.trim() === effectiveSelectedTopic);
    }
    if (selectedPracticeMode === 'Random Questions Drill') {
      const copy = [...practicePool];
      if (shuffleSeed > 0) {
        for (let i = copy.length - 1; i > 0; i--) {
          const j = (shuffleSeed * (i + 7) + i * 13) % (i + 1);
          [copy[i], copy[j]] = [copy[j], copy[i]];
        }
      }
      return copy;
    }
    return practicePool;
  }, [
    selectedPracticeMode,
    practiceableBookmarks,
    wrongQuestions,
    pyqQuestions,
    practicePool,
    effectiveSelectedSubject,
    effectiveSelectedTopic,
    shuffleSeed
  ]);

  const selectionReconciliation = useMemo(
    () =>
      reconcileActivePracticeSelection({
        activeQuestion: activePracticeQuestion,
        visibleQuestions: displayedPracticeQuestions,
        selectedSubject,
        availableSubjects: practiceSubjects,
        selectedTopic,
        availableTopics: practiceTopics
      }),
    [
      activePracticeQuestion,
      displayedPracticeQuestions,
      selectedSubject,
      practiceSubjects,
      selectedTopic,
      practiceTopics
    ]
  );

  const visibleActivePracticeQuestion = selectionReconciliation.visibleActiveQuestion;

  useEffect(() => {
    if (selectionReconciliation.activeSelectionInvalidated) {
      setActivePracticeQuestion(null);
      setSelectedPracticeAnswer(null);
      setShowExplanation(false);
    }
    if (selectionReconciliation.safeSelectedSubject !== selectedSubject) {
      setSelectedSubject(selectionReconciliation.safeSelectedSubject);
    }
    if (selectionReconciliation.safeSelectedTopic !== selectedTopic) {
      setSelectedTopic(selectionReconciliation.safeSelectedTopic);
    }
  }, [selectionReconciliation, selectedSubject, selectedTopic]);

  useEffect(() => {
    setActivePracticeQuestion(null);
    setSelectedPracticeAnswer(null);
    setShowExplanation(false);
  }, [privateScope.ownerKey]);

  useEffect(() => {
    if (!visibleActivePracticeQuestion) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePracticeQuestion(null);
        setSelectedPracticeAnswer(null);
        setShowExplanation(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visibleActivePracticeQuestion]);

  const activeExplanationDisplay = useMemo(
    () => resolveSafeExplanationDisplay(visibleActivePracticeQuestion),
    [visibleActivePracticeQuestion]
  );

  const practiceVerdict = useMemo(
    () =>
      evaluatePracticeDrillVerdict({
        selectedAnswer: selectedPracticeAnswer,
        correctAnswer: activeExplanationDisplay.correctOption,
        isChecked: showExplanation
      }),
    [selectedPracticeAnswer, activeExplanationDisplay.correctOption, showExplanation]
  );

  const handleStartDrill = (q: Question) => {
    setActivePracticeQuestion(q);
    setSelectedPracticeAnswer(null);
    setShowExplanation(false);
  };

  const handleRetryDrill = () => {
    setSelectedPracticeAnswer(null);
    setShowExplanation(false);
  };

  return (
    <div className="space-y-8 max-w-6xl">
      {/* Header */}
      <div>
        <div className="text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1">
          Self-Paced Training Grounds
        </div>
        <h2 className="font-heading text-2xl sm:text-3xl font-extrabold text-white">
          Shinobi Practice Hub
        </h2>
        <div className="p-3.5 rounded-xl bg-slate-900 border border-white/10 text-xs text-slate-300 mt-2 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#FF8C32] shrink-0" />
          <span><strong>स्व-अभ्यास नियम (Self-Practice Only):</strong> ‘स्व-अभ्यास’ प्रश्न स्वतंत्र सार्वजनिक अभ्यास सामग्री हैं—ये आधिकारिक सर्वर परीक्षा रिकॉर्ड नहीं हैं। अभ्यास के उत्तर तुरंत दिखते हैं और इनका किसी भी परीक्षा रैंक या ग्लोबल लीडरबोर्ड में योगदान नहीं होता।</span>
        </div>
      </div>

      {officialExamServerStatus === 'unavailable' && (
        <div
          role="status"
          aria-label="Official Examination Review Status"
          className="p-4 rounded-2xl border border-amber-500/30 bg-amber-950/20 text-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-bold text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                आधिकारिक परीक्षा समीक्षा सर्वर ऑफ़लाइन है • सार्वजनिक स्व-अभ्यास प्रश्न उपलब्ध हैं
              </span>
            </div>
            <p className="text-[11px] text-amber-200/80 leading-relaxed">
              Official exam review service is temporarily offline. Independent public self-practice questions remain available; official review-dependent modes will resume when the service returns.
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await retryExamServerCheck();
            }}
            className="px-3.5 py-1.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer shrink-0 self-start sm:self-center"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry / पुनः प्रयास</span>
          </button>
        </div>
      )}

      {/* Modes Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {practiceModes.map((mode) => {
          const Icon = mode.icon;
          const isSelected = selectedPracticeMode === mode.title;

          return (
            <button
              key={mode.title}
              type="button"
              onClick={() => {
                setSelectedPracticeMode(mode.title);
                setActivePracticeQuestion(null);
                setSelectedPracticeAnswer(null);
                setShowExplanation(false);
                if (mode.title === 'Random Questions Drill') {
                  setShuffleSeed(s => s + 1);
                }
              }}
              aria-pressed={isSelected}
              className={`p-5 rounded-2xl glass-card border transition cursor-pointer flex flex-col justify-between text-left w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${
                isSelected
                  ? 'border-[#FF8C32] bg-[#FF8C32]/10 shadow-md shadow-orange-500/10'
                  : 'border-white/10 hover:border-white/20'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-3">
                  <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center text-[#FF8C32]">
                    <Icon className="w-5 h-5" />
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">
                    {mode.count}
                  </span>
                </div>
                <h3 className="font-heading font-bold text-base text-white">
                  {mode.title}
                </h3>
                <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                  {mode.desc}
                </p>
              </div>

              <div className="pt-4 mt-3 border-t border-white/5 flex items-center justify-between text-xs font-semibold text-[#FF8C32]">
                <span>{isSelected ? 'Active Mode' : 'Select Mode'}</span>
                <ChevronRight className="w-4 h-4" />
              </div>
            </button>
          );
        })}
      </div>

      {/* Questions list for selected practice mode */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-heading font-bold text-lg text-white">
            {selectedPracticeMode} — Available Questions ({displayedPracticeQuestions.length})
          </h3>

          {selectedPracticeMode === 'Subject-wise Practice' && practiceSubjects.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {practiceSubjects.map(sub => (
                <button
                  key={sub}
                  type="button"
                  onClick={() => setSelectedSubject(sub)}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    effectiveSelectedSubject === sub
                      ? 'bg-[#FF8C32] text-slate-950 font-bold'
                      : 'bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {sub}
                </button>
              ))}
            </div>
          )}

          {selectedPracticeMode === 'Topic-wise Practice' && practiceTopics.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {practiceTopics.map(top => (
                <button
                  key={top}
                  type="button"
                  onClick={() => setSelectedTopic(top)}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    effectiveSelectedTopic === top
                      ? 'bg-[#FF8C32] text-slate-950 font-bold'
                      : 'bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {top}
                </button>
              ))}
            </div>
          )}

          {selectedPracticeMode === 'Random Questions Drill' && practicePool.length > 1 && (
            <button
              type="button"
              onClick={() => setShuffleSeed(s => s + 1)}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-[#FF8C32] flex items-center gap-1.5 cursor-pointer transition"
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>Shuffle Drill</span>
            </button>
          )}
        </div>

        {selectedPracticeMode === 'Bookmarked Questions' && withheldKeyBookmarksCount > 0 && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
            {withheldKeyBookmarksCount} saved exam bookmark{withheldKeyBookmarksCount === 1 ? ' is' : 's are'} hidden from instant practice until answer keys are released in your Bookmarks vault.
          </div>
        )}

        {dataError && displayedPracticeQuestions.length > 0 && (
          <div
            role="alert"
            className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-950/15 text-rose-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
          >
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-bold text-rose-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {dataErrorType === 'permission_or_auth'
                    ? 'कुछ निजी डेटा के लिए साइन-इन आवश्यक है / Sign-in required for remote records'
                    : 'सर्वर डेटा अभी लोड नहीं हो सका / Remote practice data unavailable'}
                </span>
              </div>
              <p className="text-[11px] text-rose-200/80">
                {dataErrorType === 'permission_or_auth'
                  ? 'कृपया सर्वर रिकॉर्ड्स के लिए पुनः साइन इन करें। (Please sign in again to refresh remote records.)'
                  : sanitizeStudentFacingError(dataError, PUBLIC_PRACTICE_UNAVAILABLE_MESSAGE)}
              </p>
            </div>
            <button
              type="button"
              onClick={retryLoadData}
              className="px-3 py-1.5 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-[11px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 self-start sm:self-center"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry / पुनः प्रयास</span>
            </button>
          </div>
        )}

        {dataLoading && displayedPracticeQuestions.length === 0 ? (
          <div className="space-y-3">
            {[1, 2, 3].map(idx => (
              <div
                key={idx}
                className="p-5 rounded-2xl glass-card border border-white/10 animate-pulse space-y-2"
              >
                <div className="h-3 w-36 rounded bg-white/10" />
                <div className="h-4 w-3/4 rounded bg-white/10" />
              </div>
            ))}
          </div>
        ) : dataError && displayedPracticeQuestions.length === 0 ? (
          <div className="p-8 rounded-2xl glass-card border border-rose-500/30 bg-rose-950/10 text-center space-y-3 text-xs">
            <div className="flex items-center justify-center gap-2 font-bold text-rose-300 text-sm">
              <AlertTriangle className="w-4 h-4" />
              <span>
                {dataErrorType === 'permission_or_auth'
                  ? 'अनुमति या साइन-इन आवश्यक है / Permission or Sign-In Required'
                  : 'अभ्यास प्रश्न अभी लोड नहीं हो सके / Unable to load practice questions'}
              </span>
            </div>
            <p className="text-rose-200/80 max-w-md mx-auto">
              {dataErrorType === 'permission_or_auth'
                ? 'अभ्यास प्रश्नों तक पहुँचने के लिए कृपया पुनः साइन इन करें। (Please sign in again to access practice questions.)'
                : sanitizeStudentFacingError(dataError, PUBLIC_PRACTICE_UNAVAILABLE_MESSAGE)}
            </p>
            <button
              type="button"
              onClick={retryLoadData}
              className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry / पुनः प्रयास करें</span>
            </button>
          </div>
        ) : selectedPracticeMode === 'Wrong Questions Revision' && allowedAttemptTestIds.size > 0 && officialExamServerStatus !== 'ready' && displayedPracticeQuestions.length === 0 ? (
          <div className="p-8 rounded-2xl glass-card border border-amber-500/30 bg-amber-950/10 text-center space-y-3 text-xs">
            <div className="flex items-center justify-center gap-2 font-bold text-amber-300 text-sm">
              <AlertTriangle className="w-4 h-4" />
              <span>
                {officialExamServerStatus === 'checking'
                  ? 'परीक्षा समीक्षा स्थिति जांची जा रही है… / Checking Exam Review Service…'
                  : 'आधिकारिक परीक्षा समीक्षा सर्वर ऑफ़लाइन है / Official Exam Review Service Offline'}
              </span>
            </div>
            <p className="text-amber-200/80 max-w-md mx-auto">
              गलत प्रश्नों का विश्लेषण आधिकारिक समीक्षा सर्वर से प्राप्त होता है। तब तक आप विषय-वार या रैंडम स्व-अभ्यास प्रश्नों का उपयोग कर सकते हैं। (Wrong questions analysis requires official review service. Public self-practice drills remain available.)
            </p>
            <button
              type="button"
              onClick={async () => {
                await retryExamServerCheck();
              }}
              className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Review Sync / पुनः प्रयास</span>
            </button>
          </div>
        ) : displayedPracticeQuestions.length === 0 ? (
          <div className="p-8 rounded-2xl glass-card border border-white/10 text-center space-y-2 text-xs text-slate-400">
            <p className="font-semibold text-slate-300">
              "{selectedPracticeMode}" में अभी कोई अभ्यास प्रश्न उपलब्ध नहीं है। / No questions found in "{selectedPracticeMode}" yet.
            </p>
            <p>
              कृपया अन्य अभ्यास मोड चुनें या अपनी पिछली परीक्षा की समीक्षा देखें। (Try another practice mode or check back later.)
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {displayedPracticeQuestions.map((q, idx) => {
              const bookmarked = isBookmarked(q.id);
              return (
                <div
                  key={q.id}
                  className="p-5 rounded-2xl glass-card border border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-[10px]">
                      <span className="font-bold text-[#FF8C32] uppercase bg-[#FF8C32]/10 px-2 py-0.5 rounded">
                        {q.subject}
                      </span>
                      {isPublicPracticeQuestion(q) && (
                        <span className="font-bold text-sky-300 bg-sky-500/15 px-2 py-0.5 rounded">
                          स्व-अभ्यास
                        </span>
                      )}
                      <span className="text-slate-400">{q.topic}</span>
                      <span className="text-slate-500">•</span>
                      <span className="text-emerald-400 font-mono font-semibold">{q.difficulty}</span>
                      <span className="text-slate-500">•</span>
                      <span className="text-slate-300 font-mono font-semibold">
                        {formatMarksBadge(q.marks)}
                      </span>
                    </div>
                    <p className="font-medium text-xs sm:text-sm text-slate-100">
                      {idx + 1}. {q.statement}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() => toggleBookmark(q)}
                      aria-label={bookmarked ? `Remove bookmark for question ${idx + 1}` : `Bookmark question ${idx + 1}`}
                      className={`p-2 rounded-xl border transition cursor-pointer ${
                        bookmarked
                          ? 'border-[#FF8C32] text-[#FF8C32] bg-[#FF8C32]/10'
                          : 'border-white/10 text-slate-400 hover:text-white'
                      }`}
                      title={bookmarked ? 'Remove Bookmark' : 'Bookmark Question'}
                    >
                      <Bookmark className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleStartDrill(q)}
                      className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow transition cursor-pointer"
                    >
                      Solve Now
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Interactive Practice Question Modal */}
      {visibleActivePracticeQuestion && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Practice question drill"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B0F19]/80 backdrop-blur-md"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setActivePracticeQuestion(null);
              setSelectedPracticeAnswer(null);
              setShowExplanation(false);
            }
          }}
        >
          <div className="w-full max-w-2xl bg-slate-900 border border-white/10 rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl animate-in zoom-in-95 duration-150 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-[#FF8C32]">{visibleActivePracticeQuestion.subject}</span>
                {isPublicPracticeQuestion(visibleActivePracticeQuestion) && (
                  <>
                    <span className="text-slate-500">•</span>
                    <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-bold text-[10px]">
                      स्व-अभ्यास
                    </span>
                  </>
                )}
                <span className="text-slate-500">•</span>
                <span className="text-slate-400">{visibleActivePracticeQuestion.topic}</span>
                <span className="text-slate-500">•</span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px] font-bold">
                  {formatMarksBadge(visibleActivePracticeQuestion.marks)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActivePracticeQuestion(null);
                  setSelectedPracticeAnswer(null);
                  setShowExplanation(false);
                }}
                className="text-slate-400 hover:text-white text-xs font-semibold cursor-pointer rounded px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
              >
                Close Drill ✕
              </button>
            </div>

            <div className="space-y-2">
              <h4 className="font-heading text-base sm:text-lg font-bold text-white">
                {visibleActivePracticeQuestion.statement}
              </h4>
              {visibleActivePracticeQuestion.statementHindi && (
                <p className="text-xs text-slate-400 italic">
                  {visibleActivePracticeQuestion.statementHindi}
                </p>
              )}
            </div>

            {/* 4 Factual Options (A–D) for Practice */}
            <div className="space-y-2.5">
              {(['A', 'B', 'C', 'D'] as const).map((optKey) => {
                const optText = visibleActivePracticeQuestion.options[optKey];
                const isSelected = selectedPracticeAnswer === optKey;
                const showValidation = practiceVerdict.isChecked;
                const hasKey = practiceVerdict.status === 'correct' || practiceVerdict.status === 'incorrect';
                const isCorrect = hasKey && optKey === practiceVerdict.correctOption;

                let optClass = 'border-white/10 bg-white/5 hover:border-white/20 text-slate-200 cursor-pointer';
                if (showValidation) {
                  if (isCorrect) {
                    optClass = 'border-emerald-500 bg-emerald-500/10 text-emerald-200 font-bold cursor-default';
                  } else if (hasKey && isSelected) {
                    optClass = 'border-rose-500 bg-rose-500/10 text-rose-200 cursor-default';
                  } else if (isSelected) {
                    optClass = 'border-amber-500/60 bg-amber-500/10 text-amber-100 cursor-default';
                  } else {
                    optClass = 'border-white/10 bg-white/5 text-slate-400 opacity-75 cursor-default';
                  }
                } else if (isSelected) {
                  optClass = 'border-[#FF8C32] bg-[#FF8C32]/10 text-white font-semibold cursor-pointer';
                }

                return (
                  <button
                    key={optKey}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={showValidation}
                    onClick={() => {
                      if (!showValidation) {
                        setSelectedPracticeAnswer(optKey);
                      }
                    }}
                    className={`w-full p-3.5 rounded-xl border text-left text-xs sm:text-sm flex items-center justify-between gap-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${optClass}`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 h-6 shrink-0 rounded-full border border-white/20 font-mono text-xs font-bold flex items-center justify-center">
                        {optKey}
                      </span>
                      <span className="break-words">{optText}</span>
                    </div>
                    {showValidation && isCorrect && (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" aria-hidden="true" />
                    )}
                    {showValidation && hasKey && isSelected && !isCorrect && (
                      <XCircle className="w-4 h-4 shrink-0 text-rose-400" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Action Bar */}
            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              {practiceVerdict.isChecked ? (
                <button
                  type="button"
                  onClick={handleRetryDrill}
                  className="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-bold text-xs inline-flex items-center gap-1.5 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>दोबारा प्रयास / Try again</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (selectedPracticeAnswer) {
                      setShowExplanation(true);
                    }
                  }}
                  disabled={!selectedPracticeAnswer}
                  className="px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-bold text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
                >
                  Check Answer & Explanation
                </button>
              )}

              <button
                type="button"
                onClick={() => toggleBookmark(visibleActivePracticeQuestion)}
                className="text-xs text-slate-400 hover:text-[#FF8C32] flex items-center gap-1 font-semibold cursor-pointer rounded px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
              >
                <Bookmark className="w-4 h-4" aria-hidden="true" />
                <span>{isBookmarked(visibleActivePracticeQuestion.id) ? 'Saved' : 'Bookmark'}</span>
              </button>
            </div>

            {/* Accessible Verdict & Explanation Drawer */}
            {practiceVerdict.isChecked && (
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className={`p-4 rounded-xl bg-slate-950 border text-xs space-y-2 animate-in fade-in duration-200 ${
                  practiceVerdict.status === 'correct'
                    ? 'border-emerald-500/40'
                    : practiceVerdict.status === 'incorrect'
                      ? 'border-rose-500/40'
                      : 'border-amber-500/40'
                }`}
              >
                <div
                  className={`flex flex-wrap items-center gap-1.5 font-bold text-xs ${
                    practiceVerdict.status === 'correct'
                      ? 'text-emerald-400'
                      : practiceVerdict.status === 'incorrect'
                        ? 'text-rose-400'
                        : 'text-amber-300'
                  }`}
                >
                  {practiceVerdict.status === 'correct' && (
                    <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  )}
                  {practiceVerdict.status === 'incorrect' && (
                    <XCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  )}
                  {practiceVerdict.status === 'unavailable' && (
                    <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{practiceVerdict.fullLabel}</span>
                </div>
                {practiceVerdict.detailText && (
                  <p className="text-[11px] font-mono text-slate-300">
                    {practiceVerdict.detailText}
                  </p>
                )}
                <div className="pt-1 border-t border-white/10 space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    व्याख्या / Explanation
                  </div>
                  <p className="text-slate-200 leading-relaxed">
                    {activeExplanationDisplay.explanationText}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
