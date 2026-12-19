import React, { useState, useEffect, useRef } from 'react';
import { User, Key, Check, Save, AlertTriangle, ShieldCheck } from 'lucide-react';
import {
  updateProfile,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { useQuiz } from '../../context/QuizContext';
import { auth, db } from '../../lib/firebase';
import { hasPasswordProviderLinked, isEmailPasswordAuthEnabled } from '../../lib/authConfig';
import { stripUndefinedDeep } from '../../lib/questionPersistence';
import { SafeAvatar } from '../Common/SafeAvatar';

export const DEFAULT_EXAM_TARGET = 'UPSC CSE & State PSC Prelims';
export const DEFAULT_NOTIFICATIONS_ENABLED = true;
export const MAX_PROFILE_NAME_LENGTH = 120;

export const SUPPORTED_EXAM_TARGETS = [
  'UPSC CSE & State PSC Prelims',
  'SSC CGL & Tier 1/2 Exams',
  'Judicial Services Examination',
  'Defense (CDS, NDA, AFCAT)'
] as const;

export interface ResolvedUserPreferences {
  examTarget: string;
  notificationsEnabled: boolean;
}

export function resolveLoadedUserPreferences(
  userDocData: Record<string, unknown> | null | undefined
): ResolvedUserPreferences {
  if (!userDocData || typeof userDocData !== 'object') {
    return {
      examTarget: DEFAULT_EXAM_TARGET,
      notificationsEnabled: DEFAULT_NOTIFICATIONS_ENABLED
    };
  }
  const rawTarget =
    typeof userDocData.examTarget === 'string' ? userDocData.examTarget.trim() : '';
  const examTarget = (SUPPORTED_EXAM_TARGETS as readonly string[]).includes(rawTarget)
    ? rawTarget
    : DEFAULT_EXAM_TARGET;
  const notificationsEnabled =
    typeof userDocData.notificationsEnabled === 'boolean'
      ? userDocData.notificationsEnabled
      : DEFAULT_NOTIFICATIONS_ENABLED;

  return { examTarget, notificationsEnabled };
}

export function buildStudentPreferencesPayload(params: {
  uid: string;
  existingData?: Record<string, unknown> | null;
  authEmail?: string | null;
  fallbackEmail?: string | null;
  name: string;
  examTarget?: string | null;
  notificationsEnabled?: boolean | null;
  nowIso?: string;
}): Record<string, unknown> {
  const existing =
    params.existingData && typeof params.existingData === 'object' ? params.existingData : {};
  const trimmedName = params.name.trim().slice(0, MAX_PROFILE_NAME_LENGTH);
  const existingId = typeof existing.id === 'string' ? existing.id : params.uid;
  const existingUid = typeof existing.uid === 'string' ? existing.uid : params.uid;
  const existingEmail = typeof existing.email === 'string' ? existing.email.trim() : '';
  const fallbackAuthEmail = typeof params.authEmail === 'string' ? params.authEmail.trim() : '';
  const fallbackUiEmail = typeof params.fallbackEmail === 'string' ? params.fallbackEmail.trim() : '';
  const resolvedEmail = (existingEmail || fallbackAuthEmail || fallbackUiEmail || '').slice(0, 256);

  const existingRole = existing.role;
  const resolvedRole =
    existingRole === 'admin' || existingRole === 'teacher' || existingRole === 'student'
      ? existingRole
      : 'student';

  const rawTarget = typeof params.examTarget === 'string' ? params.examTarget.trim() : '';
  const resolvedExamTarget = (SUPPORTED_EXAM_TARGETS as readonly string[]).includes(rawTarget)
    ? rawTarget
    : DEFAULT_EXAM_TARGET;

  const resolvedNotifications =
    typeof params.notificationsEnabled === 'boolean'
      ? params.notificationsEnabled
      : DEFAULT_NOTIFICATIONS_ENABLED;

  return stripUndefinedDeep({
    id: existingId,
    uid: existingUid,
    email: resolvedEmail,
    role: resolvedRole,
    name: trimmedName,
    displayName: trimmedName,
    examTarget: resolvedExamTarget,
    notificationsEnabled: resolvedNotifications,
    updatedAt: params.nowIso || new Date().toISOString()
  });
}

export function isPreferenceOperationStale(params: {
  isMounted: boolean;
  startEpoch: number;
  currentEpoch: number;
  targetUid: string;
  currentActiveUid: string | null;
  startedWithAuthUser: boolean;
  currentAuthUid: string | null;
}): boolean {
  if (!params.isMounted) return true;
  if (params.startEpoch !== params.currentEpoch) return true;
  if (params.currentActiveUid !== params.targetUid) return true;
  if (params.startedWithAuthUser && params.currentAuthUid !== params.targetUid) return true;
  return false;
}

export interface CoordinateSaveInput {
  targetUid: string;
  trimmedName: string;
  examTarget: string;
  notifications: boolean;
  email: string;
  canManagePassword: boolean;
  newPassword?: string;
  currentPassword?: string;
  authEmail?: string | null;
  authDisplayName?: string | null;
  isOnline?: () => boolean;
  reauthenticate: () => Promise<void>;
  getUserDoc: () => Promise<Record<string, unknown> | null>;
  setupsUserDoc: (payload: Record<string, unknown>) => Promise<void>;
  updateAuthProfile: (displayName: string) => Promise<void>;
  updateAuthPassword: (newPass: string) => Promise<void>;
  checkStale: () => boolean;
  nowIso?: string;
}

export interface CoordinateSaveResult {
  success: boolean;
  partialAuthSyncError?: boolean;
  errorMessage?: string;
}

export async function coordinateStudentProfileSave(
  input: CoordinateSaveInput
): Promise<CoordinateSaveResult> {
  const isOnlineFn = input.isOnline || (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  if (!isOnlineFn()) {
    return {
      success: false,
      errorMessage: 'इंटरनेट कनेक्शन उपलब्ध नहीं है। कृपया ऑनलाइन होने पर पुनः प्रयास करें। (Offline: Internet connection required to save profile.)'
    };
  }
  if (input.checkStale()) {
    return { success: false, errorMessage: 'Session is stale.' };
  }

  const nowIso = input.nowIso || new Date().toISOString();

  // If password change is requested, require authEmail and currentPassword
  if (input.canManagePassword && input.newPassword) {
    const resolvedEmail = (input.authEmail || input.email || '').trim();
    if (!resolvedEmail) {
      return {
        success: false,
        errorMessage: 'खाते में ईमेल उपलब्ध नहीं है। पासवर्ड बदलने के लिए ईमेल आवश्यक है। (Account email is required to update password.)'
      };
    }
    if (!input.currentPassword) {
      return {
        success: false,
        errorMessage: 'पासवर्ड बदलने के लिए कृपया वर्तमान पासवर्ड (Current Password) दर्ज करें। (Current password is required to change password.)'
      };
    }
    await input.reauthenticate();
    if (input.checkStale()) {
      return { success: false, errorMessage: 'Session changed during reauthentication.' };
    }
    if (!isOnlineFn()) {
      return {
        success: false,
        errorMessage: 'इंटरनेट कनेक्शन उपलब्ध नहीं है। कृपया ऑनलाइन होने पर पुनः प्रयास करें। (Offline: Internet connection required to save profile.)'
      };
    }
  }

  // 2. Fetch existing user document and verify non-suspended status
  const existingData = (await input.getUserDoc()) || {};
  if (existingData.accountStatus === 'Suspended') {
    return {
      success: false,
      errorMessage: 'खाता निलंबित है; परिवर्तन अस्वीकृत। (Account is suspended; updates denied.)'
    };
  }
  if (input.checkStale()) {
    return { success: false, errorMessage: 'Session changed while reading user profile.' };
  }

  if (!isOnlineFn()) {
    return {
      success: false,
      errorMessage: 'इंटरनेट कनेक्शन उपलब्ध नहीं है। कृपया ऑनलाइन होने पर पुनः प्रयास करें। (Offline: Internet connection required to save profile.)'
    };
  }

  // 3. Commit preferences to Firestore FIRST
  const payload = buildStudentPreferencesPayload({
    uid: input.targetUid,
    existingData,
    authEmail: input.authEmail,
    fallbackEmail: input.email,
    name: input.trimmedName,
    examTarget: input.examTarget,
    notificationsEnabled: input.notifications,
    nowIso
  });

  try {
    await input.setupsUserDoc(payload);
  } catch (err: any) {
    return {
      success: false,
      errorMessage: err?.message || 'प्रोफ़ाइल अपडेट करने में त्रुटि हुई। (Error updating profile.)'
    };
  }
  if (input.checkStale()) {
    return { success: false, errorMessage: 'Session changed while committing preferences.' };
  }

  // 4. Sync Auth displayName and password afterward
  let authSyncFailed = false;
  try {
    if (input.trimmedName !== (input.authDisplayName || '')) {
      await input.updateAuthProfile(input.trimmedName);
      if (input.checkStale()) {
        return { success: false, errorMessage: 'Session changed during Auth profile sync.' };
      }
    }

    if (input.canManagePassword && input.newPassword) {
      await input.updateAuthPassword(input.newPassword);
      if (input.checkStale()) {
        return { success: false, errorMessage: 'Session changed during Auth password update.' };
      }
    }
  } catch (err) {
    authSyncFailed = true;
  }

  return {
    success: true,
    partialAuthSyncError: authSyncFailed
  };
}

export const StudentProfileSettings: React.FC = () => {
  const { studentProfile, setStudentProfile, firebaseUser, showActionBanner } = useQuiz();

  const activeUid = firebaseUser?.uid || null;

  const [name, setName] = useState(studentProfile.name || '');
  const [email, setEmail] = useState(firebaseUser?.email || studentProfile.email || '');
  const [examTarget, setExamTarget] = useState(DEFAULT_EXAM_TARGET);
  const [notifications, setNotifications] = useState(DEFAULT_NOTIFICATIONS_ENABLED);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const isMountedRef = useRef(true);
  const activeUidRef = useRef<string | null>(activeUid);
  const sessionEpochRef = useRef(0);
  const hasEditedNameRef = useRef(false);
  const saveSuccessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSavingRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (saveSuccessTimerRef.current) {
        clearTimeout(saveSuccessTimerRef.current);
        saveSuccessTimerRef.current = null;
      }
    };
  }, []);

  const canManagePassword =
    isEmailPasswordAuthEnabled() && hasPasswordProviderLinked(firebaseUser?.providerData);

  // Reset all local preference/form state on user change or sign-out and load preferences for activeUid
  useEffect(() => {
    activeUidRef.current = activeUid;
    sessionEpochRef.current += 1;
    const effectEpoch = sessionEpochRef.current;
    let cancelled = false;

    if (saveSuccessTimerRef.current) {
      clearTimeout(saveSuccessTimerRef.current);
      saveSuccessTimerRef.current = null;
    }

    hasEditedNameRef.current = false;
    setExamTarget(DEFAULT_EXAM_TARGET);
    setNotifications(DEFAULT_NOTIFICATIONS_ENABLED);
    setCurrentPassword('');
    setNewPassword('');
    setIsSaving(false);
    setSaveError(null);
    setSaveSuccess(false);

    if (!activeUid) {
      setName('');
      setEmail('');
      return () => {
        cancelled = true;
      };
    }

    setName(
      studentProfile.uid === activeUid
        ? studentProfile.name || ''
        : firebaseUser?.displayName || ''
    );
    setEmail(
      firebaseUser?.email || (studentProfile.uid === activeUid ? studentProfile.email : '') || ''
    );

    getDoc(doc(db, 'users', activeUid))
      .then(snap => {
        if (
          cancelled ||
          !isMountedRef.current ||
          activeUidRef.current !== activeUid ||
          sessionEpochRef.current !== effectEpoch
        ) {
          return;
        }
        const data = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        const resolved = resolveLoadedUserPreferences(data);
        setExamTarget(resolved.examTarget);
        setNotifications(resolved.notificationsEnabled);

        if (data && !hasEditedNameRef.current) {
          const docName =
            typeof data.displayName === 'string' && data.displayName.trim()
              ? data.displayName.trim()
              : typeof data.name === 'string' && data.name.trim()
              ? data.name.trim()
              : '';
          if (docName) {
            setName(prev => (prev.trim() ? prev : docName));
          }
        }
      })
      .catch(err => {
        if (
          cancelled ||
          !isMountedRef.current ||
          activeUidRef.current !== activeUid ||
          sessionEpochRef.current !== effectEpoch
        ) {
          return;
        }
        console.warn('Could not load user preferences:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [activeUid]);

  // Keep name/email synced when studentProfile hydrates for the same signed-in user without re-fetching preferences
  useEffect(() => {
    if (!activeUid || studentProfile.uid !== activeUid) return;
    if (!hasEditedNameRef.current) {
      setName(studentProfile.name || '');
    }
    setEmail(firebaseUser?.email || studentProfile.email || '');
  }, [activeUid, studentProfile.uid, studentProfile.name, studentProfile.email, firebaseUser?.email]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingRef.current) return;

    setSaveError(null);
    setSaveSuccess(false);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setSaveError('कृपया अपना पूरा नाम दर्ज करें। (Full name is required.)');
      return;
    }
    if (trimmedName.length > MAX_PROFILE_NAME_LENGTH) {
      setSaveError(
        `नाम ${MAX_PROFILE_NAME_LENGTH} अक्षरों से अधिक नहीं हो सकता। (Full name cannot exceed ${MAX_PROFILE_NAME_LENGTH} characters.)`
      );
      return;
    }

    if (canManagePassword && newPassword && newPassword.length < 8) {
      setSaveError('नया पासवर्ड कम से कम 8 अक्षरों का होना चाहिए। (New password must be at least 8 characters.)');
      return;
    }

    const currentUser = auth.currentUser;
    if (!currentUser || !activeUid || currentUser.uid !== activeUid) {
      setSaveError('प्रोफ़ाइल सहेजने के लिए लॉगिन आवश्यक है। (Please sign in first.)');
      return;
    }

    const user = currentUser;
    const targetUid = user.uid;
    const startEpoch = sessionEpochRef.current;
    const startedWithAuthUser = Boolean(auth.currentUser);
    const checkStale = () =>
      isPreferenceOperationStale({
        isMounted: isMountedRef.current,
        startEpoch,
        currentEpoch: sessionEpochRef.current,
        targetUid,
        currentActiveUid: activeUidRef.current,
        startedWithAuthUser,
        currentAuthUid: auth.currentUser?.uid || null
      });

    isSavingRef.current = true;
    setIsSaving(true);
    try {
      const nowIso = new Date().toISOString();

      const result = await coordinateStudentProfileSave({
        targetUid,
        trimmedName,
        examTarget,
        notifications,
        email,
        canManagePassword,
        newPassword: newPassword || undefined,
        currentPassword: currentPassword || undefined,
        authEmail: user.email,
        authDisplayName: user.displayName,
        reauthenticate: async () => {
          if (!user.email) return;
          const credential = EmailAuthProvider.credential(user.email, currentPassword);
          await reauthenticateWithCredential(user, credential);
        },
        getUserDoc: async () => {
          const snap = await getDoc(doc(db, 'users', targetUid));
          return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        },
        setupsUserDoc: async payload => {
          await setDoc(doc(db, 'users', targetUid), payload, { merge: true });
        },
        updateAuthProfile: async displayName => {
          await updateProfile(user, { displayName });
        },
        updateAuthPassword: async newPass => {
          await updatePassword(user, newPass);
        },
        checkStale,
        nowIso
      });

      if (checkStale()) return;

      if (!result.success) {
        setSaveError(result.errorMessage || 'प्रोफ़ाइल अपडेट करने में त्रुटि हुई।');
        return;
      }

      hasEditedNameRef.current = false;
      setStudentProfile(prev =>
        prev.uid === targetUid
          ? {
              ...prev,
              name: trimmedName
            }
          : prev
      );

      if (result.partialAuthSyncError) {
        setSaveError(
          'प्राथमिकताएँ Firestore में सहेज ली गईं, लेकिन Auth विवरण सिंक करने में त्रुटि हुई। कृपया पुनः प्रयास करें। (Preferences saved to Firestore, but Auth profile sync failed. Please retry password/display update.)'
        );
        showActionBanner('warning', 'प्राथमिकताएँ सहेजी गईं, Auth सिंक विफल।');
      } else {
        if (canManagePassword && newPassword) {
          setCurrentPassword('');
          setNewPassword('');
        }
        setSaveSuccess(true);
        showActionBanner('success', 'प्रोफ़ाइल और परीक्षा प्राथमिकताएँ सफलतापूर्वक सहेजी गईं।');
        if (saveSuccessTimerRef.current) {
          clearTimeout(saveSuccessTimerRef.current);
        }
        saveSuccessTimerRef.current = setTimeout(() => {
          if (!checkStale()) {
            setSaveSuccess(false);
          }
        }, 3500);
      }
    } catch (err: any) {
      if (checkStale()) return;
      const code = err?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setSaveError('वर्तमान पासवर्ड गलत है। (Incorrect current password.)');
      } else if (code === 'auth/requires-recent-login') {
        setSaveError('सुरक्षा कारणों से पासवर्ड बदलने के लिए कृपया दोबारा लॉगिन करें। (Recent login required to update password.)');
      } else if (code === 'permission-denied') {
        setSaveError(
          'अनुमति अस्वीकृत: खाता निलंबित या अपर्याप्त अनुमतियाँ। (Permission denied while updating profile.)'
        );
      } else {
        setSaveError(err?.message || 'प्रोफ़ाइल अपडेट करने में त्रुटि हुई।');
      }
    } finally {
      isSavingRef.current = false;
      if (!checkStale()) {
        setIsSaving(false);
      }
    }
  };

  return (
    <div className="space-y-8 max-w-4xl">
      {/* Header */}
      <div>
        <div className="text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1 flex items-center gap-1.5">
          <User className="w-3.5 h-3.5" />
          <span>Shinobi Account Credentials</span>
        </div>
        <h2 className="font-heading text-2xl sm:text-3xl font-extrabold text-white">
          Profile &amp; Examination Settings
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          Manage your personal identity, target syllabus parameters, and account security settings.
        </p>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {/* Profile Card */}
        <div className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-6">
          <h3 className="font-heading font-bold text-lg text-white border-b border-white/5 pb-3">
            Personal Information
          </h3>

          <div className="flex flex-wrap items-center gap-6">
            <SafeAvatar
              src={studentProfile.photoURL}
              alt={studentProfile.name}
              className="w-20 h-20 rounded-2xl object-cover border-2 border-[#FF8C32] shadow-lg shadow-orange-500/10 shrink-0"
              fallbackClassName="w-20 h-20 rounded-2xl bg-[#FF8C32]/20 border-2 border-[#FF8C32] text-[#FF8C32] font-extrabold text-2xl flex items-center justify-center shadow-lg shadow-orange-500/10 shrink-0 select-none"
            />
            <div className="space-y-1">
              <span className="text-xs uppercase font-bold text-[#FF8C32] bg-[#FF8C32]/10 px-2 py-0.5 rounded">
                {studentProfile.rankTitle}
              </span>
              <div className="text-sm font-bold text-white">
                Student ID: <span className="font-mono text-slate-300">{studentProfile.uid}</span>
              </div>
              <p className="text-xs text-slate-400">
                Avatar synchronized across all authorized assessments
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="profile-full-name" className="block text-xs font-bold text-slate-300 mb-1">
                Full Name *
              </label>
              <input
                id="profile-full-name"
                type="text"
                required
                maxLength={MAX_PROFILE_NAME_LENGTH}
                value={name}
                onChange={(e) => {
                  hasEditedNameRef.current = true;
                  setName(e.target.value);
                }}
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              />
            </div>

            <div>
              <label htmlFor="profile-email" className="block text-xs font-bold text-slate-300 mb-1">
                Registered Email (Verified)
              </label>
              <input
                id="profile-email"
                type="email"
                disabled
                value={email}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-950/70 border border-white/10 text-slate-400 text-xs sm:text-sm cursor-not-allowed"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="profile-exam-target" className="block text-xs font-bold text-slate-300 mb-1">
                Target Examination Focus
              </label>
              <select
                id="profile-exam-target"
                value={examTarget}
                onChange={(e) => setExamTarget(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              >
                <option value="UPSC CSE & State PSC Prelims">UPSC CSE &amp; State PSC Prelims</option>
                <option value="SSC CGL & Tier 1/2 Exams">SSC CGL &amp; Central Recruitment Exams</option>
                <option value="Judicial Services Examination">State Judicial Services (Judiciary)</option>
                <option value="Defense (CDS, NDA, AFCAT)">Defense Services (CDS, NDA, AFCAT)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Security & Password UI */}
        <div className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-6">
          <h3 className="font-heading font-bold text-lg text-white border-b border-white/5 pb-3 flex items-center gap-2">
            <Key className="w-5 h-5 text-[#FF8C32]" />
            <span>Security &amp; Authentication</span>
          </h3>

          {canManagePassword ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="profile-current-password" className="block text-xs font-bold text-slate-300 mb-1">
                  Current Password
                </label>
                <input
                  id="profile-current-password"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Required only if changing password"
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                />
              </div>

              <div>
                <label htmlFor="profile-new-password" className="block text-xs font-bold text-slate-300 mb-1">
                  New Shinobi Password
                </label>
                <input
                  id="profile-new-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
                />
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-slate-900/70 border border-white/10 flex items-start gap-3 text-xs text-slate-300 leading-relaxed">
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-white">Google Sign-In Active • गूगल सुरक्षा सक्रिय</p>
                <p className="text-slate-400 mt-0.5">
                  आपका खाता Google प्रमाणीकरण से सुरक्षित है। पासवर्ड प्रबंधन आपके Google खाते से नियंत्रित होता है। (Your account uses verified Google Sign-In; password changes are managed directly by Google.)
                </p>
              </div>
            </div>
          )}

          <div className="pt-2 flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                id="notif"
                checked={notifications}
                onChange={(e) => setNotifications(e.target.checked)}
                className="rounded accent-[#FF8C32] w-4 h-4 cursor-pointer"
              />
              <label htmlFor="notif" className="cursor-pointer">
                Receive notifications when new Daily &amp; Weekly Tests are published
              </label>
            </div>
          </div>
        </div>

        {saveError && (
          <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}

        {/* Save Bar */}
        <div className="flex items-center justify-between pt-2">
          {saveSuccess ? (
            <span className="flex items-center gap-1.5 text-xs text-emerald-400 font-bold bg-emerald-500/10 px-3 py-1.5 rounded-xl border border-emerald-500/20">
              <Check className="w-4 h-4" />
              Profile &amp; settings saved!
            </span>
          ) : (
            <span className="text-xs text-slate-400">
              All changes are saved directly to your account profile.
            </span>
          )}

          <button
            type="submit"
            disabled={isSaving}
            className="px-6 py-3 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:from-[#FF8C32] hover:to-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs sm:text-sm shadow-md transition flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4 fill-slate-950" />
            <span>{isSaving ? 'Saving...' : 'Save Preferences'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
