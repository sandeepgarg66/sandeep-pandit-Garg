import type { TeacherProfile, UserAccount, UserRole } from '../types/quiz.ts';
import {
  extractSignInProviderFromClaims,
  isBootstrapOwnerEmail,
  isSparkBootstrapScope,
  isVerifiedBootstrapOwner,
  resolveBootstrapOwnerEmail,
  resolveBootstrapOwnerPolicy,
  type BootstrapOwnerCandidate,
  type BootstrapOwnerPolicy,
  type BootstrapOwnerProjectScope
} from './bootstrapOwner.ts';

export {
  extractSignInProviderFromClaims,
  isSparkBootstrapScope,
  resolveBootstrapOwnerEmail,
  resolveBootstrapOwnerPolicy,
  type BootstrapOwnerCandidate,
  type BootstrapOwnerPolicy,
  type BootstrapOwnerProjectScope
};

export const ROOT_OWNER_EMAIL: string = resolveBootstrapOwnerEmail() ?? '';

export function isRootOwnerEmail(
  email?: string | null,
  scope?: BootstrapOwnerProjectScope | null
): boolean {
  return isBootstrapOwnerEmail(email, scope);
}

export function isVerifiedRootOwner(
  user?: BootstrapOwnerCandidate | null,
  scope?: BootstrapOwnerProjectScope | null
): boolean {
  return isVerifiedBootstrapOwner(user, scope);
}

/**
 * Recursively strips `undefined` properties from objects and arrays so
 * Firestore `setDoc` / `updateDoc` never throws `Unsupported field value: undefined`.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter(item => item !== undefined)
      .map(item => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Public client feature flag controlling whether Email/Password Sign-In,
 * Sign-Up, and Password Reset UI are exposed alongside Google Sign-In.
 *
 * Defaults strictly to `false` (Google-only) until Email/Password is
 * deliberately enabled in Firebase Authentication for this project.
 */
export function isEmailPasswordAuthEnabled(rawFlag?: unknown): boolean {
  let flagValue = rawFlag;
  if (flagValue === undefined) {
    try {
      flagValue = (import.meta as { env?: Record<string, unknown> })?.env
        ?.VITE_ENABLE_EMAIL_PASSWORD_AUTH;
    } catch {
      flagValue = undefined;
    }
  }
  if (flagValue === undefined && typeof process !== 'undefined' && process.env) {
    flagValue = process.env.VITE_ENABLE_EMAIL_PASSWORD_AUTH;
  }
  if (flagValue === true) return true;
  if (typeof flagValue === 'string') {
    return flagValue.trim().toLowerCase() === 'true';
  }
  return false;
}

export function getEnabledAuthProviders(rawFlag?: unknown): {
  google: true;
  emailPassword: boolean;
} {
  return {
    google: true,
    emailPassword: isEmailPasswordAuthEnabled(rawFlag)
  };
}

export function hasPasswordProviderLinked(
  providerData?: ReadonlyArray<{ providerId?: string | null }> | null
): boolean {
  if (!Array.isArray(providerData)) return false;
  return providerData.some(p => p?.providerId === 'password');
}

export const PROFILE_SYNC_RETRY_MESSAGE =
  'आपका खाता साइन-इन है, लेकिन प्रोफ़ाइल विवरण लोड नहीं हो सके। कृपया पुनः प्रयास करें। (You are signed in, but we could not load your profile permissions. Please retry.)';

export type TeacherApprovalState = 'Approved' | 'Pending' | 'Rejected' | 'Suspended' | null;

export interface AccountAccessResolution {
  verifiedRole: UserRole | null;
  preferredPanelRole: UserRole;
  accountStatus: 'Active' | 'Suspended';
  teacherStatus: TeacherApprovalState;
  teacherRejectionReason: string | null;
  needsRoleSelection: boolean;
  shouldSilentLogout: false;
  profileError: string | null;
}

/**
 * Pure, fail-closed account & role resolver used by Auth state synchronization.
 * Guarantees NO silent automatic logouts even on missing docs or transient errors.
 */
export function resolveAccountAccessState(params: {
  isRootOwner: boolean;
  hasAdminClaim: boolean;
  userDoc?: Record<string, unknown> | null;
  teacherProfileDoc?: Record<string, unknown> | null;
  userDocLoadFailed?: boolean;
  previousPanelRole?: UserRole;
}): AccountAccessResolution {
  const {
    isRootOwner,
    hasAdminClaim,
    userDoc = null,
    teacherProfileDoc = null,
    userDocLoadFailed = false,
    previousPanelRole = 'student'
  } = params;

  if (isRootOwner) {
    return {
      verifiedRole: 'admin',
      preferredPanelRole: 'admin',
      accountStatus: 'Active',
      teacherStatus: null,
      teacherRejectionReason: null,
      needsRoleSelection: false,
      shouldSilentLogout: false,
      profileError: null
    };
  }

  if (userDocLoadFailed) {
    return {
      verifiedRole: null,
      preferredPanelRole: 'student',
      accountStatus: 'Active',
      teacherStatus: null,
      teacherRejectionReason: null,
      needsRoleSelection: false,
      shouldSilentLogout: false,
      profileError: PROFILE_SYNC_RETRY_MESSAGE
    };
  }

  const accountStatus: 'Active' | 'Suspended' =
    userDoc?.accountStatus === 'Suspended' ? 'Suspended' : 'Active';
  const dbRole = userDoc?.role;
  const approvalState = userDoc?.teacherApprovalStatus;
  const rejectionReason =
    typeof userDoc?.rejectionReason === 'string' && userDoc.rejectionReason.trim()
      ? userDoc.rejectionReason.trim()
      : null;

  const parseTeacherApproval = (raw: unknown): TeacherApprovalState => {
    if (raw === 'Approved' || raw === 'Rejected' || raw === 'Suspended' || raw === 'Pending') {
      return raw;
    }
    return null;
  };

  if (dbRole === 'admin' || (hasAdminClaim && !dbRole)) {
    return {
      verifiedRole: 'admin',
      preferredPanelRole:
        previousPanelRole === 'student' || previousPanelRole === 'teacher'
          ? previousPanelRole
          : 'admin',
      accountStatus,
      teacherStatus: null,
      teacherRejectionReason: rejectionReason,
      needsRoleSelection: false,
      shouldSilentLogout: false,
      profileError: null
    };
  }

  if (dbRole === 'teacher') {
    const teacherStatusFromProfile = parseTeacherApproval(teacherProfileDoc?.status);
    const teacherStatusFromUser = parseTeacherApproval(approvalState);
    const resolvedTeacherStatus: TeacherApprovalState =
      teacherStatusFromProfile ?? teacherStatusFromUser ?? 'Pending';

    return {
      verifiedRole: 'teacher',
      preferredPanelRole: previousPanelRole === 'student' ? 'student' : 'teacher',
      accountStatus,
      teacherStatus: resolvedTeacherStatus,
      teacherRejectionReason: rejectionReason,
      needsRoleSelection: false,
      shouldSilentLogout: false,
      profileError: null
    };
  }

  if (dbRole === 'student') {
    const teacherStatusFromProfile = parseTeacherApproval(teacherProfileDoc?.status);
    const teacherStatusFromUser = parseTeacherApproval(approvalState);
    const resolvedTeacherStatus: TeacherApprovalState =
      teacherStatusFromProfile ?? teacherStatusFromUser;

    return {
      verifiedRole: 'student',
      preferredPanelRole: 'student',
      accountStatus,
      teacherStatus: resolvedTeacherStatus,
      teacherRejectionReason: rejectionReason,
      needsRoleSelection: false,
      shouldSilentLogout: false,
      profileError: null
    };
  }

  return {
    verifiedRole: null,
    preferredPanelRole: 'student',
    accountStatus,
    teacherStatus: null,
    teacherRejectionReason: rejectionReason,
    needsRoleSelection: true,
    shouldSilentLogout: false,
    profileError: null
  };
}

export function buildOnboardingPayloads(params: {
  uid: string;
  name?: string | null;
  email?: string | null;
  photoURL?: string | null;
  requestedTrack: 'student' | 'teacher';
  isRootOwner?: boolean;
  qualification?: string | null;
  specialization?: string | null;
  existingCreatedAt?: string | null;
  nowIso?: string;
}): {
  finalRole: UserRole;
  isTeacherRequest: boolean;
  userDoc: UserAccount;
  studentProfileDoc: Record<string, unknown>;
  teacherProfileDoc: TeacherProfile | null;
} {
  const nowIso = params.nowIso || new Date().toISOString();
  const isOwner = Boolean(params.isRootOwner);
  const finalRole: UserRole = isOwner ? 'admin' : 'student';
  const isTeacherRequest = !isOwner && params.requestedTrack === 'teacher';
  const cleanName =
    (typeof params.name === 'string' && params.name.trim()) ||
    (isTeacherRequest ? 'Teacher Applicant' : 'Candidate Aspirant');
  const cleanEmail = typeof params.email === 'string' ? params.email.trim() : '';
  const cleanPhoto = typeof params.photoURL === 'string' ? params.photoURL.trim() : '';
  const cleanQualification =
    typeof params.qualification === 'string' && params.qualification.trim()
      ? params.qualification.trim()
      : 'Academic Faculty';
  const cleanSpecialization =
    typeof params.specialization === 'string' && params.specialization.trim()
      ? params.specialization.trim()
      : 'General Studies & CSAT';

  const userDoc = stripUndefinedDeep<UserAccount>({
    uid: params.uid,
    id: params.uid,
    name: cleanName,
    displayName: cleanName,
    email: cleanEmail,
    photoURL: cleanPhoto,
    role: finalRole,
    requestedRole: isOwner ? undefined : params.requestedTrack,
    accountStatus: 'Active',
    teacherApprovalStatus: isTeacherRequest ? 'Pending' : 'None',
    qualification: isTeacherRequest ? cleanQualification : undefined,
    specialization: isTeacherRequest ? cleanSpecialization : undefined,
    appliedAt: isTeacherRequest ? nowIso : undefined,
    lastLoginAt: nowIso,
    createdAt: params.existingCreatedAt || nowIso,
    updatedAt: nowIso
  });

  const studentProfileDoc = stripUndefinedDeep<Record<string, unknown>>({
    uid: params.uid,
    rankTitle: isTeacherRequest ? 'Teacher Applicant (Student Access)' : 'Academy Aspirant',
    totalTestsAttempted: 0,
    totalQuestionsSolved: 0,
    averageAccuracy: 0,
    lifetimePoints: 0,
    currentDailyPoints: 0,
    currentWeeklyPoints: 0,
    currentGlobalRank: 0,
    streakDays: 0
  });

  const teacherProfileDoc = isTeacherRequest
    ? stripUndefinedDeep<TeacherProfile>({
        id: params.uid,
        name: cleanName,
        email: cleanEmail,
        photoURL: cleanPhoto,
        qualification: cleanQualification,
        specialization: cleanSpecialization,
        status: 'Pending',
        testsCreated: 0,
        joinedDate: new Date(nowIso).toLocaleDateString('en-GB')
      })
    : null;

  return {
    finalRole,
    isTeacherRequest,
    userDoc,
    studentProfileDoc,
    teacherProfileDoc
  };
}
