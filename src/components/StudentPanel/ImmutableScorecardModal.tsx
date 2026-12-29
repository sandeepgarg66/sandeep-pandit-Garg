import React, { useEffect, useRef, useState } from 'react';
import { Award, CheckCircle2, Clock, Lock, ShieldCheck, Trophy, X, XCircle, MinusCircle } from 'lucide-react';
import type { ImmutableAttemptScorecard } from '../../types/quiz';
import { getStudentFacingTestTitle } from '../../lib/studentMetrics';
import { fetchOfficialAttemptScorecardViaApi } from '../../lib/examService';
import {
  computeScorePercentage,
  formatScorePercentage,
  formatStandingPercentile
} from '../../lib/testStanding';

interface ImmutableScorecardModalProps {
  scorecard: ImmutableAttemptScorecard | null;
  topicHint?: string;
  percentile?: number | null;
  onServerCardVerified?: (verified: ImmutableAttemptScorecard) => void;
  onClose: () => void;
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

export const ImmutableScorecardModal: React.FC<ImmutableScorecardModalProps> = ({
  scorecard,
  topicHint,
  percentile,
  onServerCardVerified,
  onClose
}) => {
  const [serverCard, setServerCard] = useState<ImmutableAttemptScorecard | null>(null);
  const [serverSyncing, setServerSyncing] = useState(false);
  const onVerifiedRef = useRef(onServerCardVerified);
  onVerifiedRef.current = onServerCardVerified;

  useEffect(() => {
    setServerCard(null);
    if (!scorecard || scorecard.isDemo) return;
    let active = true;
    setServerSyncing(true);
    fetchOfficialAttemptScorecardViaApi(scorecard.testId, { expectedUid: scorecard.studentId })
      .then(verified => {
        if (active && verified && verified.studentId === scorecard.studentId) {
          setServerCard(verified);
          onVerifiedRef.current?.(verified);
        }
      })
      .catch(() => {
        // Starter Tier or offline: gracefully display immutable saved attempt scorecard
      })
      .finally(() => {
        if (active) setServerSyncing(false);
      });
    return () => {
      active = false;
    };
  }, [scorecard?.attemptId, scorecard?.testId, scorecard?.studentId, scorecard?.isDemo]);

  useEffect(() => {
    if (!scorecard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [scorecard, onClose]);

  if (!scorecard) return null;

  const activeCard = serverCard
    ? {
        ...serverCard,
        ...(typeof serverCard.rank !== 'number' && typeof scorecard.rank === 'number'
          ? { rank: scorecard.rank }
          : {}),
        ...(typeof serverCard.totalParticipants !== 'number' &&
        typeof scorecard.totalParticipants === 'number'
          ? { totalParticipants: scorecard.totalParticipants }
          : {})
      }
    : scorecard;
  const resolvedTitle = getStudentFacingTestTitle({
    title: activeCard.testTitle,
    subject: activeCard.subject,
    topic: topicHint
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Immutable attempt scorecard"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B0F19]/80 backdrop-blur-md"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-slate-900 border border-white/10 rounded-2xl p-6 sm:p-7 space-y-5 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-[#FF8C32]">
              <Award className="w-3.5 h-3.5 shrink-0" />
              <span>Immutable Official Scorecard</span>
            </div>
            <h3 className="font-heading text-lg font-extrabold text-white break-words">
              {resolvedTitle}
            </h3>
            <p className="text-xs text-slate-400">
              {activeCard.category} • {activeCard.subject}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scorecard"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-white/10">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
              Final Score
            </div>
            <div className="text-xl sm:text-2xl font-extrabold font-mono text-[#FF8C32] mt-1">
              {activeCard.obtainedMarks} / {activeCard.maxMarks}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-white/10">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
              Score Percentage
            </div>
            <div className="text-xl sm:text-2xl font-extrabold font-mono text-emerald-400 mt-1">
              {formatScorePercentage(
                computeScorePercentage(activeCard.obtainedMarks, activeCard.maxMarks)
              )}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-white/10">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
              Accuracy
            </div>
            <div className="text-xl sm:text-2xl font-extrabold font-mono text-sky-400 mt-1">
              {typeof activeCard.accuracy === 'number' && Number.isFinite(activeCard.accuracy)
                ? `${activeCard.accuracy}%`
                : '—'}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-white/10">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
              Percentile
            </div>
            <div className="text-xl sm:text-2xl font-extrabold font-mono text-amber-300 mt-1">
              {formatStandingPercentile(percentile)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 text-center text-xs">
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 mx-auto mb-1" />
            <div className="font-mono font-bold text-white text-base">{activeCard.correctCount}</div>
            <div className="text-[10px] text-emerald-300">Correct</div>
          </div>
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20">
            <XCircle className="w-4 h-4 text-rose-400 mx-auto mb-1" />
            <div className="font-mono font-bold text-white text-base">{activeCard.wrongCount}</div>
            <div className="text-[10px] text-rose-300">Wrong</div>
          </div>
          <div className="p-3 rounded-xl bg-white/5 border border-white/10">
            <MinusCircle className="w-4 h-4 text-slate-400 mx-auto mb-1" />
            <div className="font-mono font-bold text-white text-base">{activeCard.unansweredCount}</div>
            <div className="text-[10px] text-slate-400">Opt E / Blank</div>
          </div>
        </div>

        <div className="rounded-xl bg-white/5 border border-white/10 p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between text-slate-300">
            <span className="flex items-center gap-1.5 text-slate-400">
              <Clock className="w-3.5 h-3.5" />
              Time Taken
            </span>
            <span className="font-mono font-semibold">{formatDuration(activeCard.timeTakenSeconds)}</span>
          </div>
          <div className="flex items-center justify-between text-slate-300">
            <span className="flex items-center gap-1.5 text-slate-400">
              <Trophy className="w-3.5 h-3.5" />
              Standing
            </span>
            <span className="font-mono font-semibold">
              {typeof activeCard.rank === 'number' && activeCard.rank > 0
                ? `#${activeCard.rank}${
                    typeof activeCard.totalParticipants === 'number' && activeCard.totalParticipants > 0
                      ? ` / ${activeCard.totalParticipants}`
                      : ''
                  }`
                : 'Recorded'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-300">
            <span className="text-slate-400">Submitted At</span>
            <span className="font-mono text-[11px]">
              {new Date(activeCard.submittedAt).toLocaleString()}
            </span>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-200 flex items-start gap-2 leading-relaxed">
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
          <span>
            Score-only immutable record. Question papers, answer keys, and explanations remain locked under official review release policy after test closure or archival.
          </span>
        </div>

        <div className="flex items-center justify-between pt-1">
          <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            {serverSyncing
              ? 'Verifying server record…'
              : serverCard
              ? 'Server-verified immutable scorecard'
              : 'Saved candidate record'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
