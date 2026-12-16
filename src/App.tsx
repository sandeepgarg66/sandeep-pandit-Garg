import React from 'react';
import { AlertCircle, CheckCircle2, Info, RefreshCw, X } from 'lucide-react';
import { QuizProvider, useQuiz } from './context/QuizContext';
import { Navbar } from './components/Navbar';
import { Hero } from './components/Hero';
import { QuickCategories } from './components/QuickCategories';
import { NewTestsSection } from './components/NewTestsSection';
import { LeaderboardSection } from './components/LeaderboardSection';
import { SearchModal } from './components/SearchModal';
import { Footer } from './components/Footer';

// Student Panel Components
const StudentLayout = React.lazy(() => import('./components/StudentPanel/StudentLayout').then(({ StudentLayout }) => ({ default: StudentLayout }))); 
const StudentDashboardHome = React.lazy(() => import('./components/StudentPanel/StudentDashboardHome').then(({ StudentDashboardHome }) => ({ default: StudentDashboardHome }))); 
const StudentPractice = React.lazy(() => import('./components/StudentPanel/StudentPractice').then(({ StudentPractice }) => ({ default: StudentPractice }))); 
const StudentPerformance = React.lazy(() => import('./components/StudentPanel/StudentPerformance').then(({ StudentPerformance }) => ({ default: StudentPerformance }))); 
const StudentPreviousRank = React.lazy(() => import('./components/StudentPanel/StudentPreviousRank').then(({ StudentPreviousRank }) => ({ default: StudentPreviousRank }))); 
const StudentBookmarks = React.lazy(() => import('./components/StudentPanel/StudentBookmarks').then(({ StudentBookmarks }) => ({ default: StudentBookmarks }))); 
const StudentProfileSettings = React.lazy(() => import('./components/StudentPanel/StudentProfileSettings').then(({ StudentProfileSettings }) => ({ default: StudentProfileSettings }))); 

// Exam Engine Components
const TestInstructions = React.lazy(() => import('./components/ExamEngine/TestInstructions').then(({ TestInstructions }) => ({ default: TestInstructions }))); 
const ExaminationScreen = React.lazy(() => import('./components/ExamEngine/ExaminationScreen').then(({ ExaminationScreen }) => ({ default: ExaminationScreen }))); 
const TestResultScreen = React.lazy(() => import('./components/ExamEngine/TestResultScreen').then(({ TestResultScreen }) => ({ default: TestResultScreen }))); 

// Teacher & Admin Panels + Auth Guards
const TeacherDashboard = React.lazy(() => import('./components/TeacherPanel/TeacherDashboard').then(({ TeacherDashboard }) => ({ default: TeacherDashboard }))); 
const AdminDashboard = React.lazy(() => import('./components/AdminPanel/AdminDashboard').then(({ AdminDashboard }) => ({ default: AdminDashboard }))); 
import { AuthModal } from './components/Auth/AuthModal';
const TeacherPendingScreen = React.lazy(() => import('./components/Auth/TeacherPendingScreen').then(({ TeacherPendingScreen }) => ({ default: TeacherPendingScreen }))); 
import { RoleSelectionModal } from './components/Auth/RoleSelectionModal';
const AccessDeniedPage = React.lazy(() => import('./components/Auth/AccessDeniedPage').then(({ AccessDeniedPage }) => ({ default: AccessDeniedPage }))); 
const SuspendedAccountScreen = React.lazy(() => import('./components/Auth/SuspendedAccountScreen').then(({ SuspendedAccountScreen }) => ({ default: SuspendedAccountScreen }))); 
const AboutUsPage = React.lazy(() => import('./components/Pages/AboutUsPage').then(({ AboutUsPage }) => ({ default: AboutUsPage }))); 
const ContactUsPage = React.lazy(() => import('./components/Pages/ContactUsPage').then(({ ContactUsPage }) => ({ default: ContactUsPage }))); 
const PrivacyPolicyPage = React.lazy(() => import('./components/Pages/PrivacyPolicyPage').then(({ PrivacyPolicyPage }) => ({ default: PrivacyPolicyPage }))); 
const NotFoundPage = React.lazy(() => import('./components/Pages/NotFoundPage').then(({ NotFoundPage }) => ({ default: NotFoundPage }))); 
import { applyPageSeo } from './lib/seo';
import { resolvePublicPath } from './lib/routing';

const PROTECTED_PRIVATE_STUDENT_SECTIONS = new Set([
  'student-dashboard',
  'student-performance',
  'student-previous-rank',
  'student-bookmarks',
  'student-profile'
]);

const AuthVerificationLoader: React.FC = () => (
  <div className="min-h-screen flex flex-col bg-[#0B0F19]">
    <Navbar />
    <main className="flex-1 flex items-center justify-center p-6">
      <div className="glass-panel px-8 py-6 rounded-2xl border border-white/10 text-center space-y-3">
        <div className="w-8 h-8 border-2 border-[#FF8C32] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-xs text-slate-300 font-mono">
          Verifying session & role permissions...
        </p>
      </div>
    </main>
    <Footer />
  </div>
);

function MainAppContent() {
  const {
    activeSection,
    activeExam,
    isAuthModalOpen,
    closeAuthModal,
    authModalMode,
    firebaseUser,
    verifiedRole,
    accountStatus,
    teacherStatus,
    authLoading,
    actionBanner,
    dismissActionBanner
  } = useQuiz();

  React.useEffect(() => {
    applyPageSeo(activeSection);
  }, [activeSection]);

  const isSuspended = !!firebaseUser && accountStatus === 'Suspended';

  // Block suspended accounts from active examination engine
  if (
    isSuspended &&
    (activeExam.status === 'instructions' ||
      activeExam.status === 'in_progress' ||
      activeExam.status === 'submitted' ||
      activeExam.status === 'review')
  ) {
    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <main className="flex-1">
          <SuspendedAccountScreen />
        </main>
        <Footer />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  // If candidate is in the middle of a test cycle
  if (activeExam.status === 'instructions') {
    return (
      <>
        <TestInstructions />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </>
    );
  }

  if (activeExam.status === 'in_progress') {
    return <ExaminationScreen />;
  }

  if (activeExam.status === 'submitted' || activeExam.status === 'review') {
    return (
      <>
        <TestResultScreen />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </>
    );
  }

  const isProtectedRoute =
    activeSection === 'admin-dashboard' ||
    activeSection === 'teacher-dashboard' ||
    activeSection === 'teacher-pending' ||
    PROTECTED_PRIVATE_STUDENT_SECTIONS.has(activeSection);

  if (authLoading && isProtectedRoute) {
    return (
      <>
        <AuthVerificationLoader />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </>
    );
  }

  // Block suspended accounts from any protected route
  if (isSuspended && isProtectedRoute) {
    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <main className="flex-1">
          <SuspendedAccountScreen />
        </main>
        <Footer />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  // Protected Route: Teacher Approval Pending Screen
  if (activeSection === 'teacher-pending') {
    const canAccessPendingScreen =
      !!firebaseUser &&
      (teacherStatus === 'Pending' || verifiedRole === 'teacher' || verifiedRole === 'admin');
    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <main className="flex-1">
          {canAccessPendingScreen ? (
            <TeacherPendingScreen />
          ) : (
            <AccessDeniedPage requiredRole="teacher" attemptedSection="/teacher-pending" />
          )}
        </main>
        <Footer />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  // Protected Route: Teacher Workspace (strictly approved teacher or admin)
  if (activeSection === 'teacher-dashboard') {
    const isApprovedEducator =
      !!firebaseUser &&
      (verifiedRole === 'admin' || (verifiedRole === 'teacher' && teacherStatus === 'Approved'));
    const isPendingApplicant = !!firebaseUser && teacherStatus === 'Pending';

    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <main className="flex-1">
          {isApprovedEducator ? (
            <TeacherDashboard />
          ) : isPendingApplicant ? (
            <TeacherPendingScreen />
          ) : (
            <AccessDeniedPage requiredRole="teacher" attemptedSection="/teacher" />
          )}
        </main>
        <Footer />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  // Protected Route: Admin Workspace (strictly verifiedRole === 'admin')
  if (activeSection === 'admin-dashboard') {
    const isVerifiedAdmin = !!firebaseUser && verifiedRole === 'admin';
    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <main className="flex-1">
          {isVerifiedAdmin ? (
            <AdminDashboard />
          ) : (
            <AccessDeniedPage requiredRole="admin" attemptedSection="/admin" />
          )}
        </main>
        <Footer />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  // Student Panel Subsections (public catalog/practice/leaderboard allowed; personal dashboard/profile/bookmarks require login & active status)
  if (activeSection.startsWith('student-')) {
    if (PROTECTED_PRIVATE_STUDENT_SECTIONS.has(activeSection) && !firebaseUser) {
      return (
        <div className="min-h-screen flex flex-col bg-[#0B0F19]">
          <Navbar />
          <main className="flex-1">
            <AccessDeniedPage requiredRole="student" attemptedSection={resolvePublicPath(activeSection)} />
          </main>
          <Footer />
          <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
        </div>
      );
    }

    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <StudentLayout>
          {activeSection === 'student-dashboard' && <StudentDashboardHome />}
          {activeSection === 'student-new-tests' && <NewTestsSection showFilters={true} />}
          {activeSection === 'student-practice' && <StudentPractice />}
          {activeSection === 'student-performance' && <StudentPerformance />}
          {activeSection === 'student-leaderboard' && <LeaderboardSection />}
          {activeSection === 'student-previous-rank' && <StudentPreviousRank />}
          {activeSection === 'student-bookmarks' && <StudentBookmarks />}
          {activeSection === 'student-profile' && <StudentProfileSettings />}
        </StudentLayout>
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  // Public Informational Pages (About Us, Contact Us, Privacy Policy)
  if (activeSection === 'about' || activeSection === 'contact' || activeSection === 'privacy-policy') {
    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <main className="flex-1">
          {activeSection === 'about' && <AboutUsPage />}
          {activeSection === 'contact' && <ContactUsPage />}
          {activeSection === 'privacy-policy' && <PrivacyPolicyPage />}
        </main>
        <Footer />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  if (activeSection === 'not-found') {
    return (
      <div className="min-h-screen flex flex-col bg-[#0B0F19]">
        <Navbar />
        <main className="flex-1">
          <NotFoundPage />
        </main>
        <Footer />
        <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
      </div>
    );
  }

  // Standard Landing / Homepage
  return (
    <div className="min-h-screen flex flex-col bg-[#0B0F19]">
      <Navbar />
      <main className="flex-1">
        <Hero />
        <QuickCategories />
        <NewTestsSection limit={6} showFilters={false} />
        <LeaderboardSection />
      </main>
      <Footer />
      <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
    </div>
  );
}

const GlobalActionBanner: React.FC = () => {
  const { actionBanner, dismissActionBanner } = useQuiz();
  if (!actionBanner) return null;

  const styleMap = {
    error: 'bg-rose-950/95 border-rose-500/50 text-rose-100',
    warning: 'bg-amber-950/95 border-amber-500/50 text-amber-100',
    info: 'bg-sky-950/95 border-sky-500/50 text-sky-100',
    success: 'bg-emerald-950/95 border-emerald-500/50 text-emerald-100'
  } as const;

  return (
    <div
      role="alert"
      className={`fixed bottom-4 right-4 z-[80] max-w-md w-[calc(100%-2rem)] p-4 rounded-2xl border shadow-2xl backdrop-blur-md flex items-start gap-3 ${styleMap[actionBanner.type]}`}
    >
      {actionBanner.type === 'success' ? (
        <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400 mt-0.5" />
      ) : actionBanner.type === 'info' ? (
        <Info className="w-5 h-5 shrink-0 text-sky-400 mt-0.5" />
      ) : (
        <AlertCircle className="w-5 h-5 shrink-0 text-amber-400 mt-0.5" />
      )}
      <p className="text-xs leading-relaxed flex-1 font-medium">{actionBanner.message}</p>
      <button
        type="button"
        onClick={dismissActionBanner}
        className="p-1 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white transition cursor-pointer shrink-0"
        aria-label="Dismiss notification"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};

const ProfileSyncBanner: React.FC = () => {
  const { firebaseUser, profileLoadError, retryProfileSync, authLoading } = useQuiz();
  if (!firebaseUser || !profileLoadError) return null;

  return (
    <div
      role="alert"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-[79] max-w-md w-[calc(100%-2rem)] p-4 rounded-2xl border border-amber-500/40 bg-amber-950/95 text-amber-100 shadow-2xl backdrop-blur-md space-y-2.5"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="w-5 h-5 shrink-0 text-amber-400 mt-0.5" />
        <p className="text-xs leading-relaxed font-medium">{profileLoadError}</p>
      </div>
      <div className="pl-7">
        <button
          type="button"
          onClick={() => void retryProfileSync()}
          disabled={authLoading}
          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${authLoading ? 'animate-spin' : ''}`} />
          <span>{authLoading ? 'Retrying...' : 'Retry Profile Sync / पुनः प्रयास करें'}</span>
        </button>
      </div>
    </div>
  );
};

export function App() {
  return (
    <QuizProvider>
      <React.Suspense fallback={<div role="status">Loading page…</div>}><MainAppContent /></React.Suspense>
      <ProfileSyncBanner />
      <GlobalActionBanner />
      <SearchModal />
      <RoleSelectionModal />
    </QuizProvider>
  );
}

export default App;
