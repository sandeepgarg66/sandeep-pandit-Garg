import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Lock, RefreshCw, Users, AlertTriangle } from 'lucide-react';
import { fetchOfficialTestStandingsPageViaApi } from '../../lib/examService';
import { sanitizeStudentFacingError } from '../../lib/studentMetrics';
import {
  formatScorePercentage,
  formatStandingPercentile,
  STANDINGS_DEFAULT_PAGE_SIZE,
  type OfficialTestStandingsPage
} from '../../lib/testStanding';

interface SelectedTestStandingsTableProps {
  testId: string;
  ownerKey: string | null;
  canFetch: boolean;
  isServerReady: boolean;
}

export const SelectedTestStandingsTable: React.FC<SelectedTestStandingsTableProps> = ({
  testId,
  ownerKey,
  canFetch,
  isServerReady
}) => {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<OfficialTestStandingsPage | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const epochRef = useRef(0);

  // Reset pagination whenever selected test or owner changes (prevents cross-test/cross-account flicker).
  useEffect(() => {
    epochRef.current += 1;
    setPage(1);
    setData(null);
    setErrorMessage(null);
    setStatus('idle');
  }, [testId, ownerKey]);

  const loadPage = useCallback(
    async (targetPage: number, options?: { force?: boolean }) => {
      if (!canFetch || !ownerKey || !testId) return;
      if (!isServerReady && !options?.force) {
        setStatus('error');
        setErrorMessage('लाइव रैंक सूची सेवा अभी उपलब्ध नहीं है। (Standings service is temporarily unavailable.)');
        return;
      }

      const myEpoch = ++epochRef.current;
      setStatus('loading');
      setErrorMessage(null);

      try {
        const result = await fetchOfficialTestStandingsPageViaApi(testId, {
          page: targetPage,
          pageSize: STANDINGS_DEFAULT_PAGE_SIZE,
          expectedUid: ownerKey
        });
        if (epochRef.current !== myEpoch) return;
        if (result.testId !== testId) return;
        setData(result);
        setPage(result.page);
        setStatus('ready');
      } catch (err) {
        if (epochRef.current !== myEpoch) return;
        setStatus('error');
        setErrorMessage(
          sanitizeStudentFacingError(
            err,
            'इस टेस्ट की रैंक सूची अभी लोड नहीं हो सकी। (Unable to load same-test standings right now.)'
          )
        );
      }
    },
    [canFetch, ownerKey, testId, isServerReady]
  );

  useEffect(() => {
    if (!canFetch || !ownerKey || !testId) return;
    void loadPage(page);
  }, [canFetch, ownerKey, testId, page, isServerReady, loadPage]);

  if (!canFetch || !ownerKey) return null;

  const totalPages = data?.totalPages ?? 1;
  const totalParticipants = data?.totalParticipants ?? 0;

  return (
    <section
      aria-label="Same-test anonymous standings"
      className="pt-4 border-t border-white/10 space-y-3 min-w-0"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 text-xs font-bold text-white">
            <Users className="w-4 h-4 text-[#FF8C32] shrink-0" />
            <span>Same-Test Standings (Anonymous)</span>
            {status === 'ready' && (
              <span className="text-[11px] font-mono text-slate-400 font-semibold">
                ({totalParticipants})
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-400 flex items-center gap-1.5 leading-relaxed">
            <Lock className="w-3 h-3 shrink-0 text-emerald-400" />
            <span>
              Privacy-protected: only rank, score, score %, and percentile are shown — no emails, IDs, or answers.
            </span>
          </p>
        </div>

        <button
          type="button"
          disabled={status === 'loading'}
          onClick={() => void loadPage(page, { force: true })}
          className="self-start sm:self-auto px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-50 border border-white/10 text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 min-h-[34px]"
        >
          <RefreshCw className={`w-3 h-3 text-[#FF8C32] ${status === 'loading' ? 'animate-spin' : ''}`} />
          <span>Refresh List</span>
        </button>
      </div>

      {status === 'error' && errorMessage && (
        <div
          role="alert"
          className="p-3 rounded-xl border border-rose-500/35 bg-rose-950/35 text-xs text-rose-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span className="break-words">{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadPage(page, { force: true })}
            className="px-3 py-1.5 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {status === 'loading' && !data && (
        <div className="p-4 rounded-xl bg-slate-950/50 border border-white/5 text-xs text-slate-400 text-center">
          Loading same-test standings…
        </div>
      )}

      {data && data.entries.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-slate-950/60 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[320px]">
              <thead className="bg-white/5 text-[10px] uppercase tracking-wider text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">Rank</th>
                  <th className="py-2.5 px-3 font-semibold">Candidate</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Score</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Score %</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Percentile</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {data.entries.map((entry, idx) => (
                  <tr
                    key={`${data.testId}-${data.page}-${entry.rank}-${entry.isSelf ? 'self' : idx}`}
                    className={
                      entry.isSelf
                        ? 'bg-[#FF8C32]/15 text-white font-semibold'
                        : 'text-slate-200 hover:bg-white/[0.03]'
                    }
                  >
                    <td className="py-2.5 px-3 font-mono font-bold text-[#FF8C32] whitespace-nowrap">
                      #{entry.rank}
                    </td>
                    <td className="py-2.5 px-3 break-words">
                      {entry.isSelf ? (
                        <span className="inline-flex items-center gap-1.5 text-white font-bold">
                          <span>You</span>
                        </span>
                      ) : (
                        <span className="text-slate-300">{entry.label}</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-right whitespace-nowrap">
                      {entry.obtainedMarks} / {entry.maxMarks}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-right text-emerald-300 whitespace-nowrap">
                      {formatScorePercentage(entry.scorePercentage)}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-right text-sky-300 whitespace-nowrap">
                      {formatStandingPercentile(entry.percentile)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="px-3 py-2.5 border-t border-white/10 bg-white/[0.02] flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                disabled={page <= 1 || status === 'loading'}
                onClick={() => setPage(p => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed border border-white/10 text-slate-200 font-semibold inline-flex items-center gap-1 cursor-pointer min-h-[34px]"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Previous</span>
              </button>

              <span className="font-mono text-[11px] text-slate-300">
                Page {page} of {totalPages}
              </span>

              <button
                type="button"
                disabled={page >= totalPages || status === 'loading'}
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed border border-white/10 text-slate-200 font-semibold inline-flex items-center gap-1 cursor-pointer min-h-[34px]"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {status === 'ready' && data && data.entries.length === 0 && (
        <div className="p-4 rounded-xl bg-slate-950/50 border border-white/5 text-xs text-slate-400 text-center">
          No eligible submitted standings available for this test yet.
        </div>
      )}
    </section>
  );
};
