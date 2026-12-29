import React from 'react';
import {
  BookOpen,
  LogOut,
  Flame,
  ChevronRight
} from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { formatGlobalRankStatus } from '../../lib/leaderboardFetch';
import { SafeAvatar } from '../Common/SafeAvatar';
import { STUDENT_WORKSPACE_NAV_ITEMS } from './studentNavItems';

interface StudentLayoutProps {
  children: React.ReactNode;
}

export const StudentLayout: React.FC<StudentLayoutProps> = ({ children }) => {
  const {
    activeSection,
    setActiveSection,
    studentProfile,
    verifiedRole,
    teacherStatus,
    setCurrentRole,
    personalGlobalRankStatus,
    isCurrentUserInGlobalTop10
  } = useQuiz();

  const globalRankDisplay = formatGlobalRankStatus({
    currentGlobalRank: studentProfile.currentGlobalRank,
    status: personalGlobalRankStatus,
    totalTestsAttempted: studentProfile.totalTestsAttempted,
    isInTopList: isCurrentUserInGlobalTop10
  });

  const canAccessTeacherPanel = verifiedRole === 'teacher' || verifiedRole === 'admin';
  const handleGoTeacherWorkspace = () => {
    setCurrentRole('teacher');
    if (verifiedRole === 'admin' || teacherStatus === 'Approved') {
      setActiveSection('teacher-dashboard');
    } else {
      setActiveSection('teacher-pending');
    }
  };

  const navigationItems = STUDENT_WORKSPACE_NAV_ITEMS;
  const currentTab = navigationItems.find(item => item.id === activeSection) || navigationItems[0];
  const CurrentIcon = currentTab.icon;

  return (
    <div className="w-full max-w-full overflow-x-clip min-h-[calc(100vh-3.5rem)] sm:min-h-[calc(100vh-4rem)] bg-[#0B0F19] text-slate-100 flex flex-col md:flex-row">
      {/* Mobile Section Context Bar (single consolidated navigation lives in the main Navbar menu) */}
      <div className="md:hidden w-full bg-slate-900/95 border-b border-white/10 px-3 sm:px-4 py-2.5 flex items-center gap-2.5 min-w-0">
        <div className="w-8 h-8 rounded-lg bg-[#FF8C32]/15 text-[#FF8C32] flex items-center justify-center shrink-0">
          <CurrentIcon className="w-4 h-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold text-white truncate">{currentTab.label}</div>
          <div className="text-[10px] text-slate-400 truncate">
            {studentProfile.name} • {globalRankDisplay.inlineLabel}
          </div>
        </div>
      </div>

      {/* Desktop & Tablet Sidebar */}
      <aside className="hidden md:flex flex-col w-64 lg:w-72 bg-[#0B0F19] border-r border-white/10 shrink-0">
        {/* Student Mini Card Header */}
        <div className="p-5 border-b border-white/10 flex items-center gap-3">
          <div className="relative">
            <SafeAvatar
              src={studentProfile.photoURL}
              alt={studentProfile.name}
              className="w-11 h-11 rounded-full object-cover border-2 border-[#FF8C32]"
              fallbackClassName="w-11 h-11 rounded-full bg-[#FF8C32]/20 border-2 border-[#FF8C32] text-[#FF8C32] font-bold text-base flex items-center justify-center select-none"
            />
            <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-emerald-500 border-2 border-[#0B0F19]" />
          </div>
          <div className="min-w-0">
            <h4 className="font-heading font-bold text-sm text-white truncate">
              {studentProfile.name}
            </h4>
            <div className="text-[11px] text-[#FF8C32] font-semibold truncate">
              {studentProfile.rankTitle}
            </div>
            <div className="text-[10px] text-slate-400 font-mono">
              Global Rank {globalRankDisplay.inlineLabel}
            </div>
          </div>
        </div>

        {/* Navigation Menu */}
        <nav className="p-3 space-y-1 flex-1 overflow-y-auto">
          {canAccessTeacherPanel && (
            <button
              onClick={handleGoTeacherWorkspace}
              className="w-full mb-3 flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-bold bg-purple-600/20 text-purple-300 border border-purple-500/30 hover:bg-purple-600/30 transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <BookOpen className="w-4 h-4 text-purple-400" />
                <span>Teacher Workspace</span>
              </div>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
          {navigationItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveSection(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                  isActive
                    ? 'bg-[#FF8C32] text-slate-950 font-bold shadow-md shadow-orange-500/10'
                    : 'text-slate-300 hover:text-white hover:bg-white/5'
                }`}
              >
                <div className="flex items-center gap-3">
                  <Icon className={`w-4 h-4 ${isActive ? 'text-slate-950' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </div>
                {isActive && <ChevronRight className="w-3.5 h-3.5" />}
              </button>
            );
          })}
        </nav>

        {/* Bottom Ninja Way Pill & Logout */}
        <div className="p-4 border-t border-white/10 space-y-3">
          <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/20 text-xs">
            <div className="flex items-center gap-1.5 text-[#FF8C32] font-bold text-[11px] mb-1">
              <Flame className="w-3.5 h-3.5" />
              <span>Ninja Examination Rule</span>
            </div>
            <p className="text-[10px] text-slate-400 leading-relaxed">
              Option E marks the question as "Unattempted" with 0 negative deduction.
            </p>
          </div>

          <button
            onClick={() => setActiveSection('home')}
            className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Return to Homepage</span>
          </button>
        </div>
      </aside>

      {/* Main Content Viewport (uses single root document scroll) */}
      <main className="flex-1 w-full max-w-full min-w-0 pb-12 px-3 py-4 sm:p-6 lg:p-8">
        {children}
      </main>
    </div>
  );
};

