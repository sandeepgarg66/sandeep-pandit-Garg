import React, { useState, useMemo, useEffect } from 'react';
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

function hasAuthoritativeAnswerKey(q: Partial<Question>): q is Question {
  return q.correctAnswer === 'A' || q.correctAnswer === 'B' || q.correctAnswer === 'C' || q.correctAnswer === 'D';
}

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
    retryLoadData
  } = useQuiz();
  const [selectedPracticeMode, setSelectedPracticeMode] = useState<string>('Subject-wise Practice');
  const [selectedSubject, setSelectedSubject] = useState<string>('All');
  const [selectedTopic, setSelectedTopic] = useState<string>('All');
  const [shuffleSeed, setShuffleSeed] = useState<number>(0);
  const [activePracticeQuestion, setActivePracticeQuestion] = useState<Question | null>(null);
  const [selectedPracticeAnswer, setSelectedPracticeAnswer] = useState<string | null>(null);
  const [showExplanation, setShowExplanation] = useState<boolean>(false);
  const [reviewedTestsById, setReviewedTestsById] = useState<Record<string, Test>>({});

  useEffect(() => {
    let active = true;
    const attemptTestIds = Array.from(new Set(completedAttempts.map(a => a.testId).filter(Boolean)));
    const missingIds = attemptTestIds.filter(id => !reviewedTestsById[id]);
    if (missingIds.length === 0) return;

    Promise.allSettled(missingIds.map(id => fetchOfficialExamReviewViaApi(id))).then(results => {
      if (!active) return;
      const updates: Record<string, Test> = {};
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled' && res.value?.test) {
          updates[missingIds[idx]] = res.value.test;
        }
      });
      if (Object.keys(updates).length > 0) {
        setReviewedTestsById(prev => ({ ...prev, ...updates }));
      }
    });

    return () => {
      active = false;
    };
  }, [completedAttempts]);

  useEffect(() => {
    if (!activePracticeQuestion) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActivePracticeQuestion(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePracticeQuestion]);

  const publishedTests = useMemo(
    () => filterEligibleCandidatePublishedTests(tests),
    [tests]
  );

  // Practice pool NEVER exposes unattempted official answer keys:
  // sources are educator question bank, completed-attempt server reviews, bookmarks with keys, or preview Demo tests.
  const practicePool = useMemo(() => {
    const map = new Map<string, Question>();
    questions.forEach(q => {
      if (hasAuthoritativeAnswerKey(q)) map.set(q.id, q);
    });
    Object.values(reviewedTestsById).forEach(t => {
      t.questions.forEach(q => {
        if (!map.has(q.id) && hasAuthoritativeAnswerKey(q)) map.set(q.id, q);
      });
    });
    publishedTests.forEach(t => {
      t.questions.forEach(q => {
        if (!map.has(q.id) && hasAuthoritativeAnswerKey(q)) map.set(q.id, q);
      });
    });
    if (isDemoMode) {
      demoTests.forEach(t => {
        t.questions.forEach(q => {
          if (!map.has(q.id) && hasAuthoritativeAnswerKey(q)) map.set(q.id, q);
        });
      });
    }
    return Array.from(map.values()).filter(q => isStudentFacingQuestionTextUsable(q.statement));
  }, [questions, reviewedTestsById, publishedTests, isDemoMode, demoTests]);

  const pyqQuestions = useMemo(() => {
    const map = new Map<string, Question>();
    [...Object.values(reviewedTestsById), ...publishedTests, ...(isDemoMode ? demoTests : [])]
      .filter(t => t.category === 'PYQ Test')
      .forEach(t =>
        t.questions.forEach(q => {
          if (hasAuthoritativeAnswerKey(q)) map.set(q.id, q);
        })
      );
    return Array.from(map.values()).filter(q => isStudentFacingQuestionTextUsable(q.statement));
  }, [reviewedTestsById, publishedTests, isDemoMode, demoTests]);

  const wrongQuestions = useMemo(() => {
    const wrongIds = new Set<string>();
    completedAttempts.forEach(attempt => {
      const test = reviewedTestsById[attempt.testId] || tests.find(t => t.id === attempt.testId);
      if (!test) return;
      test.questions.forEach(q => {
        if (!hasAuthoritativeAnswerKey(q)) return;
        const chosen = attempt.answers[q.id];
        if (chosen && chosen !== 'E' && chosen !== q.correctAnswer) {
          wrongIds.add(q.id);
        }
      });
    });
    return practicePool.filter(q => wrongIds.has(q.id));
  }, [completedAttempts, reviewedTestsById, tests, practicePool]);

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
      desc: 'Filter practice questions by subject from the published question pool.',
      icon: BookOpen,
      count: `${practicePool.length} Questions`
    },
    {
      title: 'Topic-wise Practice',
      desc: 'Target specific topics from live published curriculum modules.',
      icon: Layers,
      count: `${topicCount} Topics`
    },
    {
      title: 'Random Questions Drill',
      desc: 'Shuffle available practice questions across categories for mixed revision.',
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
      count: `${bookmarks.filter(b => isStudentFacingQuestionTextUsable(b.question.statement)).length} Saved`
    }
  ];

  const displayedPracticeQuestions = useMemo(() => {
    if (selectedPracticeMode === 'Bookmarked Questions') {
      return bookmarks
        .map(b => b.question)
        .filter(q => isStudentFacingQuestionTextUsable(q.statement) && hasAuthoritativeAnswerKey(q));
    }
    if (selectedPracticeMode === 'Wrong Questions Revision') {
      return wrongQuestions;
    }
    if (selectedPracticeMode === 'PYQ Practice') {
      return pyqQuestions;
    }
    if (selectedPracticeMode === 'Subject-wise Practice') {
      return selectedSubject === 'All'
        ? practicePool
        : practicePool.filter(q => q.subject?.trim() === selectedSubject);
    }
    if (selectedPracticeMode === 'Topic-wise Practice') {
      return selectedTopic === 'All'
        ? practicePool
        : practicePool.filter(q => q.topic?.trim() === selectedTopic);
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
  }, [selectedPracticeMode, bookmarks, wrongQuestions, pyqQuestions, practicePool, selectedSubject, selectedTopic, shuffleSeed]);

  const handleStartDrill = (q: Question) => {
    setActivePracticeQuestion(q);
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
          <span><strong>Official Examination Rule:</strong> Private practice drills allow unlimited instant re-attempts and reveal explanations immediately. Practice scores do NOT contribute to Global Leaderboard standings.</span>
        </div>
      </div>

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
                    selectedSubject === sub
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
                    selectedTopic === top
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
      {activePracticeQuestion && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Practice question drill"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B0F19]/80 backdrop-blur-md"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActivePracticeQuestion(null);
          }}
        >
          <div className="w-full max-w-2xl bg-slate-900 border border-white/10 rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl animate-in zoom-in-95 duration-150 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-[#FF8C32]">{activePracticeQuestion.subject}</span>
                <span className="text-slate-500">•</span>
                <span className="text-slate-400">{activePracticeQuestion.topic}</span>
                <span className="text-slate-500">•</span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px] font-bold">
                  {formatMarksBadge(activePracticeQuestion.marks)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActivePracticeQuestion(null)}
                className="text-slate-400 hover:text-white text-xs font-semibold cursor-pointer rounded px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
              >
                Close Drill ✕
              </button>
            </div>

            <div className="space-y-2">
              <h4 className="font-heading text-base sm:text-lg font-bold text-white">
                {activePracticeQuestion.statement}
              </h4>
              {activePracticeQuestion.statementHindi && (
                <p className="text-xs text-slate-400 italic">
                  {activePracticeQuestion.statementHindi}
                </p>
              )}
            </div>

            {/* 4 Factual Options (A–D) for Practice */}
            <div className="space-y-2.5">
              {(['A', 'B', 'C', 'D'] as const).map((optKey) => {
                const optText = activePracticeQuestion.options[optKey];
                const isSelected = selectedPracticeAnswer === optKey;
                const isCorrect = optKey === activePracticeQuestion.correctAnswer;
                const showValidation = showExplanation;

                let optClass = 'border-white/10 bg-white/5 hover:border-white/20 text-slate-200';
                if (showValidation) {
                  if (isCorrect) {
                    optClass = 'border-emerald-500 bg-emerald-500/10 text-emerald-200 font-bold';
                  } else if (isSelected) {
                    optClass = 'border-rose-500 bg-rose-500/10 text-rose-200';
                  }
                } else if (isSelected) {
                  optClass = 'border-[#FF8C32] bg-[#FF8C32]/10 text-white font-semibold';
                }

                return (
                  <button
                    key={optKey}
                    onClick={() => {
                      if (!showExplanation) {
                        setSelectedPracticeAnswer(optKey);
                      }
                    }}
                    className={`w-full p-3.5 rounded-xl border text-left text-xs sm:text-sm flex items-center justify-between transition cursor-pointer ${optClass}`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-6 h-6 rounded-full border border-white/20 font-mono text-xs font-bold flex items-center justify-center">
                        {optKey}
                      </span>
                      <span>{optText}</span>
                    </div>
                    {showValidation && isCorrect && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                    {showValidation && isSelected && !isCorrect && <XCircle className="w-4 h-4 text-rose-400" />}
                  </button>
                );
              })}
            </div>

            {/* Action Bar */}
            <div className="pt-2 flex items-center justify-between">
              <button
                onClick={() => setShowExplanation(true)}
                disabled={!selectedPracticeAnswer}
                className="px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 disabled:opacity-40 text-slate-950 font-bold text-xs transition cursor-pointer"
              >
                Check Answer & Explanation
              </button>

              <button
                onClick={() => toggleBookmark(activePracticeQuestion)}
                className="text-xs text-slate-400 hover:text-[#FF8C32] flex items-center gap-1 font-semibold"
              >
                <Bookmark className="w-4 h-4" />
                <span>{isBookmarked(activePracticeQuestion.id) ? 'Saved' : 'Bookmark'}</span>
              </button>
            </div>

            {/* In-depth Explanation Drawer */}
            {showExplanation && (
              <div className="p-4 rounded-xl bg-slate-950 border border-emerald-500/30 text-xs space-y-1.5 animate-in fade-in duration-200">
                <div className="flex items-center gap-1 text-emerald-400 font-bold uppercase tracking-wider text-[11px]">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Answer Explanation:</span>
                </div>
                <p className="text-slate-300 leading-relaxed">
                  {activePracticeQuestion.explanation}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
