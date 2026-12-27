import type {
  AdminAuditLog,
  LeaderboardEntry,
  LeaderboardEntryDoc,
  NotificationAnnouncement,
  PlatformSettings,
  TeacherProfile,
  TestAttempt,
  UserAccount
} from '../types/quiz.ts';

export type AuthMetadataRecord = Record<string, { lastSignInTime?: string; creationTime?: string }>;

export interface AdminDirectoryRuntimeState {
  authEpoch: number;
  currentUid: string | null;
  verifiedRole: 'admin' | 'teacher' | 'student' | null;
  accountStatus: 'Active' | 'Suspended' | null;
  activeRefreshId: number;
}

export interface AdminDirectorySessionSnapshot {
  authEpoch: number;
  uid: string;
  verifiedRole: 'admin';
  accountStatus: 'Active' | null;
  refreshId: number;
}

export interface AdminDirectoryStagedResult<TStudent> {
  users: UserAccount[];
  teachers: TeacherProfile[];
  students: TStudent[];
  attempts: TestAttempt[];
  auditLogs: AdminAuditLog[];
  notifications: NotificationAnnouncement[] | null;
  leaderboardDocs: LeaderboardEntryDoc[];
  rankByStudentId: Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints?: number }>;
  adminSdkConfigured: boolean;
  authMetadata: AuthMetadataRecord;
}

export function isActiveAdminSession(
  state: Pick<AdminDirectoryRuntimeState, 'currentUid' | 'verifiedRole' | 'accountStatus'>
): boolean {
  return Boolean(state.currentUid && state.verifiedRole === 'admin' && state.accountStatus !== 'Suspended');
}

export function isAdminDirectoryRefreshValid(
  captured: AdminDirectorySessionSnapshot,
  current: AdminDirectoryRuntimeState
): boolean {
  return (
    isActiveAdminSession(current) &&
    current.currentUid === captured.uid &&
    current.authEpoch === captured.authEpoch &&
    current.activeRefreshId === captured.refreshId
  );
}

export function shouldRunPostMutationAdminRefresh(params: {
  startAuthEpoch: number;
  startUid: string | null;
  current: Pick<AdminDirectoryRuntimeState, 'authEpoch' | 'currentUid' | 'verifiedRole' | 'accountStatus'>;
}): boolean {
  const { startAuthEpoch, startUid, current } = params;
  return Boolean(
    startUid &&
      current.authEpoch === startAuthEpoch &&
      current.currentUid === startUid &&
      isActiveAdminSession(current)
  );
}

export interface RunGuardedAdminDirectoryRefreshParams<TStudent> {
  getRuntimeState: () => AdminDirectoryRuntimeState;
  beginRefresh: () => number;
  getFallbackAttempts: () => TestAttempt[];
  getFallbackLeaderboardDocs: () => LeaderboardEntryDoc[];
  getPlatformSettings: () => PlatformSettings;
  loadAuthMetadata: () => Promise<{ adminSdkConfigured: boolean; metadata: AuthMetadataRecord }>;
  fetchUsers: () => Promise<UserAccount[]>;
  fetchTeachers: () => Promise<TeacherProfile[]>;
  fetchAuditLogs: () => Promise<AdminAuditLog[]>;
  fetchNotifications: () => Promise<NotificationAnnouncement[] | null>;
  fetchAttempts: () => Promise<TestAttempt[]>;
  fetchLeaderboardDocs: () => Promise<LeaderboardEntryDoc[]>;
  computeLeaderboards: (
    docs: LeaderboardEntryDoc[],
    settings: PlatformSettings
  ) => {
    daily: LeaderboardEntry[];
    weekly: LeaderboardEntry[];
    monthly?: LeaderboardEntry[];
    global: LeaderboardEntry[];
    rankByStudentId: Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints?: number }>;
  };
  fetchStudents: (args: {
    attempts: TestAttempt[];
    rankByStudentId: Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints?: number }>;
    leaderboardDocs: LeaderboardEntryDoc[];
  }) => Promise<TStudent[]>;
  publish: (staged: AdminDirectoryStagedResult<TStudent>) => void;
}

export type AdminDirectoryRefreshOutcome =
  | { status: 'skipped_unauthorized' }
  | { status: 'stale_ignored' }
  | { status: 'published'; refreshId: number };

/**
 * Stages all admin directory reads off-state and publishes them atomically only when
 * the caller's auth epoch, UID, active admin role/status, and refresh ordering still match.
 */
export async function runGuardedAdminDirectoryRefresh<TStudent>(
  params: RunGuardedAdminDirectoryRefreshParams<TStudent>
): Promise<AdminDirectoryRefreshOutcome> {
  const startState = params.getRuntimeState();
  if (!isActiveAdminSession(startState) || !startState.currentUid) {
    return { status: 'skipped_unauthorized' };
  }

  const refreshId = params.beginRefresh();
  const captured: AdminDirectorySessionSnapshot = {
    authEpoch: startState.authEpoch,
    uid: startState.currentUid,
    verifiedRole: 'admin',
    accountStatus: startState.accountStatus === 'Active' ? 'Active' : null,
    refreshId
  };

  const isStillValid = () => isAdminDirectoryRefreshValid(captured, params.getRuntimeState());

  const [realUsers, realTeachers, realLogs, realNotifs, allAttempts, lbDocs, authMeta] =
    await Promise.all([
      params.fetchUsers(),
      params.fetchTeachers(),
      params.fetchAuditLogs(),
      params.fetchNotifications(),
      params.fetchAttempts().catch(() => params.getFallbackAttempts()),
      params.fetchLeaderboardDocs().catch(() => params.getFallbackLeaderboardDocs()),
      params.loadAuthMetadata().catch(() => ({ adminSdkConfigured: false, metadata: {} }))
    ]);

  if (!isStillValid()) {
    return { status: 'stale_ignored' };
  }

  const stagedLeaderboardDocs = lbDocs || [];
  const stagedAttempts = allAttempts || [];
  const computedBoards = params.computeLeaderboards(
    stagedLeaderboardDocs,
    params.getPlatformSettings()
  );

  const realStudents = await params.fetchStudents({
    attempts: stagedAttempts,
    rankByStudentId: computedBoards.rankByStudentId,
    leaderboardDocs: stagedLeaderboardDocs
  });

  if (!isStillValid()) {
    return { status: 'stale_ignored' };
  }

  params.publish({
    users: realUsers || [],
    teachers: realTeachers || [],
    students: realStudents || [],
    attempts: stagedAttempts,
    auditLogs: realLogs || [],
    notifications: realNotifs ?? null,
    leaderboardDocs: stagedLeaderboardDocs,
    rankByStudentId: computedBoards.rankByStudentId,
    adminSdkConfigured: authMeta.adminSdkConfigured,
    authMetadata: authMeta.metadata || {}
  });

  return { status: 'published', refreshId };
}
