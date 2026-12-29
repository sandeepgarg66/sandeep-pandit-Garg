import React, { useState } from 'react';
import { ShieldAlert, Clock, CheckCircle2, AlertTriangle, ArrowLeft, Play, Flame, RefreshCw, BookOpen } from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import {
  buildDetailedMarkingScheme,
  DEFAULT_QUESTION_MARKS
} from '../../lib/questionMarks';
import { getStudentFacingTestTitle } from '../../lib/studentMetrics';
import { DEMO_SCORE_NOTICE, isDemoTestRecord } from '../../lib/demoMode';
import {
  canBeginExamClick,
  hasAcknowledgedServerSession,
  resolveBriefingQuestionCount
} from '../../lib/examUiFlow';
import { examFullscreenController } from '../../lib/examFullscreen';

export const TestInstructions: React.FC = () => {
  const {
    activeExam,
    beginExamination,
    cancelExam,
    isStartingExam,
    examStartError,
    clearExamStartError,
    studentProfile,
    officialExamServerStatus,
    retryExamServerCheck,
    setActiveSection
  } = useQuiz();
  const [agreed, setAgreed] = useState(false);

  if (!activeExam.test) return null;
  const test = activeExam.test;
  const isDemo = isDemoTestRecord(test);
  const isResumingSession =
    !isDemo &&
    hasAcknowledgedServerSession({
      startedAt: activeExam.startedAt,
      serverDeadlineMs: activeExam.serverDeadlineMs
    });
  const totalQuestionCount = resolveBriefingQuestionCount(test);
  const markingScheme = buildDetailedMarkingScheme(test.questions, {
    fallbackPerQuestion: test.marksPerCorrect || DEFAULT_QUESTION_MARKS,
    fallbackMaxMarks: test.maxMarks,
    negativeMarkingEnabled: test.negativeMarkingEnabled,
    negativeMarks: test.negativeMarks
  });
  const totalMaxMarks = markingScheme.totalMarks;
  const canStartNow = canBeginExamClick({
    agreed,
    isDemo,
    officialExamServerStatus,
    isStartingExam
  });

  return (
    <div className="w-full max-w-4xl mx-auto py-6 sm:py-8 px-3 sm:px-6 overflow-x-hidden">
      <div className="glass-panel p-4 sm:p-10 rounded-2xl sm:rounded-3xl border border-white/10 space-y-6 sm:space-y-8 shadow-2xl">
        {isDemo && (
          <div className="rounded-2xl border border-amber-400/40 bg-amber-500/15 px-4 py-3 text-xs font-semibold text-amber-200 flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{DEMO_SCORE_NOTICE}</span>
          </div>
        )}

        {/* Header Ribbon */}
        <div className="flex items-start sm:items-center justify-between border-b border-white/10 pb-5 gap-3">
          <div className="space-y-1 min-w-0">
            <span
              className={`text-[10px] sm:text-[11px] font-bold uppercase tracking-wider px-2 sm:px-2.5 py-0.5 rounded ${
                isDemo
                  ? 'text-amber-300 bg-amber-500/20 border border-amber-400/30'
                  : 'text-[#FF8C32] bg-[#FF8C32]/10'
              }`}
            >
              {isDemo ? 'DEMO Examination Briefing' : 'Official Examination Briefing'}
            </span>
            <h2 className="font-heading text-xl sm:text-3xl font-extrabold text-white truncate">
              {getStudentFacingTestTitle(test)}
            </h2>
            <p className="text-xs text-slate-400">
              Subject: <strong className="text-slate-200">{test.subject}</strong> • Topic: <strong className="text-slate-200">{test.topic}</strong>
            </p>
          </div>

          <button
            type="button"
            disabled={isStartingExam}
            onClick={cancelExam}
            className="p-2 text-slate-400 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition shrink-0"
            title="Cancel & Go Back"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
        </div>

        {/* Test Specifications Summary Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-4 rounded-xl bg-white/5 border border-white/5 space-y-0.5">
            <span className="text-[10px] text-slate-400 uppercase font-semibold block">Total Questions</span>
            <span className="font-mono text-base font-extrabold text-white">
              {totalQuestionCount} {totalQuestionCount === 1 ? 'Question' : 'Questions'}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-white/5 border border-white/5 space-y-0.5">
            <span className="text-[10px] text-slate-400 uppercase font-semibold block">Test Duration</span>
            <span className="font-mono text-base font-extrabold text-[#FF8C32]">
              {test.durationMinutes} Minutes
            </span>
          </div>

          <div className="col-span-2 sm:col-span-1 p-4 rounded-xl bg-white/5 border border-white/5 space-y-0.5">
            <span className="text-[10px] text-slate-400 uppercase font-semibold block">Maximum Marks</span>
            <span className="font-mono text-base font-extrabold text-emerald-400">
              {totalMaxMarks} Marks
            </span>
          </div>
        </div>

        {/* Authoritative Paper Marking Scheme */}
        <div
          className="p-4 sm:p-5 rounded-2xl bg-slate-900/95 border border-emerald-500/30 space-y-3"
          aria-label="Paper marking scheme"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
              Marking Scheme / अंक योजना
            </span>
            <span className="text-xs font-mono font-bold text-slate-200">
              Total Max: <span className="text-emerald-400">{totalMaxMarks} Marks</span>
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 space-y-1 min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold block">
                Correct Answer
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-emerald-400 block break-words">
                {markingScheme.positiveDisplay}
              </span>
              <span className="text-[11px] text-slate-300 block">
                {markingScheme.isUniform
                  ? `${markingScheme.minMark === 1 ? '1 mark' : `${markingScheme.minMark} marks`} per question`
                  : 'Mixed marks by question weight'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 space-y-1 min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-rose-300 font-semibold block">
                Wrong Answer
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-rose-400 block break-words">
                {markingScheme.negativeDisplay}
              </span>
              <span className="text-[11px] text-slate-300 block">
                {markingScheme.negativeMarkingEnabled
                  ? `Deducted per incorrect answer`
                  : 'No negative marking'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-white/5 border border-white/10 space-y-1 min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-slate-300 font-semibold block">
                Option E / Blank
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-slate-100 block">
                0
              </span>
              <span className="text-[11px] text-slate-300 block">
                Zero marks, no penalty
              </span>
            </div>
          </div>

          {!markingScheme.isUniform && markingScheme.tiers.length > 0 && (
            <p className="text-[11px] text-slate-300 leading-relaxed">
              This paper uses variable question marks:{' '}
              <strong className="text-white font-mono">
                {markingScheme.tiers
                  .map(t => `${t.count} question${t.count === 1 ? '' : 's'} worth +${t.marks}`)
                  .join(' • ')}
              </strong>
              .
            </p>
          )}
        </div>

        {/* Important Examination Rules */}
        <div className="space-y-4">
          <h3 className="font-heading font-bold text-base text-white flex items-center gap-2">
            <Flame className="w-4 h-4 text-[#FF8C32]" />
            <span>Important Shinobi Examination Rules & OMR Convention</span>
          </h3>

          <div className="p-5 rounded-2xl bg-slate-900 border border-orange-500/30 space-y-3 text-xs leading-relaxed">
            <div className="flex items-start gap-2 text-slate-200">
              <span className="font-bold text-[#FF8C32] shrink-0 font-mono">1.</span>
              <span>
                <strong>CRITICAL OPTION E CONVENTION:</strong> Each question contains 5 response options (A to E). <strong>Option E represents "Unattempted / No Response" (अनुत्तरित)</strong>. Selecting Option E guarantees <strong>0 marks and ZERO negative penalty</strong>. If you are unsure about an answer, select Option E or clear your response.
              </span>
            </div>

            <div className="flex items-start gap-2 text-slate-200">
              <span className="font-bold text-[#FF8C32] shrink-0 font-mono">2.</span>
              {isDemo ? (
                <span>
                  <strong>PREVIEW DEMO MODE:</strong> This assessment runs locally in preview only ({DEMO_SCORE_NOTICE}). You can retry demo tests freely without affecting any Firestore record, student profile, or leaderboard.
                </span>
              ) : (
                <span>
                  <strong>ONE ATTEMPT ENFORCEMENT:</strong> A candidate can attempt this published assessment only <strong>ONCE</strong>. Once submitted or when the countdown reaches zero, answers become permanent and cannot be modified.
                </span>
              )}
            </div>

            <div className="flex items-start gap-2 text-slate-200">
              <span className="font-bold text-[#FF8C32] shrink-0 font-mono">3.</span>
              <span>
                <strong>TIMER & AUTO-SUBMISSION:</strong> The countdown timer will begin immediately upon clicking "Start Examination". If time expires, your responses will be submitted automatically.
              </span>
            </div>

            <div className="flex items-start gap-2 text-slate-200">
              <span className="font-bold text-[#FF8C32] shrink-0 font-mono">4.</span>
              <span>
                <strong>NAVIGATION AFFORDANCES:</strong> Use the Question Palette to jump to any question. You may Mark questions for Review and revisit them at any point prior to final submission.
              </span>
            </div>
          </div>
        </div>

        {/* Student Affirmation Agreement */}
        <div className="pt-2 border-t border-white/10 space-y-4">
          <label className="flex items-start gap-3 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={isStartingExam}
              checked={agreed}
              onChange={(e) => {
                setAgreed(e.target.checked);
                if (examStartError) clearExamStartError();
              }}
              className="mt-0.5 rounded accent-[#FF8C32] w-4 h-4 cursor-pointer disabled:cursor-not-allowed"
            />
            <span>
              I, <strong>{studentProfile.name}</strong>, have read and understood all the above examination instructions, including the <strong>Option E No-Response rule</strong>{' '}
              {isDemo ? (
                <>
                  and understand that <strong>{DEMO_SCORE_NOTICE}</strong>.
                </>
              ) : (
                <>
                  and <strong>One Attempt Policy</strong>. I declare that I will attempt this test with integrity.
                </>
              )}
            </span>
          </label>

          {!isDemo && officialExamServerStatus !== 'ready' && (
            <div
              role="alert"
              className="p-3.5 rounded-2xl border border-amber-500/35 bg-amber-950/20 text-xs text-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div>
                <p className="font-bold text-white">
                  {officialExamServerStatus === 'checking'
                    ? 'आधिकारिक परीक्षा सर्वर की जांच हो रही है / Checking Official Exam Service…'
                    : 'आधिकारिक परीक्षा सेवा अस्थायी रूप से अनुपलब्ध है / Official Exam Service Offline'}
                </p>
                <p className="text-[11px] text-amber-200/80 mt-0.5">
                  Official tests require server grading availability. You can retry or open Practice Hub meanwhile.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void retryExamServerCheck()}
                  className="px-3 py-1.5 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    cancelExam();
                    setActiveSection('student-practice');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5 text-[#FF8C32]" />
                  <span>Practice</span>
                </button>
              </div>
            </div>
          )}

          {!isDemo && (
            <div className="p-3.5 rounded-xl border border-sky-400/25 bg-sky-500/10 text-xs text-sky-100 space-y-1 leading-relaxed">
              <p className="font-semibold">
                महत्वपूर्ण सूचना: बीच में परीक्षा रोकने पर पुनः जुड़ने से मूल सर्वर समय-सीमा (deadline) ही जारी रहेगी — टाइमर रीसेट नहीं होगा। सबमिट न हुए उत्तर केवल इसी डिवाइस के इसी ब्राउज़र में सहेजे जाते हैं; ब्राउज़र डेटा साफ़ करने या दूसरा डिवाइस/ब्राउज़र उपयोग करने पर वे उपलब्ध नहीं होंगे।
              </p>
              <p className="text-[11px] text-sky-200/90">
                Resuming keeps your original server deadline (the timer does not reset). Unsent answers are stored locally on this device in the same browser only.
              </p>
            </div>
          )}

          {isResumingSession && (
            <div className="p-3 rounded-xl border border-amber-400/30 bg-amber-500/10 text-xs text-amber-100">
              An active server session is already in progress for this assessment. Your original timer will continue without resetting.
            </div>
          )}

          {examStartError && !isStartingExam && (
            <div
              role="alert"
              className="p-3.5 rounded-2xl border border-rose-500/40 bg-rose-950/60 text-xs text-rose-100"
            >
              <p className="font-semibold leading-relaxed">{examStartError}</p>
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
            <button
              type="button"
              disabled={isStartingExam}
              onClick={cancelExam}
              className="w-full sm:w-auto px-5 py-2.5 rounded-xl border border-white/10 hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed text-slate-300 font-semibold text-xs transition cursor-pointer text-center"
            >
              Cancel & Return
            </button>

            <button
              type="button"
              onClick={() => {
                // Request fullscreen synchronously inside the user gesture; gracefully ignored if blocked/unsupported.
                examFullscreenController.enterOnGesture();
                void beginExamination();
              }}
              disabled={!canStartNow}
              className="w-full sm:w-auto px-8 py-3 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:from-[#FF8C32] hover:to-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-bold text-xs sm:text-sm shadow-lg shadow-orange-500/20 transition flex items-center justify-center gap-2 cursor-pointer"
            >
              {isStartingExam ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Starting Examination…</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-slate-950" />
                  <span>
                    {isDemo
                      ? 'Start Demo Examination'
                      : isResumingSession
                      ? 'Resume Examination'
                      : 'Start Examination'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
