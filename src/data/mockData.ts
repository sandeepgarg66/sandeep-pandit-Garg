import {
  Test,
  Question,
  StudentProfile,
  LeaderboardEntry,
  BookmarkedQuestion,
  TeacherProfile,
  AdminAuditLog,
  NotificationAnnouncement,
  PYQSet,
  PlatformSettings
} from '../types/quiz';

export const MOCK_QUESTIONS: Question[] = [];


export const MOCK_TESTS: Test[] = [];


export const INITIAL_STUDENT_PROFILE: StudentProfile = {
  uid: '',
  name: 'Candidate Aspirant',
  email: '',
  photoURL: '',
  rankTitle: 'Candidate Aspirant',
  totalTestsAttempted: 0,
  totalQuestionsSolved: 0,
  averageAccuracy: 0,
  lifetimePoints: 0,
  currentDailyPoints: 0,
  currentWeeklyPoints: 0,
  currentGlobalRank: 0,
  streakDays: 0,
  recentTestActivity: []
};

export const DAILY_LEADERBOARD: LeaderboardEntry[] = [];

export const WEEKLY_LEADERBOARD: LeaderboardEntry[] = [];

export const GLOBAL_LEADERBOARD: LeaderboardEntry[] = [];

export const INITIAL_BOOKMARKS: BookmarkedQuestion[] = [];

export const MOCK_TEACHERS: TeacherProfile[] = [];

export const MOCK_AUDIT_LOGS: AdminAuditLog[] = [];

export const MOCK_NOTIFICATIONS: NotificationAnnouncement[] = [];

export const MOCK_PYQS: PYQSet[] = [];

export const INITIAL_PLATFORM_SETTINGS: PlatformSettings = {
  enforceOneAttempt: true,
  enforceOptionE: true,
  enableNegativeMarkingDefault: true,
  defaultNegativeMarkPenalty: 0.33,
  dailyChallengeTestId: '',
  featuredTestIds: [],
  bannerAnnouncement: '',
  isBannerActive: false
};

