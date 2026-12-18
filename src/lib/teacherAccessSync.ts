import {
  resolveAccountAccessState,
  type AccountAccessResolution,
  type TeacherApprovalState
} from './authConfig.ts';

export interface LiveAccessSnapshotState {
  userDocLoaded: boolean;
  userDoc: Record<string, unknown> | null;
  userDocLoadFailed: boolean;
  teacherProfileLoaded: boolean;
  teacherProfileExists: boolean;
  teacherProfileDoc: Record<string, unknown> | null;
  teacherProfileLoadFailed: boolean;
}

export function createAccessSnapshotState(): LiveAccessSnapshotState {
  return {
    userDocLoaded: false,
    userDoc: null,
    userDocLoadFailed: false,
    teacherProfileLoaded: false,
    teacherProfileExists: false,
    teacherProfileDoc: null,
    teacherProfileLoadFailed: false
  };
}

function parseTeacherApproval(raw: unknown): TeacherApprovalState {
  if (raw === 'Approved' || raw === 'Pending' || raw === 'Rejected' || raw === 'Suspended') {
    return raw;
  }
  return null;
}

function pickMostRestrictiveNonApprovedStatus(
  userStatus: TeacherApprovalState,
  profileStatus: TeacherApprovalState
): Exclude<TeacherApprovalState, 'Approved' | null> {
  if (userStatus === 'Suspended' || profileStatus === 'Suspended') return 'Suspended';
  if (userStatus === 'Rejected' || profileStatus === 'Rejected') return 'Rejected';
  return 'Pending';
}

/**
 * Computes the effective `teacherStatus` strictly matching `firestore.rules`
 * (`isTeacherProfileApproved` / `isApprovedTeacherUid`):
 *
 * - For `role === 'teacher'`:
 *   - Inactive (`accountStatus === 'Suspended'`) accounts can never be `Approved`.
 *   - Unloaded or failed `teacherProfiles/{uid}` snapshots fail closed (never `Approved`).
 *   - If `teacherProfiles/{uid}` exists: BOTH `teacherProfile.status == 'Approved'` AND
 *     `userDoc.get('teacherApprovalStatus', 'Approved') == 'Approved'` (absent key only;
 *     explicit `null`, `'None'`, `'Pending'`, `'Rejected'`, `'Suspended'` deny approval).
 *   - If `teacherProfiles/{uid}` does NOT exist: `userDoc.teacherApprovalStatus == 'Approved'`.
 * - For `role === 'student'`:
 *   - Never returns `'Approved'`, even if a stale `teacherProfiles/{uid}` says `'Approved'`.
 *   - Preserves `'Pending'`, `'Rejected'`, or `'Suspended'` for pending-teacher student access
 *     and status messaging.
 */
export function reconcileLiveTeacherStatus(params: {
  role: 'admin' | 'teacher' | 'student' | null;
  accountStatus: 'Active' | 'Suspended';
  userDoc: Record<string, unknown> | null;
  teacherProfileLoaded: boolean;
  teacherProfileExists: boolean;
  teacherProfileDoc: Record<string, unknown> | null;
  teacherProfileLoadFailed?: boolean;
}): TeacherApprovalState {
  const {
    role,
    accountStatus,
    userDoc,
    teacherProfileLoaded,
    teacherProfileExists,
    teacherProfileDoc,
    teacherProfileLoadFailed = false
  } = params;

  if (role === 'admin' || role === null) {
    return null;
  }

  const hasUserApprovalField =
    userDoc !== null &&
    Object.prototype.hasOwnProperty.call(userDoc, 'teacherApprovalStatus') &&
    userDoc.teacherApprovalStatus !== undefined;
  const rawUserApproval = hasUserApprovalField ? userDoc.teacherApprovalStatus : undefined;
  const userStatus = parseTeacherApproval(rawUserApproval);
  const profileStatus =
    teacherProfileLoaded && teacherProfileExists && !teacherProfileLoadFailed
      ? parseTeacherApproval(teacherProfileDoc?.status)
      : null;

  if (role === 'student') {
    if (accountStatus === 'Suspended') return 'Suspended';
    if (userStatus === 'Suspended' || profileStatus === 'Suspended') return 'Suspended';
    if (userStatus === 'Rejected' || profileStatus === 'Rejected') return 'Rejected';
    if (userStatus === 'Pending' || profileStatus === 'Pending') return 'Pending';
    return null;
  }

  // role === 'teacher'
  if (accountStatus === 'Suspended') {
    return 'Suspended';
  }

  // Wait for teacherProfiles snapshot (or fail closed on read error) before granting Approved
  if (!teacherProfileLoaded || teacherProfileLoadFailed) {
    return pickMostRestrictiveNonApprovedStatus(userStatus, null);
  }

  if (teacherProfileExists) {
    const userAllowsApproved = !hasUserApprovalField || rawUserApproval === 'Approved';
    if (profileStatus === 'Approved' && userAllowsApproved) {
      return 'Approved';
    }
    return pickMostRestrictiveNonApprovedStatus(userStatus, profileStatus);
  }

  // teacherProfiles/{uid} does not exist -> matches firestore.rules:
  // uData.get('teacherApprovalStatus', '') == 'Approved'
  if (rawUserApproval === 'Approved') {
    return 'Approved';
  }
  return pickMostRestrictiveNonApprovedStatus(userStatus, null);
}

/**
 * Resolves live account access from combined `users/{uid}` and `teacherProfiles/{uid}` snapshots.
 * Pure, order-independent, and fail-closed so both snapshot arrival orders converge to the exact
 * same least-privilege state enforced by `firestore.rules`.
 */
export function resolveLiveAccountAccessState(params: {
  isRootOwner: boolean;
  hasAdminClaim: boolean;
  snapshotState: LiveAccessSnapshotState;
  previousPanelRole?: 'student' | 'teacher' | 'admin';
}): AccountAccessResolution | null {
  const { isRootOwner, hasAdminClaim, snapshotState, previousPanelRole = 'student' } = params;

  if (isRootOwner) {
    return resolveAccountAccessState({
      isRootOwner: true,
      hasAdminClaim,
      userDoc: null,
      teacherProfileDoc: null,
      userDocLoadFailed: false,
      previousPanelRole
    });
  }

  if (!snapshotState.userDocLoaded && !snapshotState.userDocLoadFailed) {
    // Do not grant or elevate privileges from a teacherProfile snapshot alone before users/{uid} loads.
    return null;
  }

  const base = resolveAccountAccessState({
    isRootOwner: false,
    hasAdminClaim,
    userDoc: snapshotState.userDoc,
    teacherProfileDoc:
      snapshotState.teacherProfileLoaded &&
      snapshotState.teacherProfileExists &&
      !snapshotState.teacherProfileLoadFailed
        ? snapshotState.teacherProfileDoc
        : null,
    userDocLoadFailed: snapshotState.userDocLoadFailed,
    previousPanelRole
  });

  if (snapshotState.userDocLoadFailed) {
    return base;
  }

  const reconciledTeacherStatus = reconcileLiveTeacherStatus({
    role: base.verifiedRole,
    accountStatus: base.accountStatus,
    userDoc: snapshotState.userDoc,
    teacherProfileLoaded: snapshotState.teacherProfileLoaded,
    teacherProfileExists: snapshotState.teacherProfileExists,
    teacherProfileDoc: snapshotState.teacherProfileDoc,
    teacherProfileLoadFailed: snapshotState.teacherProfileLoadFailed
  });

  return {
    ...base,
    teacherStatus: reconciledTeacherStatus
  };
}

export function buildAccessTokenRefreshKey(
  resolution: Pick<AccountAccessResolution, 'verifiedRole' | 'accountStatus' | 'teacherStatus'>
): string {
  return `${resolution.verifiedRole ?? 'none'}|${resolution.accountStatus}|${
    resolution.teacherStatus ?? 'none'
  }`;
}

/**
 * Prevents forced ID token refresh loops on unrelated `users/{uid}` updates
 * (e.g., `lastLoginAt`, name, exam target, notifications).
 * Only refreshes when an already-established access state actually transitions.
 */
export function shouldForceTokenRefreshForAccessChange(
  previousKey: string | null,
  nextKey: string
): boolean {
  return previousKey !== null && previousKey !== nextKey;
}
