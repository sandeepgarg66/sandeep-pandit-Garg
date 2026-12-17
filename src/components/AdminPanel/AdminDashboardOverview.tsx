import React, { useState } from 'react';
import {
  Users,
  GraduationCap,
  FileCheck2,
  AlertTriangle,
  Award,
  Database,
  ArrowRight,
  CheckCircle2,
  Activity,
  ShieldCheck,
  Zap,
  Shield,
  Clock,
  Ban,
  UserCheck,
  RefreshCw,
  Server
} from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { AdminTab } from './AdminSidebar';
import {
  DirectoryRoleFilter,
  DirectoryStatusFilter,
  computeUserManagementStats
} from '../../lib/roleManagementRules';
import { calculateTestTotalMarks } from '../../lib/questionMarks';
import {
  evaluateEducatorTestHealth,
  evaluateOfficialLaunchReadiness,
  summarizeLegacyMigrationWarnings
} from '../../lib/testEligibility';
import { normalizeOptionKey } from '../../lib/testAnswerKeys';

interface AdminDashboardOverviewProps {
  setActiveTab: (tab: AdminTab) => void;
  onOpenUserDirectory?: (roleFilter?: DirectoryRoleFilter, statusFilter?: DirectoryStatusFilter) => void;
}

export const AdminDashboardOverview: React.FC<AdminDashboardOverviewProps> = ({
  setActiveTab,
  onOpenUserDirectory
}) => {
  const {
    tests,
    teachers,
    questions,
    allStudents,
    allUsers,
    auditLogs,
    adminAllAttempts,
    dataLoading,
    dataError,
    isCatalogFromCache,
    officialExamServerStatus,
    retryExamServerCheck,
    approveTest,
    rejectTest,
    firebaseUser
  } = useQuiz();

  const [moderatingTestId, setModeratingTestId] = useState<string | null>(null);
  const [moderationError, setModerationError] = useState<string | null>(null);

  const pendingTests = tests.filter(t => t.status === 'Pending Approval');
  const pendingTeachers = teachers.filter(t => t.status === 'Pending');
  const userStats = computeUserManagementStats(allUsers, teachers);
  const launchReadiness = evaluateOfficialLaunchReadiness({
    tests,
    officialExamServerStatus,
    dataLoading,
    dataError
  });
  const legacySummary = summarizeLegacyMigrationWarnings(tests);

  const handleQuickApprove = async (testId: string) => {
    if (moderatingTestId) return;
    setModerationError(null);
    setModeratingTestId(testId);
    try {
      await approveTest(testId);
    } catch (err) {
      setModerationError(
        err instanceof Error ? err.message : 'Unable to approve and publish test.'
      );
    } finally {
      setModeratingTestId(null);
    }
  };

  const handleQuickReject = async (testId: string) => {
    if (moderatingTestId) return;
    setModerationError(null);
    setModeratingTestId(testId);
    try {
      await rejectTest(testId);
    } catch (err) {
      setModerationError(
        err instanceof Error ? err.message : 'Unable to reject test.'
      );
    } finally {
      setModeratingTestId(null);
    }
  };

  const openDirectory = (roleFilter: DirectoryRoleFilter = 'all', statusFilter: DirectoryStatusFilter = 'all') => {
    if (onOpenUserDirectory) {
      onOpenUserDirectory(roleFilter, statusFilter);
    } else {
      setActiveTab('users');
    }
  };

  return (
    <div className="space-y-8">
      {/* Top Welcome Banner */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-white/10 relative overflow-hidden">
        <div className="absolute -right-16 -top-16 w-64 h-64 bg-gradient-to-br from-[#FF8C32]/20 to-purple-600/20 rounded-full blur-3xl pointer-events-none" />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="text-[10px] font-extrabold uppercase tracking-widest text-[#FF8C32] bg-[#FF8C32]/10 px-2.5 py-0.5 rounded-full border border-[#FF8C32]/30">
                Institutional Administration
              </span>
              <span className="text-xs text-slate-400 font-mono">Sanskar-X-NarutoQuiz</span>
            </div>
            <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-white">
              Welcome, {firebaseUser?.displayName ? `${firebaseUser.displayName}` : 'Institutional Administrator'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
              Complete institutional oversight, teacher verification, question curation, 5-option OMR enforcement, and real-time candidate examination tracking.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => openDirectory('all', 'all')}
              className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-bold text-xs shadow-lg transition flex items-center gap-2 cursor-pointer"
            >
              <UserCheck className="w-4 h-4 text-[#FF8C32]" />
              <span>User Directory ({userStats.totalUsers})</span>
            </button>
            <button
              onClick={() => setActiveTab('approvals')}
              className="px-4 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-500 text-slate-950 font-bold text-xs shadow-lg transition flex items-center gap-2 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Review Pending ({pendingTests.length})</span>
            </button>
            <button
              onClick={() => setActiveTab('questions')}
              className="px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs shadow-lg transition flex items-center gap-2 cursor-pointer"
            >
              <Database className="w-4 h-4" />
              <span>Question Bank</span>
            </button>
          </div>
        </div>
      </div>

      {/* USER MANAGEMENT Live Firebase Statistics */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xs font-extrabold uppercase tracking-widest text-[#FF8C32]">
              USER MANAGEMENT
            </h2>
            <p className="text-[11px] text-slate-400">
              Live Firebase Firestore directory metrics — click any card to inspect users
            </p>
          </div>
          <button
            onClick={() => openDirectory('all', 'all')}
            className="text-xs text-[#FF8C32] hover:underline font-semibold flex items-center gap-1 cursor-pointer"
          >
            <span>Open Complete Directory</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
          <button
            onClick={() => openDirectory('all', 'all')}
            className="glass-card p-4 rounded-2xl border border-white/10 hover:border-[#FF8C32]/50 text-left space-y-1 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-[10px] font-bold uppercase">Total Users</span>
              <Users className="w-4 h-4 text-slate-300" />
            </div>
            <div className="text-2xl font-mono font-extrabold text-white">{userStats.totalUsers}</div>
            <div className="text-[10px] text-slate-400">Registered accounts</div>
          </button>

          <button
            onClick={() => openDirectory('student', 'all')}
            className="glass-card p-4 rounded-2xl border border-white/10 hover:border-emerald-500/40 text-left space-y-1 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-[10px] font-bold uppercase">Total Students</span>
              <UserCheck className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-mono font-extrabold text-emerald-300">{userStats.totalStudents}</div>
            <div className="text-[10px] text-slate-400">Verified candidates</div>
          </button>

          <button
            onClick={() => openDirectory('teacher', 'all')}
            className="glass-card p-4 rounded-2xl border border-white/10 hover:border-sky-500/40 text-left space-y-1 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-[10px] font-bold uppercase">Total Teachers</span>
              <GraduationCap className="w-4 h-4 text-sky-400" />
            </div>
            <div className="text-2xl font-mono font-extrabold text-sky-300">{userStats.totalTeachers}</div>
            <div className="text-[10px] text-slate-400">Approved educators</div>
          </button>

          <button
            onClick={() => openDirectory('admin', 'all')}
            className="glass-card p-4 rounded-2xl border border-white/10 hover:border-purple-500/40 text-left space-y-1 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-[10px] font-bold uppercase">Total Admins</span>
              <Shield className="w-4 h-4 text-purple-400" />
            </div>
            <div className="text-2xl font-mono font-extrabold text-purple-300">{userStats.totalAdmins}</div>
            <div className="text-[10px] text-slate-400">Platform governance</div>
          </button>

          <button
            onClick={() => setActiveTab('teachers')}
            className="glass-card p-4 rounded-2xl border border-amber-500/20 hover:border-amber-400/50 text-left space-y-1 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-[10px] font-bold uppercase">Pending Teacher Requests</span>
              <Clock className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-2xl font-mono font-extrabold text-amber-300">
              {userStats.pendingTeacherRequests}
            </div>
            <div className="text-[10px] text-amber-300/80">Awaiting approval</div>
          </button>

          <button
            onClick={() => openDirectory('all', 'Suspended')}
            className="glass-card p-4 rounded-2xl border border-rose-500/20 hover:border-rose-400/50 text-left space-y-1 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-[10px] font-bold uppercase">Suspended Users</span>
              <Ban className="w-4 h-4 text-rose-400" />
            </div>
            <div className="text-2xl font-mono font-extrabold text-rose-300">
              {userStats.suspendedUsers}
            </div>
            <div className="text-[10px] text-slate-400">Blocked accounts</div>
          </button>
        </div>
      </section>

      {/* 8 Metric Cards Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">Candidates</span>
            <Users className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-mono font-extrabold text-white">{allStudents.length}</div>
          <div className="text-[10px] text-emerald-400 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            {allStudents.filter(s => s.status === 'Active').length} Active
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">Educators</span>
            <GraduationCap className="w-4 h-4 text-purple-400" />
          </div>
          <div className="text-2xl font-mono font-extrabold text-purple-300">{teachers.length}</div>
          <div className="text-[10px] text-slate-400">
            {pendingTeachers.length > 0 ? (
              <span className="text-amber-400 font-bold">{pendingTeachers.length} awaiting review</span>
            ) : (
              'All approved'
            )}
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">Published Tests</span>
            <FileCheck2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-mono font-extrabold text-emerald-400">
            {launchReadiness.readyPublishedCount}
          </div>
          <div className="text-[10px] text-slate-400">
            {launchReadiness.totalPublishedDocsCount !== launchReadiness.readyPublishedCount
              ? `${launchReadiness.totalPublishedDocsCount} published doc(s) • ${launchReadiness.readyPublishedCount} candidate-eligible`
              : 'Active in student catalog'}
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">Pending Approvals</span>
            <AlertTriangle className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-mono font-extrabold text-amber-400">{pendingTests.length}</div>
          <div className="text-[10px] text-amber-300 font-medium">Teacher submissions</div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">Question Bank</span>
            <Database className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="text-2xl font-mono font-extrabold text-cyan-300">{questions.length}</div>
          <div className="text-[10px] text-slate-400">Verified A–D questions</div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">Test Attempts</span>
            <Award className="w-4 h-4 text-[#FF8C32]" />
          </div>
          <div className="text-2xl font-mono font-extrabold text-[#FF8C32]">
            {adminAllAttempts.length}
          </div>
          <div className="text-[10px] text-emerald-400">
            {adminAllAttempts.length >= 100 ? 'Latest 100 attempts • One attempt enforced' : 'One attempt enforced'}
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">System Engine</span>
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </div>
          <div className={`text-xl font-bold font-mono ${dataError ? 'text-rose-400' : dataLoading ? 'text-amber-300' : isCatalogFromCache ? 'text-amber-300' : 'text-emerald-400'}`}>
            {dataError ? 'DEGRADED' : dataLoading ? 'SYNCING' : isCatalogFromCache ? 'CACHED' : 'CONNECTED'}
          </div>
          <div className="text-[10px] text-slate-400">
            {dataError ? 'Firestore sync failed' : dataLoading ? 'Syncing Firestore collections' : isCatalogFromCache ? 'Showing offline cached snapshot' : 'Live Firestore synced'}
          </div>
        </div>

        <div className="glass-card p-5 rounded-2xl border border-white/5 space-y-1 hover:border-[#FF8C32]/30 transition">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400 uppercase">Option E Rule</span>
            <Zap className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-xl font-bold text-amber-300 font-mono">OMR 5-OPT</div>
          <div className="text-[10px] text-slate-400">0 penalty for E</div>
        </div>
      </div>

      {/* Official Launch Readiness & Legacy Key Migration Status */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div
          className={`glass-panel p-5 rounded-2xl border flex flex-col justify-between gap-3 ${
            launchReadiness.overallStatus === 'server_unavailable'
              ? 'border-rose-500/35 bg-rose-950/15'
              : launchReadiness.overallStatus === 'no_published_tests'
              ? 'border-amber-500/35 bg-amber-950/10'
              : launchReadiness.overallStatus === 'ready'
              ? 'border-emerald-500/30 bg-emerald-950/10'
              : 'border-white/10'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Server
                  className={`w-4 h-4 ${
                    launchReadiness.serverStatus === 'unavailable'
                      ? 'text-rose-400'
                      : launchReadiness.serverStatus === 'ready'
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                />
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-300">
                  Official Launch Readiness
                </span>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                    launchReadiness.overallStatus === 'ready'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : launchReadiness.overallStatus === 'server_unavailable'
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                      : 'bg-amber-500/15 text-amber-200 border-amber-500/30'
                  }`}
                >
                  {launchReadiness.headline}
                </span>
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">{launchReadiness.detail}</p>
            </div>

            <button
              type="button"
              onClick={() => void retryExamServerCheck()}
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Recheck Server</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] pt-1">
            <div className="p-2 rounded-xl bg-black/25 border border-white/5">
              <div className="text-slate-400 text-[10px]">Grading Server</div>
              <div
                className={`font-mono font-bold ${
                  launchReadiness.serverStatus === 'ready'
                    ? 'text-emerald-300'
                    : launchReadiness.serverStatus === 'unavailable'
                    ? 'text-rose-300'
                    : 'text-amber-300'
                }`}
              >
                {launchReadiness.serverStatus === 'ready'
                  ? 'ONLINE'
                  : launchReadiness.serverStatus === 'unavailable'
                  ? 'OFFLINE'
                  : 'CHECKING'}
              </div>
            </div>
            <div className="p-2 rounded-xl bg-black/25 border border-white/5">
              <div className="text-slate-400 text-[10px]">Candidate-Ready</div>
              <div className="font-mono font-bold text-white">
                {launchReadiness.readyPublishedCount}
              </div>
            </div>
            <div className="p-2 rounded-xl bg-black/25 border border-white/5">
              <div className="text-slate-400 text-[10px]">Pending / Draft</div>
              <div className="font-mono font-bold text-amber-300">
                {launchReadiness.pendingApprovalCount} / {launchReadiness.draftCount}
              </div>
            </div>
            <div className="p-2 rounded-xl bg-black/25 border border-white/5">
              <div className="text-slate-400 text-[10px]">Outside Window</div>
              <div className="font-mono font-bold text-cyan-300">
                {launchReadiness.scheduledOutsideWindowCount}
              </div>
            </div>
          </div>
        </div>

        <div
          className={`glass-panel p-5 rounded-2xl border flex flex-col justify-between gap-3 ${
            legacySummary.totalUnmigratedCount > 0
              ? 'border-amber-500/35 bg-amber-500/10'
              : 'border-white/10'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={`w-4 h-4 ${
                    legacySummary.totalUnmigratedCount > 0 ? 'text-amber-300' : 'text-emerald-400'
                  }`}
                />
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-300">
                  Private Answer-Key Migration Status
                </span>
              </div>
              {legacySummary.totalUnmigratedCount > 0 ? (
                <p className="text-xs text-amber-100 leading-relaxed">
                  <strong>{legacySummary.totalUnmigratedCount}</strong> active test(s) still lack private server answer keys
                  {legacySummary.publishedHiddenCount > 0
                    ? ` (${legacySummary.publishedHiddenCount} marked Published but hidden from candidates)`
                    : ''}.
                  {' '}
                  {legacySummary.migratableFromInlineCount > 0
                    ? `${legacySummary.migratableFromInlineCount} can auto-migrate on Publish/Approve.`
                    : ''}
                  {legacySummary.missingKeysCompletelyCount > 0
                    ? ` ${legacySummary.missingKeysCompletelyCount} lack inline keys and require re-saving questions.`
                    : ''}
                </p>
              ) : (
                <p className="text-xs text-slate-300 leading-relaxed">
                  All active assessments have private server answer keys configured for official exam grading.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('tests')}
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold cursor-pointer transition"
            >
              Open Test Catalog
            </button>
            {legacySummary.pendingUnmigratedCount > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('approvals')}
                className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-amber-200 text-[11px] font-bold cursor-pointer transition"
              >
                Review Pending Legacy ({legacySummary.pendingUnmigratedCount})
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Two Column Layout: Pending Approvals & Recent Audit Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: Test Approvals Queue Quick View */}
        <div className="glass-panel p-6 rounded-3xl border border-white/10 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <h3 className="font-heading font-bold text-base text-white">
                  Test Approvals Queue
                </h3>
              </div>
              <button
                onClick={() => setActiveTab('approvals')}
                className="text-xs text-[#FF8C32] hover:underline flex items-center gap-1 cursor-pointer"
              >
                View all ({pendingTests.length}) <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {moderationError && (
              <div
                role="alert"
                className="mb-3 p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200 flex items-center justify-between gap-2"
              >
                <span>{moderationError}</span>
                <button
                  type="button"
                  onClick={() => setModerationError(null)}
                  className="text-[11px] font-bold text-rose-300 hover:text-white cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            {dataLoading && tests.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-white/5 border border-white/5 text-xs text-slate-400">
                Loading pending approvals…
              </div>
            ) : dataError && tests.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-rose-950/20 border border-rose-500/30 text-xs text-rose-200">
                {dataError}
              </div>
            ) : pendingTests.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-white/5 border border-white/5 space-y-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
                <div className="text-xs font-semibold text-white">Approvals Queue is Clear!</div>
                <div className="text-[11px] text-slate-400">All educator submissions have been reviewed and published.</div>
              </div>
            ) : (
              <div className="space-y-3">
                {pendingTests.slice(0, 3).map(test => {
                  const health = evaluateEducatorTestHealth(test);
                  const qCount = test.questions.length || Number(test.totalQuestions) || 0;
                  const hasInlineKeys =
                    Array.isArray(test.questions) &&
                    test.questions.length > 0 &&
                    test.questions.every(q => normalizeOptionKey(q.correctAnswer) !== null);
                  const isBlocked =
                    qCount === 0 ||
                    health.code === 'invalid_config' ||
                    (health.code === 'unmigrated_legacy' && !hasInlineKeys);
                  const isBusy = moderatingTestId === test.id;

                  return (
                  <div
                    key={test.id}
                    className="p-4 rounded-2xl bg-white/5 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-amber-500/40 transition"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[9px] font-bold uppercase text-amber-300 bg-amber-500/20 px-2 py-0.5 rounded">
                          {test.category}
                        </span>
                        <span className="text-[11px] text-slate-400">{test.subject}</span>
                        {health.code !== 'unpublished' && health.code !== 'ready' && (
                          <span
                            title={health.actionableHint}
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                              health.code === 'unmigrated_legacy' && hasInlineKeys
                                ? 'bg-amber-500/15 text-amber-200 border-amber-500/30'
                                : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            }`}
                          >
                            {health.code === 'unmigrated_legacy' && hasInlineKeys
                              ? 'Legacy — Auto-Migrates'
                              : health.label}
                          </span>
                        )}
                      </div>
                      <h4 className="font-heading font-bold text-sm text-white mt-1">
                        {test.title}
                      </h4>
                      <p className="text-[11px] text-slate-400">
                        By {test.teacherName || test.createdBy} • {qCount} Qs • {test.durationMinutes} mins • {calculateTestTotalMarks(test.questions, test.maxMarks)} marks
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => void handleQuickReject(test.id)}
                        disabled={moderatingTestId !== null}
                        className="px-3 py-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-900/50 disabled:opacity-40 disabled:cursor-not-allowed text-rose-300 text-xs font-semibold border border-rose-500/30 transition cursor-pointer"
                      >
                        {isBusy ? 'Working…' : 'Reject'}
                      </button>
                      <button
                        onClick={() => void handleQuickApprove(test.id)}
                        disabled={isBlocked || moderatingTestId !== null}
                        title={isBlocked ? health.actionableHint : 'Approve & Publish'}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold transition shadow cursor-pointer flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{isBusy ? 'Working…' : 'Approve'}</span>
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Traceable Audit Trail */}
        <div className="glass-panel p-6 rounded-3xl border border-white/10 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-purple-400" />
                <h3 className="font-heading font-bold text-base text-white">
                  Institutional Audit Trail
                </h3>
              </div>
              <button
                onClick={() => setActiveTab('logs')}
                className="text-xs text-purple-300 hover:underline flex items-center gap-1 cursor-pointer"
              >
                Audit history <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-3">
              {dataLoading && auditLogs.length === 0 ? (
                <div className="p-6 text-center rounded-2xl bg-white/5 border border-white/5 text-xs text-slate-400">
                  Loading audit logs…
                </div>
              ) : dataError && auditLogs.length === 0 ? (
                <div className="p-6 text-center rounded-2xl bg-rose-950/20 border border-rose-500/30 text-xs text-rose-200">
                  {dataError}
                </div>
              ) : auditLogs.length === 0 ? (
                <div className="p-6 text-center rounded-2xl bg-white/5 border border-white/5 text-xs text-slate-400">
                  No administrative audit events recorded yet.
                </div>
              ) : (
                auditLogs.slice(0, 4).map(log => (
                  <div
                    key={log.id}
                    className="p-3.5 rounded-2xl bg-white/5 border border-white/5 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-white">{log.actor}</span>
                        <span className="text-[10px] text-slate-400 font-mono">({log.actorRole})</span>
                      </div>
                      <div className="text-slate-300">{log.action}</div>
                      <div className="text-[10px] text-slate-400 font-mono">{log.target}</div>
                    </div>
                    <span className="text-[10px] text-slate-400 font-mono shrink-0">{log.timestamp}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
