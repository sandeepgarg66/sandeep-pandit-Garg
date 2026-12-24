import React from 'react';
import { AlertCircle, CheckCircle2, Info, RefreshCw, X } from 'lucide-react';
import { QuizProvider, useQuiz } from './context/QuizContext';
import { Navbar } from './components/Navbar';
import { Hero } from './components/Hero';
import { QuickCategories } from './components/QuickCategories';
import { NewTestsSection } from './components/NewTestsSection';
import { LeaderboardSection } from './components/LeaderboardSection';
import { Footer } from './components/Footer';
import { lazyWithRetry } from './lib/lazyWithRetry';
import {
  ChunkLoadErrorBoundary,
  ModalLoadingFallback,
  RouteLoadingFallback
} from './components/Common/ChunkRecovery';

// Deferred Modals (loaded only when opened)
const SearchModal = lazyWithRetry(() => import('./components/SearchModal').then(({ SearchModal }) => ({ default: SearchModal })));
const AuthModal = lazyWithRetry(() => import('./components/Auth/AuthModal').then(({ AuthModal }) => ({ default: AuthModal })));
const RoleSelectionModal = lazyWithRetry(() => import('./components/Auth/RoleSelectionModal').then(({ RoleSelectionModal }) => ({ default: RoleSelectionModal })));

// Student Panel Components
const StudentLayout = lazyWithRetry(() => import('./components/StudentPanel/StudentLayout').then(({ StudentLayout }) => ({ default: StudentLayout }))); 
const StudentDashboardHome = lazyWithRetry(() => import('./components/StudentPanel/StudentDashboardHome').then(({ StudentDashboardHome }) => ({ default: StudentDashboardHome }))); 
const StudentPractice = lazyWithRetry(() => import('./components/StudentPanel/StudentPractice').then(({ StudentPractice }) => ({ default: StudentPractice }))); 
const StudentPerformance = lazyWithRetry(() => import('./components/StudentPanel/StudentPerformance').then(({ StudentPerformance }) => ({ default: StudentPerformance }))); 
const StudentPreviousRank = lazyWithRetry(() => import('./components/StudentPanel/StudentPreviousRank').then(({ StudentPreviousRank }) => ({ default: StudentPreviousRank }))); 
const StudentBookmarks = lazyWithRetry(() => import('./components/StudentPanel/StudentBookmarks').then(({ StudentBookmarks }) => ({ default: StudentBookmarks }))); 
const StudentProfileSettings = lazyWithRetry(() => import('./components/StudentPanel/StudentProfileSettings').then(({ StudentProfileSettings }) => ({ default: StudentProfileSettings }))); 

// Exam Engine Components
const TestInstructions = lazyWithRetry(() => import('./components/ExamEngine/TestInstructions').then(({ TestInstructions }) => ({ default: TestInstructions }))); 
const ExaminationScreen = lazyWithRetry(() => import('./components/ExamEngine/ExaminationScreen').then(({ ExaminationScreen }) => ({ default: ExaminationScreen }))); 
const TestResultScreen = lazyWithRetry(() => import('./components/ExamEngine/TestResultScreen').then(({ TestResultScreen }) => ({ default: TestResultScreen }))); 

// Teacher & Admin Panels + Auth Guards
const TeacherDashboard = lazyWithRetry(() => import('./components/TeacherPanel/TeacherDashboard').then(({ TeacherDashboard }) => ({ default: TeacherDashboard }))); 
const AdminDashboard = lazyWithRetry(() => import('./components/AdminPanel/AdminDashboard').then(({ AdminDashboard }) => ({ default: AdminDashboard }))); 
const TeacherPendingScreen = lazyWithRetry(() => import('./components/Auth/TeacherPendingScreen').then(({ TeacherPendingScreen }) => ({ default: TeacherPendingScreen }))); 
const AccessDeniedPage = lazyWithRetry(() => import('./components/Auth/AccessDeniedPage').then(({ AccessDeniedPage }) => ({ default: AccessDeniedPage }))); 
const SuspendedAccountScreen = lazyWithRetry(() => import('./components/Auth/SuspendedAccountScreen').then(({ SuspendedAccountScreen }) => ({ default: SuspendedAccountScreen }))); 
const AboutUsPage = lazyWithRetry(() => import('./components/Pages/AboutUsPage').then(({ AboutUsPage }) => ({ default: AboutUsPage }))); 
const ContactUsPage = lazyWithRetry(() => import('./components/Pages/ContactUsPage').then(({ ContactUsPage }) => ({ default: ContactUsPage }))); 
const PrivacyPolicyPage = lazyWithRetry(() => import('./components/Pages/PrivacyPolicyPage').then(({ PrivacyPolicyPage }) => ({ default: PrivacyPolicyPage }))); 
const NotFoundPage = lazyWithRetry(() => import('./components/Pages/NotFoundPage').then(({ NotFoundPage }) => ({ default: NotFoundPage }))); 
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
    firebaseUser,
    verifiedRole,
    accountStatus,
    teacherStatus,
    authLoading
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
      </div>
    );
  }

  // If candidate is in the middle of a test cycle
  if (activeExam.status === 'instructions') {
    return <TestInstructions />;
  }

  if (activeExam.status === 'in_progress') {
    return <ExaminationScreen />;
  }

  if (activeExam.status === 'submitted' || activeExam.status === 'review') {
    return <TestResultScreen />;
  }

  const isProtectedRoute =
    activeSection === 'admin-dashboard' ||
    activeSection === 'teacher-dashboard' ||
    activeSection === 'teacher-pending' ||
    PROTECTED_PRIVATE_STUDENT_SECTIONS.has(activeSection);

  if (authLoading && isProtectedRoute) {
    return <AuthVerificationLoader />;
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
          {activeSection === 'student-leaderboard' && <LeaderboardSection embedded />}
          {activeSection === 'student-previous-rank' && <StudentPreviousRank />}
          {activeSection === 'student-bookmarks' && <StudentBookmarks />}
          {activeSection === 'student-profile' && <StudentProfileSettings />}
        </StudentLayout>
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

const LazyModalsLayer: React.FC = () => {
  const {
    isAuthModalOpen,
    closeAuthModal,
    authModalMode,
    isSearchOpen,
    isRoleSelectionModalOpen
  } = useQuiz();

  return (
    <>
      {isAuthModalOpen && (
        <React.Suspense fallback={<ModalLoadingFallback />}>
          <AuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
        </React.Suspense>
      )}
      {isSearchOpen && (
        <React.Suspense fallback={<ModalLoadingFallback />}>
          <SearchModal />
        </React.Suspense>
      )}
      {isRoleSelectionModalOpen && (
        <React.Suspense fallback={<ModalLoadingFallback />}>
          <RoleSelectionModal />
        </React.Suspense>
      )}
    </>
  );
};

export function App() {
  return (
    <QuizProvider>
      <ChunkLoadErrorBoundary>
        <React.Suspense fallback={<RouteLoadingFallback />}>
          <MainAppContent />
        </React.Suspense>
        <LazyModalsLayer />
      </ChunkLoadErrorBoundary>
      <ProfileSyncBanner />
      <GlobalActionBanner />
    </QuizProvider>
  );
}

export default App;
