import React, { useState, useEffect } from 'react';
import { Trophy, Flame, Award, ChevronUp, ChevronDown, Minus, Crown, RefreshCw, AlertTriangle } from 'lucide-react';
import { useQuiz } from '../context/QuizContext';
import { LeaderboardEntry } from '../types/quiz';
import {
  PUBLIC_LEADERBOARD_UNAVAILABLE_MESSAGE,
  sanitizeStudentFacingError
} from '../lib/studentMetrics';
import { SafeAvatar } from './Common/SafeAvatar';

interface LeaderboardSectionProps {
  embedded?: boolean;
}

export const LeaderboardSection: React.FC<LeaderboardSectionProps> = ({ embedded = false }) => {
  const {
    dailyLeaderboard,
    weeklyLeaderboard,
    monthlyLeaderboard,
    globalLeaderboard,
    leaderboardPeriodStatus,
    leaderboardPeriodError,
    leaderboardPeriodComplete,
    ensureLeaderboardPeriodLoaded,
    setActiveSection,
    studentProfile,
    dataLoading,
    dataError,
    dataErrorType,
    retryLoadData
  } = useQuiz();
  const [activeTab, setActiveTab] = useState<'daily' | 'weekly' | 'monthly' | 'global'>('global');

  useEffect(() => {
    void ensureLeaderboardPeriodLoaded(activeTab);
  }, [activeTab, ensureLeaderboardPeriodLoaded]);

  const currentList =
    activeTab === 'daily'
      ? dailyLeaderboard
      : activeTab === 'weekly'
      ? weeklyLeaderboard
      : activeTab === 'monthly'
      ? monthlyLeaderboard
      : globalLeaderboard;
  const activePeriodStatus = leaderboardPeriodStatus[activeTab];
  const activePeriodError = leaderboardPeriodError[activeTab];
  const isPeriodLoading = activePeriodStatus === 'loading' || (activePeriodStatus === 'idle' && dataLoading);
  const effectiveError = activePeriodError || (activeTab === 'global' ? dataError : null);

  const getRankBadgeStyle = (rank: number) => {
    switch (rank) {
      case 1:
        return 'border-amber-400 text-amber-300 bg-amber-500/20';
      case 2:
        return 'border-slate-300 text-slate-200 bg-slate-400/20';
      case 3:
        return 'border-amber-600 text-amber-500 bg-amber-700/20';
      default:
        return 'border-white/10 text-slate-400 bg-white/5';
    }
  };

  const getNinjaBadgeColor = (badge: LeaderboardEntry['badge']) => {
    switch (badge) {
      case 'Hokage':
        return 'bg-gradient-to-r from-red-600 to-orange-500 text-white font-bold';
      case 'ANBU':
        return 'bg-purple-900/80 text-purple-200 border border-purple-500/40';
      case 'Jonin':
        return 'bg-emerald-900/80 text-emerald-200 border border-emerald-500/40';
      case 'Chunin':
        return 'bg-blue-900/80 text-blue-200 border border-blue-500/40';
      case 'Genin':
        return 'bg-slate-800 text-slate-300 border border-white/10';
    }
  };

  return (
    <section
      className={`w-full max-w-full overflow-x-clip bg-[#0B0F19] ${
        embedded ? 'py-1 sm:py-2' : 'py-8 sm:py-14'
      }`}
    >
      <div className={embedded ? 'max-w-6xl w-full min-w-0' : 'max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 w-full min-w-0'}>
        <div className="flex flex-col xl:flex-row items-start xl:items-end justify-between gap-4 mb-6 sm:mb-8 min-w-0 w-full">
          <div className="min-w-0 w-full xl:flex-1">
            <div className="text-[11px] sm:text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1 flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 shrink-0" />
              <span>Competitive Rankings</span>
            </div>
            <h2 className="font-heading text-xl sm:text-2xl lg:text-3xl font-extrabold text-white break-words leading-tight">
              Shinobi Leaderboard Arena
            </h2>
            <p className="text-xs text-slate-400 mt-1 break-words leading-relaxed">
              Independent Top 10 rankings for Daily, Weekly (Mon start), Monthly (1st day) in <strong className="text-slate-200">Asia/Kolkata (IST)</strong>, and Global Lifetime totals. New periods start at zero without deleting historical scores. For your exact rank on every test you attempted, open <strong className="text-slate-200">My Previous Ranks</strong>.
            </p>
          </div>

          {/* Leaderboard Tabs (2x2 on narrow phones, 4-col on sm+, inline on xl+) */}
          <div
            role="tablist"
            aria-label="Leaderboard ranking period"
            className="grid grid-cols-2 sm:grid-cols-4 xl:flex bg-slate-900 p-1 rounded-xl border border-white/10 w-full xl:w-auto max-w-full xl:max-w-none shrink-0 gap-1 min-w-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'daily'}
              onClick={() => setActiveTab('daily')}
              className={`min-w-0 px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer text-center min-h-[38px] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${
                activeTab === 'daily'
                  ? 'bg-[#FF8C32] text-slate-950 font-bold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <span className="lg:hidden">Daily</span>
              <span className="hidden lg:inline">Daily Ranks</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'weekly'}
              onClick={() => setActiveTab('weekly')}
              className={`min-w-0 px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer text-center min-h-[38px] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${
                activeTab === 'weekly'
                  ? 'bg-[#FF8C32] text-slate-950 font-bold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <span className="lg:hidden">Weekly</span>
              <span className="hidden lg:inline">Weekly Ranks</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'monthly'}
              onClick={() => setActiveTab('monthly')}
              className={`min-w-0 px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer text-center min-h-[38px] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${
                activeTab === 'monthly'
                  ? 'bg-[#FF8C32] text-slate-950 font-bold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <span className="lg:hidden">Monthly</span>
              <span className="hidden lg:inline">Monthly Ranks</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'global'}
              onClick={() => setActiveTab('global')}
              className={`min-w-0 px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer text-center min-h-[38px] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${
                activeTab === 'global'
                  ? 'bg-[#FF8C32] text-slate-950 font-bold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <span className="lg:hidden">Lifetime</span>
              <span className="hidden lg:inline">Global Lifetime</span>
            </button>
          </div>
        </div>

        {/* Loading, Error, Empty, or Loaded Leaderboard Display */}
        {isPeriodLoading && currentList.length === 0 ? (
          <div className="glass-card p-10 rounded-3xl border border-white/10 space-y-4 animate-pulse">
            <div className="h-6 w-48 rounded bg-white/10" />
            <div className="h-24 w-full rounded-2xl bg-white/5" />
            <div className="h-24 w-full rounded-2xl bg-white/5" />
          </div>
        ) : (activePeriodStatus === 'error' || effectiveError) && currentList.length === 0 ? (
          <div className="glass-card p-10 rounded-3xl border border-rose-500/30 bg-rose-950/10 text-center max-w-xl mx-auto my-6 space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <div className="space-y-1.5">
              <h3 className="font-heading font-bold text-lg text-white">
                {dataErrorType === 'permission_or_auth'
                  ? 'अनुमति आवश्यक है / Sign-In Required'
                  : 'लीडरबोर्ड अभी लोड नहीं हो सका / Unable to load leaderboard'}
              </h3>
              <p className="text-xs text-rose-200/80 leading-relaxed max-w-md mx-auto">
                {dataErrorType === 'permission_or_auth'
                  ? 'रैंकिंग देखने के लिए कृपया पुनः साइन इन करें। (Please sign in again to view rankings.)'
                  : sanitizeStudentFacingError(effectiveError, PUBLIC_LEADERBOARD_UNAVAILABLE_MESSAGE)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (activeTab === 'global') {
                  retryLoadData();
                } else {
                  void ensureLeaderboardPeriodLoaded(activeTab, { forceRefresh: true });
                }
              }}
              className="px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow transition inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry / पुनः प्रयास करें</span>
            </button>
          </div>
        ) : currentList.length === 0 ? (
          <div className="glass-card p-12 sm:p-16 rounded-3xl border border-white/10 text-center max-w-xl mx-auto my-6 space-y-4">
            <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto shadow-inner">
              <Trophy className="w-8 h-8 opacity-80" />
            </div>
            <div className="space-y-1.5">
              <h3 className="font-heading font-bold text-lg text-white">
                अभी कोई रैंकिंग डेटा उपलब्ध नहीं है / No leaderboard data available yet
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed max-w-md mx-auto">
                {activeTab === 'global'
                  ? 'रैंकिंग केवल सबमिट की गई आधिकारिक परीक्षाओं से बनती है। Rankings are calculated dynamically from genuine candidate test submissions.'
                  : activeTab === 'monthly'
                  ? 'यह मासिक अवधि (IST माह की 1 तारीख से) शून्य से शुरू होती है; ऐतिहासिक अंक Global Lifetime में सुरक्षित रहते हैं। This monthly period (Asia/Kolkata, 1st day) starts at zero while lifetime totals remain preserved.'
                  : activeTab === 'weekly'
                  ? 'यह साप्ताहिक अवधि (IST सोमवार से) शून्य से शुरू होती है; ऐतिहासिक अंक Global Lifetime में सुरक्षित रहते हैं। This weekly period (Asia/Kolkata, Monday start) starts at zero while lifetime totals remain preserved.'
                  : 'यह दैनिक अवधि (IST मध्यरात्रि से) शून्य से शुरू होती है; ऐतिहासिक अंक Global Lifetime में सुरक्षित रहते हैं। This daily period (Asia/Kolkata, midnight) starts at zero while lifetime totals remain preserved.'}
              </p>
            </div>
          </div>
        ) : (
          <>
            {!leaderboardPeriodComplete[activeTab] && (
              <div
                role="status"
                className="mb-4 p-3 rounded-2xl border border-amber-500/30 bg-amber-950/20 text-xs text-amber-200 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                <span>
                  बहुत अधिक सक्रिय प्रविष्टियों के कारण यह सूची आंशिक है / Partial snapshot shown because this active period exceeded the free-tier scan limit.
                </span>
              </div>
            )}
            {/* Podium Top 3 Spotlight */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-8 min-w-0">
              {currentList.slice(0, 3).map((student, idx) => {
                const podiumOrder =
                  idx === 0
                    ? 'order-1 lg:order-2 lg:-translate-y-2'
                    : idx === 1
                    ? 'order-2 lg:order-1'
                    : 'order-3 lg:order-3';
                const isFirst = student.rank === 1;

                return (
                  <div
                    key={student.studentId}
                    className={`glass-card p-5 sm:p-6 rounded-2xl border flex flex-col items-center text-center relative overflow-hidden min-w-0 ${podiumOrder} ${
                      isFirst ? 'border-amber-400/50 shadow-lg shadow-amber-500/10' : 'border-white/10'
                    }`}
                  >
                    {isFirst && (
                      <div className="absolute top-3 right-3 text-amber-400">
                        <Crown className="w-5 h-5" />
                      </div>
                    )}

                    <div className="relative mb-3 flex justify-center">
                      <SafeAvatar
                        src={student.avatar}
                        alt={student.name}
                        className="w-16 h-16 rounded-full object-cover border-2 border-white/20"
                        fallbackClassName="w-16 h-16 rounded-full bg-[#FF8C32]/20 border-2 border-white/20 text-[#FF8C32] text-xl font-extrabold flex items-center justify-center select-none"
                      />
                      <span
                        className={`absolute -bottom-2 left-1/2 -translate-x-1/2 w-6 h-6 rounded-full border text-xs font-mono font-bold flex items-center justify-center ${getRankBadgeStyle(
                          student.rank
                        )}`}
                      >
                        #{student.rank}
                      </span>
                    </div>

                    <h3 className="font-heading font-bold text-base text-white mt-1 break-words w-full min-w-0">
                      {student.name}
                    </h3>
                    <span
                      className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full mt-1 ${getNinjaBadgeColor(
                        student.badge
                      )}`}
                    >
                      {student.badge}
                    </span>

                    <div className="mt-4 pt-3 border-t border-white/10 w-full grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <span className="text-[10px] text-slate-400 block">Total Points</span>
                        <span className="font-mono font-extrabold text-[#FF8C32] text-sm">
                          {student.points.toLocaleString()}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block">Accuracy</span>
                        <span className="font-mono font-bold text-emerald-400 text-sm">
                          {student.accuracy}%
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Full Table Ranks */}
            <div className="glass-panel rounded-2xl overflow-hidden border border-white/10">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="bg-slate-900/80 text-slate-400 text-xs uppercase tracking-wider border-b border-white/10">
                    <tr>
                      <th className="px-5 py-3.5 text-center">Rank</th>
                      <th className="px-5 py-3.5">Candidate Aspirant</th>
                      <th className="px-5 py-3.5 text-center">Class / Badge</th>
                      <th className="px-5 py-3.5 text-center">Tests Taken</th>
                      <th className="px-5 py-3.5 text-center">Accuracy</th>
                      <th className="px-5 py-3.5 text-right">Points</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-medium">
                    {currentList.map(entry => {
                      const isUser = Boolean(studentProfile.uid && entry.studentId === studentProfile.uid);
                      return (
                        <tr
                          key={entry.studentId}
                          className={`hover:bg-white/5 transition ${
                            isUser ? 'bg-[#FF8C32]/10 border-l-2 border-[#FF8C32]' : ''
                          }`}
                        >
                      <td className="px-5 py-3 text-center">
                        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full font-mono text-xs font-bold border ${getRankBadgeStyle(entry.rank)}`}>
                          {entry.rank}
                        </span>
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <SafeAvatar
                            src={entry.avatar}
                            alt={entry.name}
                            className="w-8 h-8 rounded-full object-cover border border-white/10"
                            fallbackClassName="w-8 h-8 rounded-full bg-[#FF8C32]/20 border border-white/10 text-[#FF8C32] text-xs font-bold flex items-center justify-center select-none shrink-0"
                          />
                          <div>
                            <span className="font-bold text-white block">
                              {entry.name}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono">
                              
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-center">
                        <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${getNinjaBadgeColor(entry.badge)}`}>
                          {entry.badge}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-center font-mono text-slate-300">
                        {entry.testsAttempted}
                      </td>
                      <td className="px-5 py-3 text-center font-mono text-emerald-400 font-semibold">
                        {entry.accuracy}%
                      </td>
                      <td className="px-5 py-3 text-right font-mono font-extrabold text-[#FF8C32] text-sm">
                        {entry.points.toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="p-4 bg-slate-900/60 border-t border-white/5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-400">
            <span>Points calculated strictly from authorized published assessments.</span>
            <button
              onClick={() => setActiveSection('student-leaderboard')}
              className="text-[#FF8C32] hover:underline font-semibold cursor-pointer"
            >
              View Full Leaderboard & Filter by Subject
            </button>
          </div>
        </div>
        </>
        )}
      </div>
    </section>
  );
};
