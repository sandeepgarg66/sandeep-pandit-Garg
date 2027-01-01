import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, Trophy, Award, RefreshCw, AlertTriangle } from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import type { ImmutableAttemptScorecard } from '../../types/quiz';
import {
  getStudentFacingTestTitle,
  sanitizeStudentFacingError
} from '../../lib/studentMetrics';
import {
  buildImmutableAttemptScorecard,
  computePrivatePracticeScope,
  resolveOwnerCompletedAttempts
} from '../../lib/privatePracticeState';
import { fetchOfficialTestStandingViaApi } from '../../lib/examService';
import {
  createEmptyStandingCache,
  formatStandingPercentile,
  resolveVisibleStandingsForOwner,
  shouldCommitStandingResponse,
  type OwnerScopedStandingCacheEntry
} from '../../lib/testStanding';
import { computeAttemptScorecardMetrics } from '../../lib/scorecardMetrics';
import { parseStudentRankTarget } from '../../lib/routing';
import { ImmutableScorecardModal } from './ImmutableScorecardModal';
import { SelectedTestStandingsTable } from './SelectedTestStandingsTable';

const STANDING_MAX_CONCURRENCY = 2;

export const StudentPreviousRank: React.FC = () => {
  const {
    completedAttempts,
    tests,
    setActiveSection,
    selectedRankTarget,
    clearSelectedRankTarget,
    firebaseUser,
    verifiedRole,
    accountStatus,
    teacherStatus,
    officialExamServerStatus
  } = useQuiz();
  const [activeScorecard, setActiveScorecard] = useState<{
    card: ImmutableAttemptScorecard;
    topicHint?: string;
    percentile?: number | null;
  } | null>(null);
  const [verifiedScorecardsByTest, setVerifiedScorecardsByTest] = useState<
    Record<string, ImmutableAttemptScorecard>
  >({});
  const [expandedStandingsTestId, setExpandedStandingsTestId] = useState<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const focusedTargetKeyRef = useRef<string | null>(null);

  const effectiveRankTarget = useMemo(() => {
    if (selectedRankTarget) return selectedRankTarget;
    if (typeof window === 'undefined') return null;
    return parseStudentRankTarget(window.location.search, window.location.hash);
  }, [selectedRankTarget]);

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

  const allowedTestIds = useMemo(
    () => new Set(myAttempts.map(a => a.testId)),
    [myAttempts]
  );
  const allowedTestIdsKey = useMemo(
    () => Array.from(allowedTestIds).sort().join('|'),
    [allowedTestIds]
  );

  const [standingCache, setStandingCache] = useState<OwnerScopedStandingCacheEntry>(() =>
    createEmptyStandingCache(privateScope.ownerKey)
  );
  const [isRefreshingAll, setIsRefreshingAll] = useState(false);

  const requestEpochRef = useRef<number>(0);
  const activeOwnerRef = useRef<string | null>(privateScope.ownerKey);
  const allowedTestIdsRef = useRef<ReadonlySet<string>>(allowedTestIds);
  activeOwnerRef.current = privateScope.ownerKey;
  allowedTestIdsRef.current = allowedTestIds;

  const selectedTargetKey = effectiveRankTarget
    ? `${effectiveRankTarget.testId}|${effectiveRankTarget.attemptId || ''}`
    : '';

  // Reset expanded standings cohort whenever the selected rank target changes.
  useEffect(() => {
    setExpandedStandingsTestId(null);
  }, [selectedTargetKey]);

  // Reset standing & verified scorecard cache immediately whenever owner changes (zero cross-account leak)
  useEffect(() => {
    requestEpochRef.current += 1;
    setStandingCache(createEmptyStandingCache(privateScope.ownerKey));
    setVerifiedScorecardsByTest({});
    setExpandedStandingsTestId(null);
    setIsRefreshingAll(false);
  }, [privateScope.ownerKey]);

  const fetchStandingsForTests = useCallback(
    async (targetTestIds: string[], options?: { force?: boolean }) => {
      const ownerKey = activeOwnerRef.current;
      if (!ownerKey || targetTestIds.length === 0) return;
      if (officialExamServerStatus !== 'ready' && !options?.force) {
        setStandingCache(prev => {
          const base =
            prev.ownerKey === ownerKey ? prev.byTestId : {};
          const next = { ...base };
          for (const testId of targetTestIds) {
            if (!next[testId]?.standing) {
              next[testId] = {
                status: 'error',
                errorMessage:
                  officialExamServerStatus === 'checking'
                    ? 'सर्वर स्थिति की जांच हो रही है। (Checking standing service…)'
                    : 'लाइव रैंक सेवा अभी उपलब्ध नहीं है। (Live standing service is temporarily unavailable.)'
              };
            }
          }
          return { ownerKey, byTestId: next };
        });
        return;
      }

      const epoch = requestEpochRef.current;
      const uniqueIds = Array.from(new Set(targetTestIds)).filter(id =>
        allowedTestIdsRef.current.has(id)
      );
      if (uniqueIds.length === 0) return;

      setStandingCache(prev => {
        const base = prev.ownerKey === ownerKey ? { ...prev.byTestId } : {};
        for (const testId of uniqueIds) {
          base[testId] = {
            ...base[testId],
            status: 'loading',
            errorMessage: undefined
          };
        }
        return { ownerKey, byTestId: base };
      });

      const queue = [...uniqueIds];
      const workerCount = Math.min(STANDING_MAX_CONCURRENCY, queue.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (queue.length > 0) {
          const testId = queue.shift();
          if (!testId) break;
          try {
            const standing = await fetchOfficialTestStandingViaApi(testId, {
              expectedUid: ownerKey
            });
            if (
              !shouldCommitStandingResponse({
                requestEpoch: epoch,
                activeEpoch: requestEpochRef.current,
                requestOwnerKey: ownerKey,
                activeOwnerKey: activeOwnerRef.current,
                testId,
                allowedTestIds: allowedTestIdsRef.current
              })
            ) {
              return;
            }
            setStandingCache(prev => {
              if (prev.ownerKey !== ownerKey) return prev;
              return {
                ownerKey,
                byTestId: {
                  ...prev.byTestId,
                  [testId]: {
                    status: 'ready',
                    standing,
                    fetchedAtMs: Date.now()
                  }
                }
              };
            });
          } catch (err: unknown) {
            if (
              !shouldCommitStandingResponse({
                requestEpoch: epoch,
                activeEpoch: requestEpochRef.current,
                requestOwnerKey: ownerKey,
                activeOwnerKey: activeOwnerRef.current,
                testId,
                allowedTestIds: allowedTestIdsRef.current
              })
            ) {
              return;
            }
            const rawMsg = err instanceof Error ? err.message : '';
            const safeMsg = sanitizeStudentFacingError(
              rawMsg,
              'लाइव रैंक अभी लोड नहीं हो सकी। कृपया पुनः प्रयास करें। (Unable to load live standing right now.)'
            );
            setStandingCache(prev => {
              if (prev.ownerKey !== ownerKey) return prev;
              return {
                ownerKey,
                byTestId: {
                  ...prev.byTestId,
                  [testId]: {
                    status: 'error',
                    errorMessage: safeMsg,
                    fetchedAtMs: Date.now()
                  }
                }
              };
            });
          }
        }
      });

      await Promise.all(workers);
    },
    [officialExamServerStatus]
  );

  // Fetch live provisional standings automatically once per test on load / new submission / server recovery
  useEffect(() => {
    const ownerKey = privateScope.ownerKey;
    if (!ownerKey || allowedTestIds.size === 0) return;

    const currentVisible = resolveVisibleStandingsForOwner(
      standingCache,
      ownerKey,
      allowedTestIds
    );
    const idsToLoad = Array.from(allowedTestIds).filter(testId => {
      const existing = currentVisible[testId];
      if (!existing) return true;
      if (existing.status === 'error' && !existing.fetchedAtMs && officialExamServerStatus === 'ready') {
        return true;
      }
      return false;
    });

    if (idsToLoad.length > 0 && officialExamServerStatus !== 'checking') {
      void fetchStandingsForTests(idsToLoad);
    }
  }, [privateScope.ownerKey, allowedTestIdsKey, officialExamServerStatus]);

  useEffect(() => {
    return () => {
      requestEpochRef.current += 1;
    };
  }, []);

  const visibleStandings = useMemo(
    () => resolveVisibleStandingsForOwner(standingCache, privateScope.ownerKey, allowedTestIds),
    [standingCache, privateScope.ownerKey, allowedTestIds]
  );

  const handleRefreshAll = async () => {
    if (isRefreshingAll || allowedTestIds.size === 0) return;
    setIsRefreshingAll(true);
    try {
      await fetchStandingsForTests(Array.from(allowedTestIds), { force: true });
    } finally {
      setIsRefreshingAll(false);
    }
  };

  const realAttemptsList = myAttempts.map((att) => {
    const standingEntry = visibleStandings[att.testId];
    const standing = standingEntry?.status === 'ready' ? standingEntry.standing : undefined;
    const isLoadingStanding =
      !standingEntry || standingEntry.status === 'loading';
    const standingError =
      standingEntry?.status === 'error' ? standingEntry.errorMessage : undefined;
    const standingUnavailable = standing?.available === false;

    const hasStandingRank =
      standing?.available === true &&
      typeof standing.rank === 'number' &&
      standing.rank > 0;
    const hasStandingParticipants =
      standing?.available === true &&
      typeof standing.totalParticipants === 'number' &&
      standing.totalParticipants > 0;

    const matchedTopic = tests.find((t) => t.id === att.testId)?.topic;
    const verifiedServerCard =
      verifiedScorecardsByTest[att.testId]?.studentId === privateScope.ownerKey
        ? verifiedScorecardsByTest[att.testId]
        : null;
    const baseScorecard =
      verifiedServerCard ||
      buildImmutableAttemptScorecard(
        att,
        privateScope.ownerKey,
        accountStatus === 'Suspended'
      );
    const scorecard =
      baseScorecard && hasStandingRank && hasStandingParticipants
        ? {
            ...baseScorecard,
            rank: standing!.rank!,
            totalParticipants: standing!.totalParticipants!
          }
        : baseScorecard;

    const sourceMetrics = computeAttemptScorecardMetrics({
      correctCount: scorecard && 'correctCount' in scorecard ? scorecard.correctCount : att.correctCount,
      wrongCount: scorecard && 'wrongCount' in scorecard ? scorecard.wrongCount : att.wrongCount,
      unansweredCount:
        scorecard && 'unansweredCount' in scorecard ? scorecard.unansweredCount : att.unansweredCount,
      totalQuestions: scorecard?.totalQuestions,
      obtainedMarks:
        scorecard && typeof scorecard.obtainedMarks === 'number' && Number.isFinite(scorecard.obtainedMarks)
          ? scorecard.obtainedMarks
          : att.obtainedMarks,
      maxMarks:
        scorecard && typeof scorecard.maxMarks === 'number' && Number.isFinite(scorecard.maxMarks)
          ? scorecard.maxMarks
          : att.maxMarks
    });
    const rawPercentile = hasStandingRank ? standing!.percentile : null;

    return {
      attemptId: att.id,
      testId: att.testId,
      testName: getStudentFacingTestTitle({
        title: att.testTitle,
        subject: att.subject,
        topic: matchedTopic
      }),
      topicHint: matchedTopic,
      scorecard,
      rank: hasStandingRank ? standing!.rank! : null,
      totalParticipants: hasStandingParticipants ? standing!.totalParticipants! : null,
      percentile: rawPercentile,
      percentileLabel: hasStandingRank
        ? formatStandingPercentile(standing!.percentile)
        : null,
      isLoadingStanding,
      standingError,
      standingUnavailable,
      metrics: sourceMetrics,
      testDate: new Date(att.submittedAt).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      }),
      category: att.category
    };
  });

  const matchedTargetItem = useMemo(() => {
    if (!effectiveRankTarget) return null;
    if (effectiveRankTarget.attemptId) {
      const byAttempt = realAttemptsList.find(
        item => item.attemptId === effectiveRankTarget.attemptId && item.testId === effectiveRankTarget.testId
      );
      if (byAttempt) return byAttempt;
    }
    return realAttemptsList.find(item => item.testId === effectiveRankTarget.testId) || null;
  }, [effectiveRankTarget, realAttemptsList]);

  useEffect(() => {
    if (!effectiveRankTarget || !matchedTargetItem) {
      if (!effectiveRankTarget) {
        focusedTargetKeyRef.current = null;
      }
      return;
    }
    const targetKey = `${effectiveRankTarget.testId}|${effectiveRankTarget.attemptId || ''}|${matchedTargetItem.attemptId}`;
    if (focusedTargetKeyRef.current === targetKey) return;
    const node = cardRefs.current[matchedTargetItem.attemptId];
    if (!node) return;
    focusedTargetKeyRef.current = targetKey;
    const frame = window.requestAnimationFrame(() => {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      node.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [effectiveRankTarget, matchedTargetItem]);

  return (
    <div className="space-y-6 sm:space-y-8 max-w-6xl w-full min-w-0">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 min-w-0 w-full">
        <div className="min-w-0 w-full lg:flex-1">
          <div className="text-[11px] sm:text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 shrink-0" />
            <span>Live Provisional Standing Ledger</span>
          </div>
          <h2 className="font-heading text-xl sm:text-2xl lg:text-3xl font-extrabold text-white break-words leading-tight">
            My Previous Ranks & Percentiles
          </h2>
          <p className="text-xs text-slate-400 mt-1 break-words leading-relaxed">
            ये प्रत्येक टेस्ट की <strong className="text-slate-200">अस्थायी लाइव रैंक (Live Provisional Standing)</strong> है, जो केवल सबमिट किए गए आधिकारिक प्रयासों से सर्वर पर सुरक्षित रूप से निकाली जाती है। जब तक टेस्ट खुला है, नए प्रयास जुड़ने पर रैंक बदल सकती है।
          </p>
        </div>

        {realAttemptsList.length > 0 && (
          <button
            type="button"
            disabled={isRefreshingAll}
            onClick={() => void handleRefreshAll()}
            className="w-full lg:w-auto px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed border border-white/10 text-slate-200 font-semibold text-xs inline-flex items-center justify-center gap-2 shrink-0 min-h-[40px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#FF8C32] ${isRefreshingAll ? 'animate-spin' : ''}`} />
            <span>{isRefreshingAll ? 'रीफ़्रेश हो रहा है…' : 'Refresh / रीफ़्रेश करें'}</span>
          </button>
        )}
      </div>

      {/* Focused Deep-Link Context Notice */}
      {effectiveRankTarget && matchedTargetItem && (
        <div
          role="status"
          aria-live="polite"
          className="p-3.5 sm:p-4 rounded-2xl border border-[#FF8C32]/40 bg-[#FF8C32]/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <span className="text-[10px] uppercase tracking-wider font-bold text-[#FF8C32] block">
              Selected Assessment Standing / चयनित टेस्ट की रैंक
            </span>
            <p className="text-xs text-slate-100 break-words leading-relaxed">
              Showing live provisional standing for <strong className="text-white">{matchedTargetItem.testName}</strong>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {matchedTargetItem.scorecard && (
              <button
                type="button"
                onClick={() =>
                  setActiveScorecard({
                    card: matchedTargetItem.scorecard!,
                    topicHint: matchedTargetItem.topicHint,
                    percentile: matchedTargetItem.percentile
                  })
                }
                className="px-3.5 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer min-h-[38px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Award className="w-3.5 h-3.5 shrink-0" />
                <span>Open Scorecard</span>
              </button>
            )}
            <button
              type="button"
              onClick={clearSelectedRankTarget}
              className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 font-semibold text-xs cursor-pointer min-h-[38px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
            >
              Show All
            </button>
          </div>
        </div>
      )}

      {effectiveRankTarget && !matchedTargetItem && realAttemptsList.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="p-3.5 sm:p-4 rounded-2xl border border-amber-400/35 bg-amber-950/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0"
        >
          <p className="text-xs text-amber-100 break-words leading-relaxed min-w-0 flex-1">
            यह चयनित टेस्ट आपके सबमिट किए गए आधिकारिक प्रयासों में नहीं मिला। (The linked test was not found in your submitted official attempts.)
          </p>
          <button
            type="button"
            onClick={clearSelectedRankTarget}
            className="w-full sm:w-auto px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-semibold text-xs cursor-pointer shrink-0 min-h-[38px]"
          >
            Clear filter
          </button>
        </div>
      )}

      {/* Historical Cards Grid or Empty State */}
      {realAttemptsList.length === 0 ? (
        <div className="glass-card p-8 sm:p-14 rounded-3xl border border-white/10 text-center max-w-lg mx-auto space-y-4">
          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto shadow-inner">
            <Trophy className="w-7 h-7 sm:w-8 sm:h-8 opacity-80" />
          </div>
          <div className="space-y-1.5">
            <h3 className="font-heading font-bold text-base sm:text-lg text-white break-words">
              अभी कोई सबमिट किया गया टेस्ट नहीं है / No completed attempts yet
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed max-w-sm mx-auto break-words">
              जब आप New Tests से कोई आधिकारिक परीक्षा सबमिट करेंगे, तो आपकी लाइव अस्थायी रैंक, पर्सेंटाइल और स्कोरकार्ड यहाँ दिखाई देंगे।
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveSection('student-new-tests')}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow transition cursor-pointer min-h-[42px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            Explore Available Tests
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {realAttemptsList.map((item) => {
            const isTargeted = matchedTargetItem?.attemptId === item.attemptId;
            return (
            <div
              key={item.attemptId}
              id={`rank-card-${item.testId}`}
              ref={el => {
                cardRefs.current[item.attemptId] = el;
              }}
              tabIndex={-1}
              aria-current={isTargeted ? 'true' : undefined}
              className={`glass-card p-4 sm:p-6 rounded-2xl border transition space-y-4 min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32] ${
                isTargeted
                  ? 'border-[#FF8C32] ring-2 ring-[#FF8C32]/45 bg-[#FF8C32]/[0.05]'
                  : 'border-white/10 hover:border-[#FF8C32]/30'
              }`}
            >
              <div className="flex flex-col gap-3.5 min-w-0 w-full">
                {/* Full-width test title row so long titles never crowd rank or scorecard */}
                <div className="space-y-1.5 min-w-0 w-full">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    {isTargeted && (
                      <span className="text-[10px] uppercase font-bold text-slate-950 bg-[#FF8C32] px-2 py-0.5 rounded">
                        Selected Test
                      </span>
                    )}
                    <span className="text-[10px] uppercase font-bold text-[#FF8C32] bg-[#FF8C32]/10 px-2 py-0.5 rounded">
                      {item.category}
                    </span>
                    <span className="text-[11px] sm:text-xs text-slate-400 font-mono">{item.testDate}</span>
                    {item.rank !== null && (
                      <span className="text-[10px] font-semibold text-amber-200 bg-amber-500/10 border border-amber-400/25 px-2 py-0.5 rounded">
                        अस्थायी लाइव / Provisional
                      </span>
                    )}
                  </div>
                  <h3 className="font-heading font-bold text-base sm:text-lg text-white break-words whitespace-normal min-w-0 w-full leading-snug">
                    {item.testName}
                  </h3>
                </div>

                {/* Rank Callout + Scorecard Action stacked neatly below title */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3 w-full min-w-0">
                  <div className="flex items-center gap-3 bg-slate-900/90 px-3.5 py-2.5 rounded-xl border border-white/10 min-w-0 sm:flex-1">
                    <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                      <Trophy className="w-4 h-4 sm:w-5 sm:h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="text-[10px] text-slate-400 uppercase font-semibold block break-words">
                        Test Standing (Provisional)
                      </span>
                      <div className="font-mono text-sm sm:text-base font-extrabold text-white break-words">
                        {item.rank !== null && item.totalParticipants !== null ? (
                          <>
                            Rank <span className="text-[#FF8C32]">#{item.rank}</span> / {item.totalParticipants}
                          </>
                        ) : item.isLoadingStanding ? (
                          <span className="text-xs font-sans font-semibold text-slate-300">
                            गणना हो रही है… / Loading…
                          </span>
                        ) : item.standingUnavailable ? (
                          <span className="text-xs font-sans font-semibold text-amber-300">
                            अभी उपलब्ध नहीं / Temporarily unavailable
                          </span>
                        ) : (
                          <span className="text-xs font-sans font-semibold text-rose-300">
                            लोड नहीं हुई / Unavailable
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {item.scorecard && (
                    <button
                      type="button"
                      onClick={() =>
                        setActiveScorecard({
                          card: item.scorecard!,
                          topicHint: item.topicHint,
                          percentile: item.percentile
                        })
                      }
                      className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-[#FF8C32]/15 hover:bg-[#FF8C32]/25 border border-[#FF8C32]/30 text-[#FF8C32] font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition shrink-0 min-h-[42px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
                    >
                      <Award className="w-4 h-4 shrink-0" />
                      <span>Scorecard</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Error / Retry or Cohort Cap Notice */}
              {item.standingError && !item.isLoadingStanding && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-rose-500/35 bg-rose-950/35 text-xs text-rose-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span className="break-words leading-relaxed">{item.standingError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchStandingsForTests([item.testId], { force: true })}
                    className="w-full sm:w-auto px-3.5 py-2 rounded-lg bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer min-h-[38px]"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry / पुनः प्रयास करें</span>
                  </button>
                </div>
              )}

              {item.standingUnavailable && !item.isLoadingStanding && (
                <div className="p-3 rounded-xl border border-amber-400/30 bg-amber-950/25 text-xs text-amber-100 break-words leading-relaxed">
                  अभी इस टेस्ट की अस्थायी लाइव रैंक अस्थायी रूप से उपलब्ध नहीं है। आपका स्कोर सुरक्षित है — कृपया थोड़ी देर बाद रीफ़्रेश करें।
                </div>
              )}

              {/* Metrics Breakdown Grid: distinctly separates all four authoritative metrics */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3 pt-3 border-t border-white/5 text-xs min-w-0">
                <div className="p-3 rounded-xl bg-white/5 space-y-0.5 min-w-0">
                  <span className="text-[10px] text-slate-400 uppercase block font-semibold leading-snug break-words">
                    Correct / Total • सही / कुल प्रश्न
                  </span>
                  <span className="font-mono font-bold text-white text-sm break-words block">
                    {item.metrics.correctTotalDisplay}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-white/5 space-y-0.5 min-w-0">
                  <span className="text-[10px] text-slate-400 uppercase block font-semibold leading-snug break-words">
                    Marks &amp; Score % • अंक व स्कोर %
                  </span>
                  <span className="font-mono font-bold text-[#FF8C32] text-sm break-words block">
                    {item.metrics.marksDisplay}{' '}
                    <span className="text-emerald-400">({item.metrics.scorePercentDisplay})</span>
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-white/5 space-y-0.5 min-w-0">
                  <span className="text-[10px] text-slate-400 uppercase block font-semibold leading-snug break-words">
                    Attempted accuracy • हल सटीकता
                  </span>
                  <span className="font-mono font-bold text-sky-400 text-sm break-words block">
                    {item.metrics.attemptedAccuracyDisplay}
                  </span>
                  {item.metrics.attemptedAccuracyNote && (
                    <span className="text-[10px] text-slate-400 block leading-snug break-words">
                      {item.metrics.attemptedAccuracyNote}
                    </span>
                  )}
                </div>
                <div className="p-3 rounded-xl bg-white/5 space-y-0.5 min-w-0">
                  <span className="text-[10px] text-slate-400 uppercase block font-semibold leading-snug break-words">
                    Percentile • पर्सेंटाइल
                  </span>
                  <span className="font-mono font-bold text-amber-300 text-sm break-words block">
                    {item.percentileLabel !== null
                      ? item.percentileLabel
                      : item.isLoadingStanding
                      ? '…'
                      : '—'}
                  </span>
                </div>
              </div>

              {/* Paginated Same-Test Anonymous Standings (fetched/mounted only on explicit click) */}
              {expandedStandingsTestId === item.testId ? (
                <div className="space-y-2">
                  <SelectedTestStandingsTable
                    testId={item.testId}
                    ownerKey={privateScope.ownerKey}
                    canFetch={privateScope.canAccessPrivateRecords && allowedTestIds.has(item.testId)}
                    isServerReady={officialExamServerStatus === 'ready'}
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setExpandedStandingsTestId(null)}
                      className="w-full sm:w-auto px-3.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 font-semibold text-[11px] cursor-pointer transition min-h-[34px]"
                    >
                      Hide Same-Test Standings
                    </button>
                  </div>
                </div>
              ) : (
                <div className="pt-2 border-t border-white/5">
                  <button
                    type="button"
                    onClick={() => setExpandedStandingsTestId(item.testId)}
                    className="w-full sm:w-auto px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-semibold text-xs cursor-pointer transition min-h-[38px]"
                  >
                    View Same-Test Standings
                  </button>
                </div>
              )}
            </div>
          );
          })}
        </div>
      )}

      <ImmutableScorecardModal
        scorecard={
          activeScorecard && privateScope.ownerKey === activeScorecard.card.studentId
            ? activeScorecard.card
            : null
        }
        topicHint={activeScorecard?.topicHint}
        percentile={activeScorecard?.percentile}
        onServerCardVerified={verified => {
          if (verified.studentId !== privateScope.ownerKey) return;
          setVerifiedScorecardsByTest(prev => ({
            ...prev,
            [verified.testId]: verified
          }));
        }}
        onClose={() => setActiveScorecard(null)}
      />
    </div>
  );
};
