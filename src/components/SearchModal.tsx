import React, { useEffect } from 'react';
import { Search, X, Play, AlertTriangle, RefreshCw, Eye } from 'lucide-react';
import { useQuiz } from '../context/QuizContext';
import { calculateTestTotalMarks } from '../lib/questionMarks';
import {
  getSafeTestDisplayMeta,
  PUBLIC_ASSESSMENTS_PERMISSION_MESSAGE,
  PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE,
  resolveOfficialExamStartState,
  sanitizeStudentFacingError,
  sortPublishedTestsReadyFirst
} from '../lib/studentMetrics';
import { filterEligibleCandidatePublishedTests } from '../lib/testEligibility';
import { DEMO_SCORE_NOTICE, isDemoTestRecord } from '../lib/demoMode';

export const SearchModal: React.FC = () => {
  const {
    isSearchOpen,
    setIsSearchOpen,
    searchQuery,
    setSearchQuery,
    tests,
    demoTests,
    isDemoMode,
    startTestInstructions,
    dataLoading,
    dataError,
    dataErrorType,
    retryLoadData,
    officialExamServerStatus,
    retryExamServerCheck,
    hasAttempted,
    setActiveSection
  } = useQuiz();

  useEffect(() => {
    if (!isSearchOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsSearchOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSearchOpen, setIsSearchOpen]);

  if (!isSearchOpen) return null;

  const q = searchQuery.trim().toLowerCase();
  const eligibleLiveTests = filterEligibleCandidatePublishedTests(tests);
  const liveLoading = dataLoading && eligibleLiveTests.length === 0;
  const liveErrorMessage =
    !dataLoading && Boolean(dataError) && eligibleLiveTests.length === 0
      ? dataErrorType === 'permission_or_auth'
        ? PUBLIC_ASSESSMENTS_PERMISSION_MESSAGE
        : sanitizeStudentFacingError(dataError, PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE)
      : null;
  const searchableTests = isDemoMode
    ? [...filterEligibleCandidatePublishedTests(demoTests, { allowDemo: true }), ...eligibleLiveTests]
    : eligibleLiveTests;
  const results = sortPublishedTestsReadyFirst(
    searchableTests.filter(t => {
      if (!q) return false;
      const meta = getSafeTestDisplayMeta(t);
      return (
        meta.title.toLowerCase().includes(q) ||
        meta.subject.toLowerCase().includes(q) ||
        meta.topic.toLowerCase().includes(q) ||
        meta.category.toLowerCase().includes(q)
      );
    })
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search tests and subjects"
      className="fixed inset-0 z-50 flex items-start justify-center p-4 sm:pt-20 bg-[#0B0F19]/80 backdrop-blur-md"
      onClick={() => setIsSearchOpen(false)}
    >
      <div
        className="w-full max-w-2xl bg-slate-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Bar */}
        <div className="p-4 border-b border-white/10 flex items-center gap-3">
          <Search className="w-5 h-5 text-[#FF8C32] shrink-0" />
          <input
            type="text"
            autoFocus
            aria-label="Search tests, subjects, or categories"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by test name, subject (Polity, Science, History), or category..."
            className="w-full bg-transparent text-white placeholder-slate-400 text-sm outline-none"
          />
          <button
            type="button"
            onClick={() => setIsSearchOpen(false)}
            aria-label="Close search"
            className="p-1 text-slate-400 hover:text-white rounded-lg transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {officialExamServerStatus === 'unavailable' && !isDemoMode && (
          <div
            role="status"
            aria-label="Official Exam Service Status"
            className="mx-4 mt-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                आधिकारिक परीक्षा सर्वर ऑफ़लाइन है • अभ्यास केंद्र सक्रिय है (Official exam server offline • Practice Hub active)
              </span>
            </div>
            <button
              type="button"
              onClick={async () => {
                await retryExamServerCheck();
              }}
              className="px-2.5 py-1 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0 self-start sm:self-center"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry / पुनः प्रयास</span>
            </button>
          </div>
        )}

        {/* Results List */}
        <div className="p-4 max-h-[60vh] overflow-y-auto space-y-2">
          {searchQuery.trim() === '' ? (
            <div className="py-8 text-center text-xs text-slate-400 space-y-3">
              <p>
                Type keywords like <span className="text-[#FF8C32]">Polity</span>, <span className="text-[#FF8C32]">Science</span>, or <span className="text-[#FF8C32]">Daily</span> to search published assessments.
              </p>
              {liveLoading && !isDemoMode && (
                <p className="text-[11px] text-slate-400 animate-pulse">Loading available assessments…</p>
              )}
              {liveErrorMessage && !isDemoMode && (
                <div className="inline-flex flex-col items-center gap-2 p-3 rounded-xl bg-rose-950/20 border border-rose-500/30 text-rose-200 max-w-md mx-auto">
                  <span>{liveErrorMessage}</span>
                  <button
                    type="button"
                    onClick={retryLoadData}
                    className="px-3 py-1 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}
            </div>
          ) : liveLoading && results.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400 animate-pulse">
              Loading available assessments…
            </div>
          ) : liveErrorMessage && results.length === 0 && !isDemoMode ? (
            <div className="py-8 text-center text-xs text-rose-200 space-y-3">
              <div className="flex items-center justify-center gap-2 font-semibold text-rose-300">
                <AlertTriangle className="w-4 h-4" />
                <span>
                  {dataErrorType === 'permission_or_auth'
                    ? 'अनुमति आवश्यक • Permission / Sign-In Required'
                    : 'परीक्षा सेवा अनुपलब्ध • Assessments Temporarily Unavailable'}
                </span>
              </div>
              <p className="text-rose-200/80 max-w-md mx-auto">{liveErrorMessage}</p>
              <button
                type="button"
                onClick={retryLoadData}
                className="px-4 py-1.5 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry / पुनः प्रयास</span>
              </button>
            </div>
          ) : results.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400 space-y-2">
              <p>No matching published tests found for "{searchQuery}".</p>
              {liveErrorMessage && isDemoMode && (
                <p className="text-[11px] text-rose-300/90">
                  Live assessments are temporarily unavailable. Only preview Demo tests were searched.
                </p>
              )}
            </div>
          ) : (
            results.map((test) => {
              const isDemo = isDemoTestRecord(test);
              const attempted = !isDemo && hasAttempted(test.id);
              const meta = getSafeTestDisplayMeta(test);
              const { questionCount, hasQuestions } = meta;
              const startState = resolveOfficialExamStartState({
                isDemo,
                attempted,
                hasQuestions,
                serverStatus: officialExamServerStatus,
                hasPrivateAnswerKeys: test.hasPrivateAnswerKeys
              });

              return (
                <div
                  key={test.id}
                  className="p-3.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/5 hover:border-[#FF8C32]/30 transition flex items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 text-[10px]">
                      <span className="font-bold uppercase text-[#FF8C32] bg-[#FF8C32]/10 px-2 py-0.5 rounded">
                        {meta.category}
                      </span>
                      {isDemo && (
                        <span className="font-extrabold uppercase text-slate-950 bg-amber-400 px-1.5 py-0.5 rounded">
                          DEMO
                        </span>
                      )}
                      {attempted && (
                        <span className="font-extrabold uppercase text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded">
                          ATTEMPTED
                        </span>
                      )}
                      <span className="text-slate-400">{meta.subject}</span>
                    </div>
                    <h4 className="font-bold text-xs sm:text-sm text-white truncate">
                      {meta.title}
                    </h4>
                    {isDemo && (
                      <p className="text-[10px] text-amber-300 font-semibold">
                        {DEMO_SCORE_NOTICE}
                      </p>
                    )}
                    <div className="flex items-center gap-3 text-[11px] text-slate-400 font-mono">
                      <span>{questionCount} {questionCount === 1 ? 'Q' : 'Qs'}</span>
                      <span>•</span>
                      <span>{meta.durationLabel}</span>
                      <span>•</span>
                      <span className="text-[#FF8C32]">
                        {hasQuestions ? calculateTestTotalMarks(test.questions, test.maxMarks) : 0} Marks
                      </span>
                    </div>
                    {!attempted && !hasQuestions && (
                      <p className="text-[11px] text-amber-300/90">
                        Unavailable until questions are added.
                      </p>
                    )}
                    {!attempted && hasQuestions && !isDemo && test.hasPrivateAnswerKeys === false && (
                      <p className="text-[11px] text-amber-300/90">
                        Awaiting key migration.
                      </p>
                    )}
                    {!attempted && hasQuestions && !isDemo && test.hasPrivateAnswerKeys !== false && officialExamServerStatus === 'unavailable' && (
                      <p className="text-[11px] text-amber-300/90">
                        Official exam server offline • Practice Hub remains active.
                      </p>
                    )}
                  </div>

                  {attempted ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIsSearchOpen(false);
                        setActiveSection('student-performance');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold text-xs shrink-0 flex items-center gap-1 transition cursor-pointer"
                      title="Review Attempt Result"
                    >
                      <Eye className="w-3.5 h-3.5 text-[#FF8C32]" />
                      <span>Scorecard</span>
                    </button>
                  ) : !startState.canStart ? (
                    <button
                      type="button"
                      disabled
                      aria-disabled="true"
                      title={
                        startState.reason === 'no_questions'
                          ? 'This assessment is unavailable until questions are added.'
                          : startState.reason === 'missing_keys'
                          ? 'This assessment is awaiting key migration.'
                          : startState.reason === 'server_checking'
                          ? 'Checking official examination server availability…'
                          : 'Official examination service is temporarily offline. Practice Hub remains available.'
                      }
                      className="px-3 py-1.5 rounded-lg bg-slate-800 border border-white/10 text-slate-400 font-semibold text-xs shrink-0 cursor-not-allowed"
                    >
                      {startState.buttonLabel}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setIsSearchOpen(false);
                        startTestInstructions(test);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shrink-0 flex items-center gap-1 transition cursor-pointer"
                    >
                      <Play className="w-3 h-3 fill-slate-950" />
                      <span>{startState.buttonLabel}</span>
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="p-3 bg-slate-950/70 border-t border-white/10 text-center text-[11px] text-slate-400">
          Press <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">Esc</kbd> to exit search
        </div>
      </div>
    </div>
  );
};
