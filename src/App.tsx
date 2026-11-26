import React, { lazy, Suspense } from 'react';
import { QuizProvider, useQuiz } from './context/QuizContext';
import { Navbar } from './components/Navbar';
import { Hero } from './components/Hero';
import { QuickCategories } from './components/QuickCategories';
import { NewTestsSection } from './components/NewTestsSection';
import { LeaderboardSection } from './components/LeaderboardSection';
import { Footer } from './components/Footer';

// Student Panel Components
const StudentLayout = lazy(() => import('./components/StudentPanel/StudentLayout').then(module => ({ default: module.StudentLayout })));
const StudentDashboardHome = lazy(() => import('./components/StudentPanel/StudentDashboardHome').then(module => ({ default: module.StudentDashboardHome })));
const StudentPractice = lazy(() => import('./components/StudentPanel/StudentPractice').then(module => ({ default: module.StudentPractice })));
const StudentPerformance = lazy(() => import('./components/StudentPanel/StudentPerformance').then(module => ({ default: module.StudentPerformance })));
const StudentPreviousRank = lazy(() => import('./components/StudentPanel/StudentPreviousRank').then(module => ({ default: module.StudentPreviousRank })));
const StudentBookmarks = lazy(() => import('./components/StudentPanel/StudentBookmarks').then(module => ({ default: module.StudentBookmarks })));
const StudentProfileSettings = lazy(() => import('./components/StudentPanel/StudentProfileSettings').then(module => ({ default: module.StudentProfileSettings })));

// Exam Engine Components
const TestInstructions = lazy(() => import('./components/ExamEngine/TestInstructions').then(module => ({ default: module.TestInstructions })));
const ExaminationScreen = lazy(() => import('./components/ExamEngine/ExaminationScreen').then(module => ({ default: module.ExaminationScreen })));
const TestResultScreen = lazy(() => import('./components/ExamEngine/TestResultScreen').then(module => ({ default: module.TestResultScreen })));

// Teacher & Admin Panels + Auth Guards
const TeacherDashboard = lazy(() => import('./components/TeacherPanel/TeacherDashboard').then(module => ({ default: module.TeacherDashboard })));
const AdminDashboard = lazy(() => import('./components/AdminPanel/AdminDashboard').then(module => ({ default: module.AdminDashboard })));
import { TeacherPendingScreen } from './components/Auth/TeacherPendingScreen';
import { AccessDeniedPage } from './components/Auth/AccessDeniedPage';
import { SuspendedAccountScreen } from './components/Auth/SuspendedAccountScreen';

const LazySearchModal = lazy(() => import('./components/SearchModal').then(module => ({ default: module.SearchModal })));
const LazyAuthModal = lazy(() => import('./components/Auth/AuthModal').then(module => ({ default: module.AuthModal })));
const LazyRoleSelectionModal = lazy(() => import('./components/Auth/RoleSelectionModal').then(module => ({ default: module.RoleSelectionModal })));

function SearchModalHost() {
  const { isSearchOpen } = useQuiz();
  return isSearchOpen ? <Suspense fallback={null}><LazySearchModal /></Suspense> : null;
}

function AuthModalHost() {
  const { isAuthModalOpen, closeAuthModal, authModalMode } = useQuiz();
  return isAuthModalOpen ? (
    <Suspense fallback={null}>
      <LazyAuthModal isOpen={isAuthModalOpen} onClose={closeAuthModal} initialMode={authModalMode} />
    </Suspense>
  ) : null;
}

function RoleSelectionModalHost() {
  const { isRoleSelectionModalOpen } = useQuiz();
  return isRoleSelectionModalOpen ? <Suspense fallback={null}><LazyRoleSelectionModal /></Suspense> : null;
}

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
        <AuthModalHost />
      </div>
    );
  }

  // If candidate is in the middle of a test cycle
  if (activeExam.status === 'instructions') {
    return (
      <>
        <TestInstructions />
        <AuthModalHost />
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
        <AuthModalHost />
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
        <AuthModalHost />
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
        <AuthModalHost />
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
        <AuthModalHost />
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
        <AuthModalHost />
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
        <AuthModalHost />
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
            <AccessDeniedPage requiredRole="student" attemptedSection={`/${activeSection}`} />
          </main>
          <Footer />
          <AuthModalHost />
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
        <AuthModalHost />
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
      <AuthModalHost />
    </div>
  );
}

export function App() {
  return (
    <QuizProvider>
      <Suspense fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#0B0F19] text-sm text-slate-300" role="status" aria-live="polite">
          Loading your workspace…
        </div>
      }>
        <MainAppContent />
        <SearchModalHost />
      </Suspense>
      <RoleSelectionModalHost />
    </QuizProvider>
  );
}

export default App;
