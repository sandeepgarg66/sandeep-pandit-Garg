import React from 'react';
import {
  BarChart3,
  TrendingUp,
  Users,
  Award,
  Zap,
  CheckCircle2,
  PieChart,
  Activity,
  AlertTriangle,
  RefreshCw
} from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { computeOptionEAnalytics } from '../../lib/studentMetrics';

export const ReportsAnalyticsView: React.FC = () => {
  const { tests, questions, subjects, adminAllAttempts, dataLoading, dataError, retryLoadData } = useQuiz();

  const stats = computeOptionEAnalytics(adminAllAttempts);
  const {
    totalAttempts,
    meanAccuracy,
    totalOptionEUsed,
    optionEAdoptionPercent,
    avgTimeTakenSeconds,
    attemptsUsingOptionE,
    avgAccuracyWithOptionE,
    avgAccuracyWithoutOptionE
  } = stats;

  const subjectStats = subjects.map(s => {
    const sTests = tests.filter(t => t.subject === s.name);
    const sQuestions = questions.filter(q => q.subject === s.name);
    return {
      name: s.name,
      testsCount: sTests.length,
      questionsCount: sQuestions.length,
      percentage: questions.length > 0 ? Math.round((sQuestions.length / questions.length) * 100) : 0
    };
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="font-heading text-2xl font-extrabold text-white">
          Institutional Reports & Performance Analytics
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Real-time metrics on test participation, subject distribution, candidate accuracy benchmarks, and Option E usage telemetry.
        </p>
      </div>

      {dataError && (
        <div className="p-4 rounded-2xl bg-rose-950/20 border border-rose-500/30 flex items-center justify-between gap-3 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{dataError}</span>
          </div>
          <button
            type="button"
            onClick={retryLoadData}
            className="px-3 py-1.5 rounded-lg bg-[#FF8C32] text-slate-950 font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Top 4 KPI Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[10px] text-slate-400 uppercase font-semibold">Total Attempt Velocity</span>
          <div className="text-2xl font-mono font-extrabold text-white">
            {dataLoading && totalAttempts === 0 ? '…' : totalAttempts}
          </div>
          <div className="text-[10px] text-emerald-400 font-semibold">
            {dataLoading && totalAttempts === 0
              ? 'Loading submissions…'
              : totalAttempts > 0
              ? `${totalAttempts} verified submissions`
              : 'Awaiting candidate submissions'}
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[10px] text-slate-400 uppercase font-semibold">Mean Platform Accuracy</span>
          <div className="text-2xl font-mono font-extrabold text-[#FF8C32]">
            {totalAttempts > 0 ? `${meanAccuracy}%` : '—'}
          </div>
          <div className="text-[10px] text-slate-400">{totalAttempts > 0 ? 'Dynamic student average' : 'Awaiting submissions'}</div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[10px] text-slate-400 uppercase font-semibold">Option E (OMR) Adoption</span>
          <div className="text-2xl font-mono font-extrabold text-amber-300">
            {stats.totalQuestionsEncountered > 0 ? `${optionEAdoptionPercent}%` : '—'}
          </div>
          <div className="text-[10px] text-emerald-400">
            {totalAttempts > 0 ? `${totalOptionEUsed} safe unattempted selections` : 'Awaiting submissions'}
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1">
          <span className="text-[10px] text-slate-400 uppercase font-semibold">Recorded Submissions</span>
          <div className="text-2xl font-mono font-extrabold text-purple-300">
            {dataLoading && totalAttempts === 0 ? '…' : totalAttempts > 0 ? totalAttempts : '—'}
          </div>
          <div className="text-[10px] text-slate-400">
            {totalAttempts >= 100
              ? 'Latest 100 attempts (query limit)'
              : totalAttempts > 0
              ? 'Verified candidate attempts'
              : 'No attempts submitted yet'}
          </div>
        </div>
      </div>

      {/* Visual Analytics Sections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Subject-wise Question Distribution */}
        <div className="glass-panel p-6 rounded-3xl border border-white/10 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <PieChart className="w-4 h-4 text-[#FF8C32]" />
              <h3 className="font-heading font-bold text-sm text-white">
                Subject Inventory Distribution
              </h3>
            </div>
            <span className="text-xs text-slate-400 font-mono">
              {questions.length} Items Indexed
            </span>
          </div>

          {subjectStats.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              No subjects configured in the catalog yet.
            </div>
          ) : (
            <div className="space-y-3 pt-2">
              {subjectStats.map(s => (
                <div key={s.name} className="space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white truncate max-w-[240px]">{s.name}</span>
                    <span className="text-slate-400 font-mono">
                      {s.testsCount} Tests • {s.questionsCount} Qs
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-900 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[#FF8C32] to-purple-500 rounded-full transition-all duration-500"
                      style={{ width: `${s.percentage}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Examination Accuracy & Behavior Insights */}
        <div className="glass-panel p-6 rounded-3xl border border-white/10 space-y-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <TrendingUp className="w-4 h-4 text-emerald-400" />
              <h3 className="font-heading font-bold text-sm text-white">
                Competitive Performance Breakdown
              </h3>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3.5 rounded-2xl bg-white/5 border border-white/5 flex items-center justify-between">
                <div>
                  <div className="font-bold text-white">Platform Accuracy Baseline</div>
                  <div className="text-[11px] text-slate-400">Average across all candidate test sessions</div>
                </div>
                <span className="text-base font-mono font-bold text-emerald-400">
                  {totalAttempts > 0 ? `${meanAccuracy}%` : '—'}
                </span>
              </div>

              <div className="p-3.5 rounded-2xl bg-white/5 border border-white/5 flex items-center justify-between">
                <div>
                  <div className="font-bold text-white">Negative Mark Avoidance</div>
                  <div className="text-[11px] text-slate-400">Option E selections protecting scores</div>
                </div>
                <span className="text-base font-mono font-bold text-amber-300">
                  {totalOptionEUsed > 0 ? `${totalOptionEUsed} questions saved` : '0 questions'}
                </span>
              </div>

              <div className="p-3.5 rounded-2xl bg-white/5 border border-white/5 flex items-center justify-between">
                <div>
                  <div className="font-bold text-white">Average Exam Completion Speed</div>
                  <div className="text-[11px] text-slate-400">Time spent per submitted assessment</div>
                </div>
                <span className="text-base font-mono font-bold text-cyan-300">
                  {avgTimeTakenSeconds > 0
                    ? `${Math.floor(avgTimeTakenSeconds / 60)}m ${avgTimeTakenSeconds % 60}s`
                    : '—'}
                </span>
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-purple-950/30 border border-purple-500/20 text-purple-200 text-xs">
            <strong>Option E Impact Telemetry:</strong>{' '}
            {avgAccuracyWithOptionE !== null && avgAccuracyWithoutOptionE !== null ? (
              <>
                Attempts utilizing Option E averaged <strong>{avgAccuracyWithOptionE}%</strong> accuracy across {attemptsUsingOptionE} submission{attemptsUsingOptionE === 1 ? '' : 's'}, compared to <strong>{avgAccuracyWithoutOptionE}%</strong> without Option E.
              </>
            ) : avgAccuracyWithOptionE !== null ? (
              <>
                Attempts utilizing Option E averaged <strong>{avgAccuracyWithOptionE}%</strong> accuracy across {attemptsUsingOptionE} submission{attemptsUsingOptionE === 1 ? '' : 's'}.
              </>
            ) : (
              'No Option E comparison data yet — telemetry will populate automatically as candidates submit assessments.'
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
