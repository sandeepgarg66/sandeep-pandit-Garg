import React from 'react';
import {
  Trophy,
  CheckCircle,
  Clock,
  Target,
  Flame,
  Zap,
  ArrowRight,
  TrendingUp,
  Award,
  BookOpen,
  Calendar,
  AlertCircle
} from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { isEligibleCandidatePublishedTest } from '../../lib/testEligibility';
import { auth } from '../../lib/firebase';
import { readStoredActiveExamSession } from '../../lib/examService';
import {
  findResumableOfficialTest,
  resolveDashboardPrimaryCta
} from '../../lib/examUiFlow';
import { formatGlobalRankStatus } from '../../lib/leaderboardFetch';
import { SafeAvatar } from '../Common/SafeAvatar';

export const StudentDashboardHome: React.FC = () => {
  const {
    studentProfile,
    setActiveSection,
    tests,
    activeExam,
    startTestInstructions,
    hasAttempted,
    verifiedRole,
    teacherStatus,
    teacherRejectionReason,
    officialExamServerStatus,
    personalGlobalRankStatus,
    isCurrentUserInGlobalTop10
  } = useQuiz();

  const globalRankDisplay = formatGlobalRankStatus({
    currentGlobalRank: studentProfile.currentGlobalRank,
    status: personalGlobalRankStatus,
    totalTestsAttempted: studentProfile.totalTestsAttempted,
    isInTopList: isCurrentUserInGlobalTop10
  });

  const currentUid = auth.currentUser?.uid || '';
  const resumableTest = findResumableOfficialTest({
    tests,
    isEligible: isEligibleCandidatePublishedTest,
    hasAttempted,
    getStoredSession: (testId) =>
      currentUid ? readStoredActiveExamSession(testId, currentUid) : null,
    activeExam: activeExam.test
      ? {
          testId: activeExam.test.id,
          status: activeExam.status,
          startedAt: activeExam.startedAt,
          serverDeadlineMs: activeExam.serverDeadlineMs
        }
      : null
  });
  const primaryCta = resolveDashboardPrimaryCta({
    hasResumableTest: Boolean(resumableTest),
    officialExamServerStatus
  });

  return (
    <div className="space-y-8 max-w-6xl">
      {verifiedRole === 'student' && teacherStatus === 'Pending' && (
        <div className="p-4 sm:p-5 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-300 shrink-0">
              <Clock className="w-4 h-4" />
            </div>
            <div>
              <div className="text-xs sm:text-sm font-bold text-amber-200">
                Your Teacher Access Request is Pending Admin Approval.
              </div>
              <p className="text-[11px] text-amber-300/80 mt-0.5">
                Standard Student Panel access is active right now. Teacher Panel tools will unlock automatically once an Administrator approves your application.
              </p>
            </div>
          </div>
          <button
            onClick={() => setActiveSection('teacher-pending')}
            className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-xs font-bold border border-amber-500/30 shrink-0 cursor-pointer transition"
          >
            View Request Status
          </button>
        </div>
      )}

      {verifiedRole === 'student' && teacherStatus === 'Rejected' && (
        <div className="p-4 sm:p-5 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-300 shrink-0">
            <AlertCircle className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs sm:text-sm font-bold text-rose-200">
              Teacher Access Request Not Approved
            </div>
            <p className="text-[11px] text-rose-200/80 mt-0.5">
              {teacherRejectionReason
                ? `Reason: ${teacherRejectionReason}`
                : 'Your request was declined by Administration. Your Student Panel access remains active.'}
            </p>
          </div>
        </div>
      )}

      {/* Welcome & Ninja Rank Banner */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-white/10 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-80 h-80 bg-[#FF8C32]/10 blur-[100px] pointer-events-none" />

        <div className="flex flex-wrap items-center justify-between gap-6 relative">
          <div className="flex items-center gap-4">
            <SafeAvatar
              src={studentProfile.photoURL}
              alt={studentProfile.name || 'Candidate'}
              className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border-2 border-[#FF8C32] shadow-lg shadow-orange-500/20 shrink-0"
              fallbackClassName="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-[#FF8C32]/20 border-2 border-[#FF8C32] text-[#FF8C32] font-extrabold text-2xl flex items-center justify-center shadow-lg shadow-orange-500/20 shrink-0 select-none"
            />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs uppercase font-bold tracking-wider text-[#FF8C32] bg-[#FF8C32]/10 px-2 py-0.5 rounded">
                  {studentProfile.rankTitle}
                </span>
                <span className="text-xs text-slate-400 font-mono">
                  {studentProfile.streakDays > 0 ? `${studentProfile.streakDays} Days Continuous Streak 🔥` : 'Ready to start'}
                </span>
              </div>
              <h2 className="font-heading text-2xl sm:text-3xl font-extrabold text-white mt-1">
                Welcome back, {studentProfile.name || 'Candidate'}!
              </h2>
              <p className="text-xs sm:text-sm text-slate-300 mt-1 max-w-lg">
                {studentProfile.totalTestsAttempted > 0
                  ? `Your overall examination accuracy is ${studentProfile.averageAccuracy}% across verified assessment attempts.`
                  : 'Welcome to your official examination workspace. Complete timed assessments under real exam conditions to establish your leaderboard standing.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={primaryCta.disabled}
            onClick={() => {
              if (primaryCta.kind === 'resume' && resumableTest) {
                void startTestInstructions(resumableTest);
              } else {
                setActiveSection('student-new-tests');
              }
            }}
            className="px-5 py-3 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:from-[#FF8C32] hover:to-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-bold text-xs sm:text-sm shadow-md transition flex items-center gap-2 shrink-0 cursor-pointer"
          >
            {primaryCta.kind === 'resume' ? (
              <Zap className="w-4 h-4 fill-slate-950" />
            ) : (
              <BookOpen className="w-4 h-4" />
            )}
            <span>{primaryCta.label}</span>
          </button>
        </div>
      </div>

      {/* 5 Glass Statistic Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Card 1: Tests Attempted */}
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Total Tests</span>
            <CheckCircle className="w-4 h-4 text-[#FF8C32]" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-white pt-1">
            {studentProfile.totalTestsAttempted}
          </div>
          <div className="text-[10px] text-slate-400">All submitted attempts</div>
        </div>

        {/* Card 2: Questions Solved */}
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Solved Questions</span>
            <BookOpen className="w-4 h-4 text-sky-400" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-white pt-1">
            {studentProfile.totalQuestionsSolved}
          </div>
          <div className="text-[10px] text-slate-400">Across verified subjects</div>
        </div>

        {/* Card 3: Average Accuracy */}
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Average Accuracy</span>
            <Target className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-emerald-400 pt-1">
            {studentProfile.totalTestsAttempted > 0 ? `${studentProfile.averageAccuracy}%` : '—'}
          </div>
          <div className="text-[10px] text-emerald-400/80 font-medium">
            {studentProfile.totalTestsAttempted > 0 ? 'Verified test average' : 'Awaiting first test'}
          </div>
        </div>

        {/* Card 4: Current Global Rank */}
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Global Rank</span>
            <Trophy className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-amber-400 pt-1">
            {globalRankDisplay.valueLabel}
          </div>
          <div className="text-[10px] text-slate-400">
            {globalRankDisplay.captionLabel}
          </div>
        </div>

        {/* Card 5: Lifetime Points */}
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Lifetime Points</span>
            <Flame className="w-4 h-4 text-orange-500" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-[#FF8C32] pt-1">
            {studentProfile.lifetimePoints}
          </div>
          <div className="text-[10px] text-slate-400">Eligible published tests only</div>
        </div>
      </div>

      {/* Main Grid: Recent Test Activity & Recommended Modules */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Recent Test Activity */}
        <div className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-heading font-bold text-lg text-white">
              Recent Test Activity
            </h3>
            <button
              onClick={() => setActiveSection('student-performance')}
              className="text-xs text-[#FF8C32] hover:underline font-semibold"
            >
              View Full History
            </button>
          </div>

          {studentProfile.recentTestActivity.length === 0 ? (
            <div className="glass-card rounded-2xl border border-white/10 p-8 text-center space-y-2">
              <p className="text-xs text-slate-400">No recent test activity recorded yet.</p>
              <button
                onClick={() => setActiveSection('student-new-tests')}
                className="text-xs text-[#FF8C32] hover:underline font-semibold cursor-pointer"
              >
                Attempt a published test from the catalog to record your score →
              </button>
            </div>
          ) : (
            <div className="glass-card rounded-2xl border border-white/10 divide-y divide-white/5 overflow-hidden">
              {studentProfile.recentTestActivity.map((act, idx) => (
                <div key={idx} className="p-4 sm:p-5 flex items-center justify-between gap-4 hover:bg-white/5 transition">
                  <div className="space-y-1 min-w-0">
                    <h4 className="font-bold text-xs sm:text-sm text-white truncate">
                      {act.testName}
                    </h4>
                    <div className="flex items-center gap-3 text-[11px] text-slate-400 font-mono">
                      <span>{act.date}</span>
                      <span>•</span>
                      <span className="text-[#FF8C32]">Score: {act.score} / {act.maxScore}</span>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-sm font-bold font-mono text-emerald-400">
                      {act.accuracy}%
                    </div>
                    <span className="text-[10px] text-slate-400 uppercase">Accuracy</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Fast Practice Shortcuts */}
        <div className="lg:col-span-5 space-y-4">
          <h3 className="font-heading font-bold text-lg text-white">
            Quick Practice Modes
          </h3>

          <div className="space-y-3">
            <div
              onClick={() => setActiveSection('student-practice')}
              className="p-4 rounded-2xl glass-card border border-white/10 hover:border-[#FF8C32]/40 transition cursor-pointer flex items-center justify-between group"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-orange-500/10 flex items-center justify-center text-[#FF8C32]">
                  <Zap className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-sm text-white group-hover:text-[#FF8C32] transition">
                    Subject-wise Practice
                  </h4>
                  <p className="text-xs text-slate-400">Target Polity, Science & Quant</p>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-white group-hover:translate-x-1 transition" />
            </div>

            <div
              onClick={() => setActiveSection('student-bookmarks')}
              className="p-4 rounded-2xl glass-card border border-white/10 hover:border-[#FF8C32]/40 transition cursor-pointer flex items-center justify-between group"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-400">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-sm text-white group-hover:text-[#FF8C32] transition">
                    Bookmarked Questions
                  </h4>
                  <p className="text-xs text-slate-400">Revise tricky conceptual traps</p>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-white group-hover:translate-x-1 transition" />
            </div>

            <div
              onClick={() => setActiveSection('student-previous-rank')}
              className="p-4 rounded-2xl glass-card border border-white/10 hover:border-[#FF8C32]/40 transition cursor-pointer flex items-center justify-between group"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-500/10 flex items-center justify-center text-purple-400">
                  <Trophy className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-sm text-white group-hover:text-[#FF8C32] transition">
                    My Historical Ranks
                  </h4>
                  <p className="text-xs text-slate-400">Compare percentiles & highest marks</p>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-white group-hover:translate-x-1 transition" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
