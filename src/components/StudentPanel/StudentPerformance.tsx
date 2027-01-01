import React, { useMemo, useState } from 'react';
import { TrendingUp, CheckCircle, XCircle, AlertCircle, Clock, Target, Award, ArrowUpRight, RefreshCw, AlertTriangle } from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import type { ImmutableAttemptScorecard } from '../../types/quiz';
import {
  getStudentFacingTestTitle,
  PUBLIC_RECORDS_UNAVAILABLE_MESSAGE,
  sanitizeStudentFacingError
} from '../../lib/studentMetrics';
import {
  buildImmutableAttemptScorecard,
  computePrivatePracticeScope,
  resolveOwnerCompletedAttempts
} from '../../lib/privatePracticeState';
import { ImmutableScorecardModal } from './ImmutableScorecardModal';
import { computeAttemptScorecardMetrics } from '../../lib/scorecardMetrics';

export const StudentPerformance: React.FC = () => {
  const {
    studentProfile,
    completedAttempts,
    tests,
    dataLoading,
    dataError,
    retryLoadData,
    firebaseUser,
    verifiedRole,
    accountStatus,
    teacherStatus
  } = useQuiz();
  const [activeScorecard, setActiveScorecard] = useState<{
    card: ImmutableAttemptScorecard;
    topicHint?: string;
  } | null>(null);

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

  const myAttempts = useMemo(
    () =>
      resolveOwnerCompletedAttempts({
        canAccessPrivateRecords: privateScope.canAccessPrivateRecords,
        ownerUid: privateScope.ownerKey,
        completedAttempts
      }),
    [privateScope.canAccessPrivateRecords, privateScope.ownerKey, completedAttempts]
  );

  const totalCorrect = myAttempts.reduce((acc, a) => acc + a.correctCount, 0);
  const totalWrong = myAttempts.reduce((acc, a) => acc + a.wrongCount, 0);
  const totalUnattempted = myAttempts.reduce((acc, a) => acc + a.unansweredCount, 0);

  // Dynamically compute subject breakdown from genuine completed attempts
  const subjectMap: Record<string, { subject: string; correct: number; total: number }> = {};
  myAttempts.forEach(att => {
    const s = att.subject || 'General Assessment';
    if (!subjectMap[s]) {
      subjectMap[s] = { subject: s, correct: 0, total: 0 };
    }
    subjectMap[s].correct += att.correctCount;
    subjectMap[s].total += att.correctCount + att.wrongCount + att.unansweredCount;
  });

  const subjectBreakdown = Object.values(subjectMap).map(item => ({
    subject: item.subject,
    accuracy: item.total > 0 ? Math.round((item.correct / item.total) * 100) : 0,
    total: item.total,
    correct: item.correct
  }));

  return (
    <div className="space-y-8 max-w-6xl">
      {/* Header */}
      <div>
        <div className="text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1">
          Analytical Intelligence
        </div>
        <h2 className="font-heading text-2xl sm:text-3xl font-extrabold text-white">
          Performance & Accuracy Report
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          Detailed metrics based on all submitted tests with negative marking deduction analytics.
        </p>
      </div>

      {/* KPI 4-Card Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Overall Accuracy</span>
            <Target className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-3xl font-extrabold font-mono text-emerald-400 pt-1">
            {studentProfile.totalTestsAttempted > 0 ? `${studentProfile.averageAccuracy}%` : '—'}
          </div>
          <div className="text-[10px] text-slate-400">
            {studentProfile.totalQuestionsSolved > 0
              ? `Based on ${studentProfile.totalQuestionsSolved} questions`
              : 'Awaiting completed test'}
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Correct Answers</span>
            <CheckCircle className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-3xl font-extrabold font-mono text-white pt-1">
            {totalCorrect}
          </div>
          <div className="text-[10px] text-emerald-400 font-semibold">Per-question marks awarded</div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Wrong Answers</span>
            <XCircle className="w-4 h-4 text-rose-400" />
          </div>
          <div className="text-3xl font-extrabold font-mono text-rose-400 pt-1">
            {totalWrong}
          </div>
          <div className="text-[10px] text-rose-400 font-semibold">Negative deductions applied</div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Unanswered (Opt E)</span>
            <AlertCircle className="w-4 h-4 text-slate-400" />
          </div>
          <div className="text-3xl font-extrabold font-mono text-slate-300 pt-1">
            {totalUnattempted}
          </div>
          <div className="text-[10px] text-slate-400">0 penalty / protected</div>
        </div>
      </div>

      {/* Subject-wise Mastery Progress Bars */}
      <div className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-6">
        <div className="flex items-center justify-between border-b border-white/5 pb-4">
          <div>
            <h3 className="font-heading font-bold text-lg text-white">
              Subject-wise Mastery Breakdown
            </h3>
            <p className="text-xs text-slate-400">Accuracy rate across verified competitive test subjects</p>
          </div>
          <span className="text-xs text-[#FF8C32] font-mono font-bold">
            {subjectBreakdown.length} Tracked Subject{subjectBreakdown.length === 1 ? '' : 's'}
          </span>
        </div>

        {subjectBreakdown.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 space-y-2">
            <p>No subject performance data recorded yet.</p>
            <p className="text-slate-500">Attempt published tests across different subjects to generate your mastery metrics.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {subjectBreakdown.map((sb, idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white">{sb.subject}</span>
                  <span className="font-mono text-slate-300">
                    <strong className="text-emerald-400">{sb.accuracy}%</strong> ({sb.correct}/{sb.total} Correct)
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-orange-500 to-[#FF8C32] rounded-full"
                    style={{ width: `${sb.accuracy}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Test Attempt History Table */}
      <div className="space-y-4">
        <h3 className="font-heading font-bold text-lg text-white">
          Completed Test Attempt Records
        </h3>

        <div className="glass-panel rounded-2xl border border-white/10 overflow-hidden">
          {dataLoading && myAttempts.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Loading your test history…
            </div>
          ) : dataError && myAttempts.length === 0 ? (
            <div className="p-8 text-center text-xs text-rose-200 space-y-3">
              <div className="flex items-center justify-center gap-2 font-semibold text-rose-300">
                <AlertTriangle className="w-4 h-4" />
                <span>Unable to load performance records</span>
              </div>
              <p className="text-rose-200/80 max-w-md mx-auto">
                {sanitizeStudentFacingError(dataError, PUBLIC_RECORDS_UNAVAILABLE_MESSAGE)}
              </p>
              <button
                type="button"
                onClick={retryLoadData}
                className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          ) : myAttempts.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400 space-y-2">
              <p>You haven't completed any official assessments yet.</p>
              <p className="text-[#FF8C32]">Go to New Tests to attempt your first official timed exam!</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="bg-slate-900/90 text-slate-400 text-xs uppercase tracking-wider border-b border-white/10">
                  <tr>
                    <th className="px-5 py-3.5">Assessment Name</th>
                    <th className="px-5 py-3.5">Subject</th>
                    <th className="px-5 py-3.5 text-center">Marks &amp; Score %</th>
                    <th className="px-5 py-3.5 text-center">Attempted Accuracy</th>
                    <th className="px-5 py-3.5 text-center">Correct / Total</th>
                    <th className="px-5 py-3.5 text-right">Submitted At</th>
                    <th className="px-5 py-3.5 text-right">Scorecard</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 font-medium">
                  {myAttempts.map((att) => {
                    const card = buildImmutableAttemptScorecard(
                      att,
                      privateScope.ownerKey,
                      accountStatus === 'Suspended'
                    );
                    const rowMetrics = computeAttemptScorecardMetrics(att);
                    const matchedTopic = tests.find((t) => t.id === att.testId)?.topic;
                    return (
                      <tr key={att.id} className="hover:bg-white/5 transition">
                        <td className="px-5 py-3.5 font-bold text-white max-w-xs break-words whitespace-normal">
                          {getStudentFacingTestTitle({
                            title: att.testTitle,
                            subject: att.subject,
                            topic: matchedTopic
                          })}
                        </td>
                        <td className="px-5 py-3.5 text-slate-400">
                          {att.subject}
                        </td>
                        <td className="px-5 py-3.5 text-center font-mono font-extrabold text-[#FF8C32] whitespace-nowrap">
                          {rowMetrics.marksDisplay}{' '}
                          <span className="text-emerald-400 text-xs">
                            ({rowMetrics.scorePercentDisplay})
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-center font-mono font-bold text-sky-400 whitespace-nowrap">
                          <span>{rowMetrics.attemptedAccuracyDisplay}</span>
                          {rowMetrics.isZeroAttempted && (
                            <span className="block text-[10px] font-sans font-normal text-slate-400">
                              {rowMetrics.attemptedAccuracyNote}
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-center font-mono text-xs text-white whitespace-nowrap">
                          {rowMetrics.correctTotalDisplay}
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono text-slate-400 text-xs">
                          {new Date(att.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          {card && (
                            <button
                              type="button"
                              onClick={() => setActiveScorecard({ card, topicHint: matchedTopic })}
                              className="px-3 py-1.5 rounded-lg bg-[#FF8C32]/15 hover:bg-[#FF8C32]/25 border border-[#FF8C32]/30 text-[#FF8C32] font-bold text-xs inline-flex items-center gap-1 cursor-pointer transition"
                            >
                              <Award className="w-3.5 h-3.5" />
                              <span>Scorecard</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <ImmutableScorecardModal
        scorecard={
          activeScorecard && privateScope.ownerKey === activeScorecard.card.studentId
            ? activeScorecard.card
            : null
        }
        topicHint={activeScorecard?.topicHint}
        onClose={() => setActiveScorecard(null)}
      />
    </div>
  );
};
