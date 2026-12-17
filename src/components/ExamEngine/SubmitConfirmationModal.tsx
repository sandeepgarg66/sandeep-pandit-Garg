import React from 'react';
import { Send, AlertTriangle, RefreshCw, X } from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { getStudentFacingTestTitle } from '../../lib/studentMetrics';
import { DEMO_SCORE_NOTICE, isDemoTestRecord } from '../../lib/demoMode';
import { computeExamSubmitTally } from '../../lib/submitTally';

interface SubmitConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SubmitConfirmationModal: React.FC<SubmitConfirmationModalProps> = ({ isOpen, onClose }) => {
  const { activeExam, submitTest, isSubmittingExam, examSubmitError } = useQuiz();

  if (!isOpen || !activeExam.test) return null;
  const test = activeExam.test;
  const isDemo = isDemoTestRecord(test);

  const tally = computeExamSubmitTally(
    test.questions,
    activeExam.answers,
    activeExam.questionStates
  );

  const handleFinalSubmit = async () => {
    if (isSubmittingExam) return;
    const submitted = await submitTest();
    if (submitted) {
      onClose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isDemo ? 'Submit Demo Practice Test' : 'Final Examination Submission'}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#0B0F19]/80 backdrop-blur-md overflow-y-auto"
    >
      <div className="w-full max-w-lg bg-slate-900 border border-white/10 rounded-2xl sm:rounded-3xl p-5 sm:p-8 space-y-5 shadow-2xl animate-in zoom-in-95 duration-150 my-auto">
        <div className="flex items-start justify-between border-b border-white/10 pb-4 gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-500/20 text-[#FF8C32] flex items-center justify-center shrink-0 mt-0.5">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-heading font-bold text-base sm:text-lg text-white break-words">
                {isDemo ? 'Submit Demo Practice Test' : 'Final Examination Submission'}
              </h3>
              <p className="text-xs text-slate-400 break-words mt-0.5">
                {getStudentFacingTestTitle(test)}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmittingExam}
            onClick={onClose}
            aria-label="Close submit confirmation"
            className="text-slate-400 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed p-1 rounded-lg hover:bg-white/5 transition shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Question Status Tally Grid - 2 cols on mobile (320-360px), 4 cols on sm+ to prevent label overlap */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5 text-center">
          <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex flex-col justify-between min-w-0">
            <span className="text-[10px] sm:text-[11px] uppercase font-bold text-emerald-400 block break-words">
              Answered (A–D)
            </span>
            <span className="font-mono text-xl sm:text-2xl font-extrabold text-white my-1">
              {tally.answeredCount}
            </span>
            <span className="text-[9px] text-emerald-300/80 block">
              Active Scored
            </span>
          </div>

          <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex flex-col justify-between min-w-0">
            <span className="text-[10px] sm:text-[11px] uppercase font-bold text-amber-400 block break-words">
              Option E
            </span>
            <span className="font-mono text-xl sm:text-2xl font-extrabold text-white my-1">
              {tally.optionECount}
            </span>
            <span className="text-[9px] text-amber-300/80 block">
              No Penalty
            </span>
          </div>

          <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex flex-col justify-between min-w-0">
            <span className="text-[10px] sm:text-[11px] uppercase font-bold text-rose-400 block break-words">
              Blank
            </span>
            <span className="font-mono text-xl sm:text-2xl font-extrabold text-white my-1">
              {tally.unansweredCount}
            </span>
            <span className="text-[9px] text-rose-300/80 block">
              Unanswered
            </span>
          </div>

          <div className="p-3 rounded-2xl bg-purple-500/10 border border-purple-500/20 flex flex-col justify-between min-w-0">
            <span className="text-[10px] sm:text-[11px] uppercase font-bold text-purple-400 block break-words">
              Review
            </span>
            <span className="font-mono text-xl sm:text-2xl font-extrabold text-white my-1">
              {tally.markedCount}
            </span>
            <span className="text-[9px] text-purple-300/80 block">
              Flagged Items
            </span>
          </div>
        </div>

        {/* Option E Unattempted Scoring Breakdown Notice */}
        <div className="p-3 rounded-xl bg-slate-950/80 border border-white/10 text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
          <div className="text-slate-300 text-[11px] leading-relaxed">
            <span className="font-bold text-white">Scoring Summary: </span>
            <span>
              {tally.answeredCount} answered (A–D) will be scored. {tally.totalUnattemptedForScoring} of {tally.total} questions ({tally.optionECount} Option E + {tally.unansweredCount} blank) are counted as unattempted for scoring (0 marks, 0 penalty).
            </span>
          </div>
          <div className="shrink-0 font-mono text-[11px] px-2 py-0.5 rounded bg-white/5 border border-white/10 text-slate-300 font-semibold">
            {tally.total} Total
          </div>
        </div>

        <div
          className={`p-3.5 sm:p-4 rounded-xl border text-xs space-y-1.5 ${
            isDemo
              ? 'bg-amber-500/15 border-amber-400/35 text-amber-100'
              : 'bg-white/5 border-white/5 text-slate-300'
          }`}
        >
          <p className="font-semibold">
            {isDemo ? DEMO_SCORE_NOTICE : 'Are you sure you want to finalize and submit?'}
          </p>
          <p className={isDemo ? 'text-amber-200/90 text-[11px] leading-relaxed' : 'text-slate-400 text-[11px] leading-relaxed'}>
            {isDemo
              ? 'Your demo score and detailed question explanations will appear immediately in your browser. Nothing will be written to Firestore, your profile, or any leaderboard.'
              : 'Once submitted, your answers cannot be revised. Your official score, ranking, and detailed answer review will be generated.'}
          </p>
        </div>

        {examSubmitError && !isSubmittingExam && (
          <div
            role="alert"
            className="p-3.5 rounded-xl border border-rose-500/40 bg-rose-950/60 text-xs text-rose-100 space-y-1"
          >
            <p className="font-semibold leading-relaxed">{examSubmitError.message}</p>
            {examSubmitError.retryable && (
              <p className="text-[11px] text-amber-200/90">
                आपके उत्तर सुरक्षित हैं — आप दोबारा सबमिट कर सकते हैं। (Your answers are safely preserved locally.)
              </p>
            )}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-2.5 pt-1 flex-wrap sm:flex-nowrap">
          <button
            type="button"
            disabled={isSubmittingExam}
            onClick={onClose}
            className="flex-1 sm:flex-initial px-4 py-2.5 rounded-xl border border-white/10 hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed text-slate-300 font-semibold text-xs transition cursor-pointer text-center"
          >
            Go Back to Test
          </button>

          {(!examSubmitError || examSubmitError.retryable) && (
            <button
              type="button"
              disabled={isSubmittingExam}
              onClick={() => void handleFinalSubmit()}
              className="flex-1 sm:flex-initial px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-60 disabled:cursor-not-allowed text-white font-bold text-xs shadow-md transition flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isSubmittingExam ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Submitting…</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>{examSubmitError ? 'Retry Final Submit' : 'Final Submit'}</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

