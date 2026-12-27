import React, { useState, useMemo } from 'react';
import {
  Clock,
  HelpCircle,
  CheckCircle2,
  ShieldAlert,
  ArrowRight,
  Play,
  Eye,
  Search,
  Filter,
  Calendar,
  Layers,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  Sparkles,
  RefreshCw,
  AlertTriangle,
  Trophy
} from 'lucide-react';
import { useQuiz } from '../context/QuizContext';
import { Test, TestCategory } from '../types/quiz';
import {
  calculateTestTotalMarks,
  DEFAULT_QUESTION_MARKS,
  summarizeTestMarkingScheme
} from '../lib/questionMarks';
import {
  getSafeTestDisplayMeta,
  resolveAssessmentCatalogState,
  resolveOfficialExamStartState,
  sortPublishedTestsReadyFirst
} from '../lib/studentMetrics';
import { filterEligibleCandidatePublishedTests } from '../lib/testEligibility';
import { DEMO_SCORE_NOTICE, isDemoTestRecord } from '../lib/demoMode';

interface NewTestsSectionProps {
  limit?: number;
  showFilters?: boolean;
}

export const NewTestsSection: React.FC<NewTestsSectionProps> = ({ limit, showFilters = true }) => {
  const {
    tests,
    demoModeAvailable,
    isDemoMode,
    setIsDemoMode,
    demoTests,
    startTestInstructions,
    hasAttempted,
    setActiveSection,
    openTestRank,
    selectedTestCategory,
    setSelectedTestCategory,
    getAttemptForTest,
    dataLoading,
    dataError,
    dataErrorType,
    isCatalogFromCache,
    officialExamServerStatus,
    retryExamServerCheck,
    retryLoadData,
    openAuthModal,
    firebaseUser
  } = useQuiz();

  const [searchKeyword, setSearchKeyword] = useState<string>('');
  const selectedCategory = showFilters ? selectedTestCategory : 'All';
  const setSelectedCategory = setSelectedTestCategory;
  const [selectedSubject, setSelectedSubject] = useState<string>('All');
  const [availabilityFilter, setAvailabilityFilter] = useState<'All' | 'Available' | 'Attempted'>('All');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const itemsPerPage = limit || 6;

  const categories = [
    'All',
    'Daily Test',
    'Weekly Test',
    'Mock Test',
    'PYQ Test',
    'Chapter Test',
    'Subject-wise Test'
  ];

  const eligibleLiveTests = useMemo(
    () => filterEligibleCandidatePublishedTests(tests),
    [tests]
  );

  const eligibleDemoTests = useMemo(
    () => (isDemoMode ? filterEligibleCandidatePublishedTests(demoTests, { allowDemo: true }) : []),
    [isDemoMode, demoTests]
  );

  const catalogTests = useMemo(
    () => (isDemoMode ? [...eligibleDemoTests, ...eligibleLiveTests] : eligibleLiveTests),
    [isDemoMode, eligibleDemoTests, eligibleLiveTests]
  );

  const subjects = useMemo(() => {
    const set = new Set<string>();
    catalogTests.forEach((t) => {
      const cleanSub = typeof t.subject === 'string' ? t.subject.trim() : '';
      if (cleanSub) set.add(cleanSub);
    });
    return ['All', ...Array.from(set)];
  }, [catalogTests]);

  const filteredTests = useMemo(() => {
    const matched = catalogTests.filter((test) => {
      const meta = getSafeTestDisplayMeta(test);

      // Category filter
      if (selectedCategory !== 'All' && meta.category !== selectedCategory) return false;

      // Subject filter
      if (selectedSubject !== 'All' && meta.subject !== selectedSubject) return false;

      // Search keyword
      const kw = searchKeyword.trim().toLowerCase();
      if (
        kw &&
        !meta.title.toLowerCase().includes(kw) &&
        !meta.topic.toLowerCase().includes(kw) &&
        !meta.subject.toLowerCase().includes(kw)
      ) {
        return false;
      }

      // Availability filter
      const attempted = !isDemoTestRecord(test) && hasAttempted(test.id);
      if (availabilityFilter === 'Attempted' && !attempted) return false;
      if (availabilityFilter === 'Available' && (attempted || !meta.hasQuestions)) return false;

      return true;
    });

    return sortPublishedTestsReadyFirst(matched);
  }, [catalogTests, selectedCategory, selectedSubject, searchKeyword, availabilityFilter, hasAttempted]);

  const totalPages = Math.max(1, Math.ceil(filteredTests.length / itemsPerPage));
  const effectivePage = Math.min(currentPage, totalPages);
  const startIndex = (effectivePage - 1) * itemsPerPage;
  const displayTests = filteredTests.slice(startIndex, startIndex + itemsPerPage);
  const hasActiveFilters = Boolean(
    searchKeyword.trim() ||
      selectedCategory !== 'All' ||
      selectedSubject !== 'All' ||
      availabilityFilter !== 'All'
  );
  const catalogState = resolveAssessmentCatalogState({
    dataLoading,
    dataError,
    dataErrorType,
    rawLiveTestsCount: eligibleLiveTests.length,
    readyLiveTestsCount: eligibleLiveTests.length,
    displayedTestsCount: displayTests.length,
    hasActiveFilters,
    isDemoMode,
    demoTestsCount: eligibleDemoTests.length,
    isFromCache: isCatalogFromCache
  });

  return (
    <section className="py-10 sm:py-14 bg-[#111827]/40 border-t border-white/5 w-full max-w-full min-w-0 overflow-x-clip">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 space-y-6 sm:space-y-8 w-full min-w-0">
        {/* Section Heading & Action Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#FF8C32]" />
              <span>
                {isCatalogFromCache ? 'Offline Cached Snapshot' : 'Live Examination Portal'}
              </span>
            </div>
            <h2 className="font-heading text-xl sm:text-3xl font-extrabold text-white">
              Available & Published Assessments
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Timed assessments with 5-Option OMR rules and automated score evaluation.
            </p>
          </div>

          {limit && (
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('All');
                setActiveSection('student-new-tests');
              }}
              className="px-3.5 sm:px-4 py-2 rounded-xl text-xs font-semibold glass-card text-slate-300 hover:text-white transition flex items-center gap-1.5 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
            >
              <span>Explore All Assessments ({catalogState.summaryCountLabel})</span>
              <ArrowRight className="w-3.5 h-3.5 text-[#FF8C32]" />
            </button>
          )}
        </div>

        {/* Offline Cached Data Banner */}
        {isCatalogFromCache && (
          <div
            role="status"
            aria-label="Offline Cached Snapshot Notice"
            className="p-3.5 sm:p-4 rounded-2xl border border-amber-400/35 bg-amber-500/10 text-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="space-y-0.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 font-extrabold text-[10px] uppercase tracking-wider">
                  CACHED SNAPSHOT
                </span>
                <span className="font-semibold text-white">
                  Showing your previously cached published assessments because live sync is currently unavailable.
                </span>
              </div>
              <p className="text-[11px] text-amber-200/80">
                New tests or updates made since your last connection will appear once live connection is restored.
              </p>
            </div>
            <button
              type="button"
              onClick={retryLoadData}
              className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs transition inline-flex items-center gap-1.5 cursor-pointer shrink-0 self-start sm:self-center"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Live Sync</span>
            </button>
          </div>
        )}

        {/* Official Examination Server Unavailable Banner (distinct from 0 tests; Practice Hub remains open) */}
        {officialExamServerStatus === 'unavailable' && catalogState.status !== 'error' && (
          <div
            role="status"
            aria-label="Official Examination Service Status"
            className="p-4 sm:p-5 rounded-2xl border border-amber-500/35 bg-amber-950/20 text-amber-100 flex flex-col xl:flex-row xl:items-center justify-between gap-3.5 min-w-0"
          >
            <div className="space-y-1 text-xs min-w-0 flex-1">
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span className="font-bold text-white break-words">
                  आधिकारिक परीक्षा सेवा अस्थायी रूप से अनुपलब्ध है / Official Examination Service Unavailable
                </span>
              </div>
              <p className="text-[11px] text-amber-100/90 leading-relaxed break-words">
                आधिकारिक परीक्षा शुरू करना और स्कोरिंग अभी अस्थायी रूप से बंद है। आप तब तक अभ्यास केंद्र (Practice Hub) में प्रश्न हल कर सकते हैं और पुराने स्कोरकार्ड देख सकते हैं।
              </p>
              <p className="text-[11px] text-amber-200/75 break-words">
                Official test start &amp; grading are temporarily offline. Practice Hub drills and past scorecards remain usable.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void retryExamServerCheck()}
                className="px-3.5 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs transition inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>पुनः जांचें / Retry</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveSection('student-practice')}
                className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/15 transition inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5 text-[#FF8C32]" />
                <span>Practice Hub</span>
              </button>
            </div>
          </div>
        )}

        {/* Local-dev-only DEMO MODE Banner */}
        {demoModeAvailable && (
          <div
            role="region"
            aria-label="Local Dev Demo Mode Notice"
            className={`p-3.5 sm:p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              isDemoMode
                ? 'bg-amber-500/10 border-amber-400/40 text-amber-100'
                : 'bg-slate-900/80 border-white/10 text-slate-300'
            }`}
          >
            <div className="space-y-0.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-extrabold text-[10px] uppercase tracking-wider">
                  LOCAL DEMO
                </span>
                <span className="font-bold text-white">
                  {isDemoMode
                    ? DEMO_SCORE_NOTICE
                    : 'Local Dev Demo Mode is OFF — viewing official live assessments only.'}
                </span>
              </div>
              {isDemoMode && (
                <p className="text-[11px] text-amber-200/80">
                  Local-dev practice packs (6 categories, 5 MCQs each, 8 min). No Firestore, profile, or leaderboard records are modified.
                </p>
              )}
              {isDemoMode && catalogState.liveStatus === 'error' && (
                <div className="pt-1 flex flex-wrap items-center gap-2 text-[11px] text-rose-200">
                  <span>Live assessments are temporarily unavailable. Local Demo tests remain ready below.</span>
                  <button
                    type="button"
                    onClick={retryLoadData}
                    className="underline font-semibold text-amber-300 hover:text-amber-200 cursor-pointer"
                  >
                    Retry live catalog
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setIsDemoMode(prev => !prev)}
              className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs transition cursor-pointer shrink-0 self-start sm:self-center"
            >
              {isDemoMode ? 'Disable Local Demo' : 'Enable Local Demo'}
            </button>
          </div>
        )}

        {/* Search & Multi-Filter Controls */}
        {showFilters && (
          <div className="glass-panel p-4 sm:p-5 rounded-2xl border border-white/10 space-y-4 w-full min-w-0">
            <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-12 gap-3 w-full min-w-0">
              {/* Search Bar */}
              <div className="lg:col-span-2 xl:col-span-5 relative w-full min-w-0">
                <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchKeyword}
                  onChange={(e) => {
                    setSearchKeyword(e.target.value);
                    setCurrentPage(1);
                  }}
                  placeholder="Search by test name, topic, or subject..."
                  className="w-full min-w-0 pl-10 pr-4 py-2.5 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-[#FF8C32] transition min-h-[40px]"
                />
              </div>

              {/* Subject Selector */}
              <div className="lg:col-span-1 xl:col-span-3 w-full min-w-0">
                <select
                  aria-label="Filter tests by subject"
                  value={selectedSubject}
                  onChange={(e) => {
                    setSelectedSubject(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full min-w-0 px-3 py-2.5 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-[#FF8C32] transition min-h-[40px]"
                >
                  <option value="All">All Subjects ({subjects.length - 1})</option>
                  {subjects
                    .filter((s) => s !== 'All')
                    .map((sub) => (
                      <option key={sub} value={sub}>
                        {sub}
                      </option>
                    ))}
                </select>
              </div>

              {/* Availability Filter (stacked full-width on mobile/tablet to prevent button overlap) */}
              <div
                role="group"
                aria-label="Filter tests by availability"
                className="lg:col-span-1 xl:col-span-4 grid grid-cols-3 gap-1 bg-slate-900 p-1 rounded-xl border border-white/10 text-xs w-full min-w-0"
              >
                {(['All', 'Available', 'Attempted'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={availabilityFilter === mode}
                    onClick={() => {
                      setAvailabilityFilter(mode);
                      setCurrentPage(1);
                    }}
                    className={`min-w-0 px-1.5 sm:px-2.5 py-1.5 text-center rounded-lg font-medium transition cursor-pointer text-[11px] sm:text-xs whitespace-nowrap min-h-[34px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${
                      availabilityFilter === mode
                        ? 'bg-[#FF8C32] text-slate-950 font-bold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            {/* Test Category Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-2 scrollbar-none pt-1 border-t border-white/5 w-full max-w-full min-w-0">
              <span className="text-[11px] text-slate-400 font-semibold uppercase tracking-wider shrink-0 mr-1">
                Category:
              </span>
              {categories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => {
                    setSelectedCategory(cat);
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer shrink-0 ${
                    selectedCategory === cat
                      ? 'bg-[#FF8C32] text-slate-950 font-bold shadow-md'
                      : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Loading, Error, Empty, or Tests Cards Grid */}
        {catalogState.status === 'loading' ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-6 w-full min-w-0" aria-label="Loading assessments">
            {[1, 2, 3].map(idx => (
              <div
                key={idx}
                className="glass-card rounded-2xl p-6 border border-white/10 space-y-4 animate-pulse"
              >
                <div className="h-4 w-24 rounded bg-white/10" />
                <div className="h-6 w-3/4 rounded bg-white/10" />
                <div className="h-12 w-full rounded bg-white/5" />
                <div className="grid grid-cols-2 gap-2">
                  <div className="h-10 rounded bg-white/5" />
                  <div className="h-10 rounded bg-white/5" />
                </div>
              </div>
            ))}
          </div>
        ) : catalogState.status === 'error' ? (
          <div
            role="alert"
            className={`glass-panel p-8 sm:p-12 text-center rounded-3xl space-y-4 max-w-xl mx-auto w-full my-4 border ${
              catalogState.errorKind === 'permission_or_auth'
                ? 'border-amber-500/35 bg-amber-950/10'
                : 'border-rose-500/30 bg-rose-950/10'
            }`}
          >
            <div
              className={`w-14 h-14 rounded-2xl flex items-center justify-center mx-auto border ${
                catalogState.errorKind === 'permission_or_auth'
                  ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                  : 'bg-rose-500/15 border-rose-500/30 text-rose-400'
              }`}
            >
              {catalogState.errorKind === 'permission_or_auth' ? (
                <ShieldAlert className="w-7 h-7" />
              ) : (
                <AlertTriangle className="w-7 h-7" />
              )}
            </div>
            <div className="space-y-1.5">
              <h3 className="font-heading font-bold text-base sm:text-lg text-white">
                {catalogState.bilingualGuidance?.titleHi}
                <span className="block text-sm text-slate-300 font-semibold mt-0.5">
                  {catalogState.bilingualGuidance?.titleEn}
                </span>
              </h3>
              <p className="text-xs text-slate-200/90 leading-relaxed max-w-md mx-auto">
                {catalogState.bilingualGuidance?.detailHi}
              </p>
              <p className="text-[11px] text-slate-400 leading-relaxed max-w-md mx-auto">
                {catalogState.bilingualGuidance?.detailEn}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              {catalogState.errorKind === 'permission_or_auth' && !firebaseUser && (
                <button
                  type="button"
                  onClick={() => openAuthModal('login')}
                  className="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs border border-white/15 transition cursor-pointer"
                >
                  साइन इन करें / Sign In
                </button>
              )}
              <button
                type="button"
                onClick={retryLoadData}
                className="px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow transition inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>पुनः प्रयास करें / Retry Loading</span>
              </button>
            </div>
          </div>
        ) : catalogState.status === 'filtered_empty' || catalogState.status === 'empty' ? (
          <div className="glass-panel p-8 sm:p-12 text-center rounded-3xl border border-white/10 space-y-4 max-w-xl mx-auto w-full my-4">
            <div className="w-14 h-14 rounded-2xl bg-[#FF8C32]/10 border border-[#FF8C32]/20 text-[#FF8C32] flex items-center justify-center mx-auto shadow-inner">
              <BookOpen className="w-7 h-7 opacity-80" />
            </div>
            <div className="space-y-1.5">
              <h3 className="font-heading font-bold text-base sm:text-lg text-white">
                {catalogState.bilingualGuidance?.titleHi}
                <span className="block text-sm text-slate-300 font-semibold mt-0.5">
                  {catalogState.bilingualGuidance?.titleEn}
                </span>
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed max-w-md mx-auto">
                {catalogState.bilingualGuidance?.detailHi}
              </p>
              <p className="text-[11px] text-slate-400 leading-relaxed max-w-md mx-auto">
                {catalogState.bilingualGuidance?.detailEn}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {catalogState.status === 'filtered_empty' ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchKeyword('');
                    setSelectedCategory('All');
                    setSelectedSubject('All');
                    setAvailabilityFilter('All');
                  }}
                  className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 text-xs font-bold transition cursor-pointer"
                >
                  सभी फ़िल्टर रीसेट करें / Reset All Filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={retryLoadData}
                  className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>रीफ़्रेश करें / Refresh Catalog</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-6 w-full min-w-0">
            {displayTests.map((test) => {
              const isDemo = isDemoTestRecord(test);
              const attempted = !isDemo && hasAttempted(test.id);
              const pastAttempt = !isDemo ? getAttemptForTest(test.id) : undefined;
              const meta = getSafeTestDisplayMeta(test);
              const { questionCount, hasQuestions } = meta;
              const displayMaxMarks = hasQuestions
                ? calculateTestTotalMarks(test.questions, test.maxMarks)
                : 0;
              const markingScheme = summarizeTestMarkingScheme(
                test.questions,
                test.marksPerCorrect || DEFAULT_QUESTION_MARKS
              );

              return (
                <div
                  key={test.id}
                  className={`glass-card rounded-2xl p-4 sm:p-6 flex flex-col justify-between transition group relative overflow-hidden min-w-0 ${
                    isDemo
                      ? 'border-amber-400/35 hover:border-amber-400/70'
                      : 'hover:border-[#FF8C32]/40'
                  }`}
                >
                {/* Status indicator bar */}
                <div
                  className={`absolute top-0 left-0 right-0 h-1 ${
                    isDemo
                      ? 'bg-gradient-to-r from-amber-400 to-[#FF8C32]'
                      : attempted
                      ? 'bg-emerald-500'
                      : hasQuestions
                      ? 'bg-gradient-to-r from-orange-500 to-[#FF8C32]'
                      : 'bg-slate-600'
                  }`}
                />

                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#FF8C32] bg-[#FF8C32]/10 px-2.5 py-0.5 rounded-md border border-[#FF8C32]/20">
                        {meta.category}
                      </span>
                      {isDemo && (
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-950 bg-amber-400 px-2 py-0.5 rounded-md">
                          DEMO
                        </span>
                      )}
                    </div>

                    {attempted ? (
                      <span className="text-[11px] font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Attempted</span>
                      </span>
                    ) : !hasQuestions ? (
                      <span className="text-[11px] font-bold text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20 font-mono">
                        0 Questions • Pending
                      </span>
                    ) : (
                      <span className="text-xs text-slate-400 font-mono">
                        {questionCount} {questionCount === 1 ? 'Question' : 'Questions'}
                      </span>
                    )}
                  </div>

                  <div className="min-w-0">
                    <h3 className="font-heading text-base sm:text-lg font-bold text-white group-hover:text-[#FF8C32] transition break-words line-clamp-2">
                      {meta.title}
                    </h3>
                    {isDemo ? (
                      <p className="text-[11px] text-amber-300 font-semibold mt-1">
                        {DEMO_SCORE_NOTICE}
                      </p>
                    ) : (
                      meta.description && (
                        <p className="text-xs text-slate-400 mt-1 line-clamp-2 leading-relaxed">
                          {meta.description}
                        </p>
                      )
                    )}
                  </div>

                  {/* Metadata Specification Grid */}
                  <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                    <div className="p-2 rounded-lg bg-white/5 border border-white/5 space-y-0.5">
                      <span className="text-[10px] text-slate-400 uppercase block font-semibold">Subject</span>
                      <span className="font-medium text-slate-200 truncate block" title={meta.subject}>
                        {meta.subject}
                      </span>
                    </div>

                    <div className="p-2 rounded-lg bg-white/5 border border-white/5 space-y-0.5">
                      <span className="text-[10px] text-slate-400 uppercase block font-semibold">Topic</span>
                      <span className="font-medium text-slate-300 truncate block" title={meta.topic}>
                        {meta.topic}
                      </span>
                    </div>

                    <div className="p-2 rounded-lg bg-white/5 border border-white/5 space-y-0.5">
                      <span className="text-[10px] text-slate-400 uppercase block font-semibold">Duration</span>
                      <span className="font-mono font-medium text-slate-200 block">
                        {meta.durationLabel}
                      </span>
                    </div>

                    <div className="p-2 rounded-lg bg-white/5 border border-white/5 space-y-0.5">
                      <span className="text-[10px] text-slate-400 uppercase block font-semibold">Max Marks</span>
                      <span className="font-mono font-medium text-[#FF8C32] block">
                        {hasQuestions ? (
                          <>
                            {displayMaxMarks} Marks (
                            {markingScheme.isUniform
                              ? `+${markingScheme.minMark}/Q`
                              : `+${markingScheme.minMark}–${markingScheme.maxMark}/Q`}
                            )
                          </>
                        ) : (
                          '0 Marks (Pending)'
                        )}
                      </span>
                    </div>

                    <div className="p-2 rounded-lg bg-white/5 border border-white/5 space-y-0.5 col-span-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[10px] text-slate-400 uppercase font-semibold">Negative Marking</span>
                        <span
                          className={`font-mono font-medium ${
                            meta.hasNegativePenalty ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                        >
                          {meta.hasNegativePenalty
                            ? `-${meta.negativeMarksAmount} per wrong`
                            : 'None (0 penalty)'}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500 block">
                        Option E (अनुत्तरित) available for zero risk
                      </span>
                    </div>
                  </div>
                </div>

                {/* Footer Action Card Area */}
                <div className="pt-4 mt-4 border-t border-white/10 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2.5 min-w-0">
                    <div className="text-[11px] text-slate-400 min-w-0 flex-1 break-words">
                      Faculty: <span className="text-slate-300 font-semibold">{meta.faculty}</span>
                    </div>

                    {(() => {
                      const startState = resolveOfficialExamStartState({
                        isDemo,
                        attempted,
                        hasQuestions,
                        serverStatus: officialExamServerStatus,
                        hasPrivateAnswerKeys: test.hasPrivateAnswerKeys
                      });

                      if (attempted) {
                        return (
                          <div className="flex flex-col items-stretch sm:items-end gap-2 shrink-0 w-full sm:w-auto">
                            <div className="flex items-center justify-between sm:justify-end gap-2">
                              <div className="text-left sm:text-right">
                                <span className="text-[10px] text-slate-400 block">Your Score</span>
                                <span className="text-xs font-mono font-bold text-emerald-400">
                                  {pastAttempt?.obtainedMarks} / {pastAttempt?.maxMarks ?? displayMaxMarks}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setActiveSection('student-performance')}
                                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold text-xs transition flex items-center gap-1 cursor-pointer min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
                                title="Review Attempt Result"
                              >
                                <Eye className="w-3.5 h-3.5 text-[#FF8C32]" />
                                <span>Scorecard</span>
                              </button>
                            </div>
                          </div>
                        );
                      }

                      if (!startState.canStart) {
                        return (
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
                            className="px-4 py-2 rounded-xl bg-slate-800/80 border border-white/10 text-slate-400 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-not-allowed w-full sm:w-auto"
                          >
                            <span>{startState.buttonLabel}</span>
                          </button>
                        );
                      }

                      return (
                        <button
                          type="button"
                          onClick={() => startTestInstructions(test)}
                          className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:from-[#FF8C32] hover:to-amber-400 text-slate-950 font-bold text-xs shadow-md transition flex items-center justify-center gap-1.5 cursor-pointer w-full sm:w-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
                        >
                          <Play className="w-3.5 h-3.5 fill-slate-950" />
                          <span>{startState.buttonLabel}</span>
                        </button>
                      );
                    })()}
                  </div>
                  {attempted && !isDemo && (
                    <button
                      type="button"
                      onClick={() => openTestRank(test.id, pastAttempt?.id)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#FF8C32]/12 hover:bg-[#FF8C32]/22 border border-[#FF8C32]/35 text-[#FF8C32] font-bold text-xs transition inline-flex items-center justify-center gap-1.5 cursor-pointer min-h-[38px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
                    >
                      <Trophy className="w-3.5 h-3.5 shrink-0" />
                      <span>View my test rank</span>
                    </button>
                  )}
                  {!attempted && !hasQuestions && (
                    <div className="text-[11px] text-amber-300/90 text-right">
                      Unavailable until questions are added.
                    </div>
                  )}
                  {!attempted && hasQuestions && !isDemo && officialExamServerStatus === 'unavailable' && (
                    <div className="text-[11px] text-amber-300/90 text-right">
                      Official exam server offline • Practice Hub remains active.
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        )}

        {/* Pagination Controls */}
        {showFilters && totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-white/10 pt-4 text-xs text-slate-400">
            <div>
              Showing {startIndex + 1}–{Math.min(startIndex + itemsPerPage, filteredTests.length)} of{' '}
              {filteredTests.length} tests
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Previous page"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={effectivePage === 1}
                className="p-2 rounded-lg bg-white/5 border border-white/10 hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-slate-300 transition cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              {Array.from({ length: totalPages }).map((_, i) => {
                const pageNum = i + 1;
                return (
                  <button
                    key={pageNum}
                    type="button"
                    aria-label={`Page ${pageNum}`}
                    onClick={() => setCurrentPage(pageNum)}
                    className={`w-8 h-8 rounded-lg font-mono text-xs font-bold transition cursor-pointer ${
                      effectivePage === pageNum
                        ? 'bg-[#FF8C32] text-slate-950 shadow-md'
                        : 'bg-white/5 border border-white/10 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    {pageNum}
                  </button>
                );
              })}

              <button
                type="button"
                aria-label="Next page"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={effectivePage === totalPages}
                className="p-2 rounded-lg bg-white/5 border border-white/10 hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-slate-300 transition cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
