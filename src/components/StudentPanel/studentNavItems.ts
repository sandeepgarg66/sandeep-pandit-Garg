import {
  LayoutDashboard,
  FileCheck,
  BookOpen,
  TrendingUp,
  Trophy,
  History,
  Bookmark,
  User
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface StudentWorkspaceNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
}

export const STUDENT_WORKSPACE_NAV_ITEMS: readonly StudentWorkspaceNavItem[] = [
  { id: 'student-dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'student-new-tests', label: 'New Tests', icon: FileCheck },
  { id: 'student-practice', label: 'Practice Hub', icon: BookOpen },
  { id: 'student-performance', label: 'Performance', icon: TrendingUp },
  { id: 'student-leaderboard', label: 'Leaderboard', icon: Trophy },
  { id: 'student-previous-rank', label: 'My Previous Rank', icon: History },
  { id: 'student-bookmarks', label: 'Bookmarks', icon: Bookmark },
  { id: 'student-profile', label: 'Profile & Settings', icon: User }
];
