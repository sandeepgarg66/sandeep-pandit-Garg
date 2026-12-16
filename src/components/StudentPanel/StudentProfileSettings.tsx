import React, { useState, useEffect } from 'react';
import { User, Key, Check, Save, AlertTriangle } from 'lucide-react';
import {
  updateProfile,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { useQuiz } from '../../context/QuizContext';
import { auth, db } from '../../lib/firebase';

export const StudentProfileSettings: React.FC = () => {
  const { studentProfile, setStudentProfile, firebaseUser, showActionBanner } = useQuiz();

  const [name, setName] = useState(studentProfile.name);
  const [email, setEmail] = useState(studentProfile.email);
  const [examTarget, setExamTarget] = useState('UPSC CSE & State PSC Prelims');
  const [notifications, setNotifications] = useState(true);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  useEffect(() => {
    setName(studentProfile.name);
    setEmail(firebaseUser?.email || studentProfile.email);

    const uid = firebaseUser?.uid;
    if (!uid) return;
    getDoc(doc(db, 'users', uid))
      .then(snap => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, unknown>;
        if (typeof data.examTarget === 'string' && data.examTarget) {
          setExamTarget(data.examTarget);
        }
        if (typeof data.notificationsEnabled === 'boolean') {
          setNotifications(data.notificationsEnabled);
        }
      })
      .catch(err => console.warn('Could not load user preferences:', err));
  }, [studentProfile.uid, studentProfile.name, studentProfile.email, firebaseUser?.uid, firebaseUser?.email]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    setSaveSuccess(false);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setSaveError('कृपया अपना पूरा नाम दर्ज करें। (Full name is required.)');
      return;
    }

    if (newPassword && newPassword.length < 8) {
      setSaveError('नया पासवर्ड कम से कम 8 अक्षरों का होना चाहिए। (New password must be at least 8 characters.)');
      return;
    }

    const user = auth.currentUser || firebaseUser;
    if (!user) {
      setSaveError('प्रोफ़ाइल सहेजने के लिए लॉगिन आवश्यक है। (Please sign in first.)');
      return;
    }

    setIsSaving(true);
    try {
      const nowIso = new Date().toISOString();

      if (trimmedName !== (user.displayName || '')) {
        await updateProfile(user, { displayName: trimmedName });
      }

      if (newPassword) {
        if (user.email) {
          if (!currentPassword) {
            throw new Error(
              'पासवर्ड बदलने के लिए कृपया वर्तमान पासवर्ड (Current Password) दर्ज करें।'
            );
          }
          const credential = EmailAuthProvider.credential(user.email, currentPassword);
          await reauthenticateWithCredential(user, credential);
        }
        await updatePassword(user, newPassword);
        setCurrentPassword('');
        setNewPassword('');
      }

      const existingSnap = await getDoc(doc(db, 'users', user.uid));
      const existingData = existingSnap.exists() ? existingSnap.data() : {};
      await setDoc(
        doc(db, 'users', user.uid),
        {
          id: existingData.id || user.uid,
          uid: existingData.uid || user.uid,
          email: existingData.email || user.email || email,
          role: existingData.role || 'student',
          name: trimmedName,
          displayName: trimmedName,
          examTarget,
          notificationsEnabled: notifications,
          updatedAt: nowIso
        },
        { merge: true }
      );

      // Keep public leaderboard entry name in sync if entry already exists
      const lbRef = doc(db, 'leaderboardEntries', user.uid);
      const lbSnap = await getDoc(lbRef);
      if (lbSnap.exists()) {
        await updateDoc(lbRef, {
          name: trimmedName,
          updatedAt: nowIso
        });
      }

      setStudentProfile(prev => ({
        ...prev,
        name: trimmedName
      }));

      setSaveSuccess(true);
      showActionBanner('success', 'प्रोफ़ाइल और परीक्षा प्राथमिकताएँ सफलतापूर्वक सहेजी गईं।');
      setTimeout(() => setSaveSuccess(false), 3500);
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setSaveError('वर्तमान पासवर्ड गलत है। (Incorrect current password.)');
      } else if (code === 'auth/requires-recent-login') {
        setSaveError('सुरक्षा कारणों से पासवर्ड बदलने के लिए कृपया दोबारा लॉगिन करें।');
      } else {
        setSaveError(err?.message || 'प्रोफ़ाइल अपडेट करने में त्रुटि हुई।');
      }
    } finally {
      setIsSaving(false);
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
          Profile & Examination Settings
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
            <img
              src={studentProfile.photoURL}
              alt={studentProfile.name}
              className="w-20 h-20 rounded-2xl object-cover border-2 border-[#FF8C32] shadow-lg shadow-orange-500/10"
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
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Full Name *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Registered Email (Verified)
              </label>
              <input
                type="email"
                disabled
                value={email}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-950/70 border border-white/10 text-slate-400 text-xs sm:text-sm cursor-not-allowed"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Target Examination Focus
              </label>
              <select
                value={examTarget}
                onChange={(e) => setExamTarget(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              >
                <option value="UPSC CSE & State PSC Prelims">UPSC CSE & State PSC Prelims</option>
                <option value="SSC CGL & Tier 1/2 Exams">SSC CGL & Central Recruitment Exams</option>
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
            <span>Security & Authentication</span>
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Current Password
              </label>
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Required only if changing password"
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                New Shinobi Password
              </label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white text-xs sm:text-sm focus:border-[#FF8C32] outline-none"
              />
            </div>
          </div>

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
                Receive notifications when new Daily & Weekly Tests are published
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
