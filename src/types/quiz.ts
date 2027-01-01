export type TestCategory =
  | 'Daily Test'
  | 'Weekly Test'
  | 'Mock Test'
  | 'PYQ Test'
  | 'Chapter Test'
  | 'Subject-wise Test';

export type TestStatus =
  | 'Draft'
  | 'Pending Approval'
  | 'Approved'
  | 'Published'
  | 'Scheduled'
  | 'Unpublished'
  | 'Archived'
  | 'Rejected';

export type UserRole = 'student' | 'teacher' | 'admin';

export interface UserAccount {
  uid: string;
  id?: string;
  name: string;
  displayName?: string;
  email: string;
  photoURL?: string;
  role: UserRole;
  requestedRole?: 'student' | 'teacher';
  accountStatus: 'Active' | 'Suspended';
  teacherApprovalStatus: 'None' | 'Pending' | 'Approved' | 'Rejected' | 'Suspended';
  qualification?: string;
  specialization?: string;
  appliedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectionReason?: string;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type QuestionOptionKey = 'A' | 'B' | 'C' | 'D';
export type StudentResponseKey = 'A' | 'B' | 'C' | 'D' | 'E'; // E = Unattempted / No Response

export type QuestionState =
  | 'answered'
  | 'not_answered'
  | 'not_visited'
  | 'marked_for_review'
  | 'answered_and_marked';

export interface Question {
  id: string;
  testId?: string;
  statement: string;
  statementHindi?: string;
  imageURL?: string;
  options: {
    A: string;
    B: string;
    C: string;
    D: string;
  };
  correctAnswer: QuestionOptionKey;
  explanation: string;
  subject: string;
  topic: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  marks: number;
  createdBy?: string;
  createdByName?: string;
}

export interface Test {
  id: string;
  title: string;
  description: string;
  category: TestCategory;
  subject: string;
  topic: string;
  durationMinutes: number;
  totalQuestions: number;
  maxMarks: number;
  marksPerCorrect: number;
  negativeMarkingEnabled: boolean;
  negativeMarks: number;
  startDate?: string;
  endDate?: string;
  status: TestStatus;
  approvalStatus?: 'Pending' | 'Approved' | 'Rejected';
  createdBy: string;
  teacherName?: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedByName?: string;
  rejectedAt?: string;
  rejectionReason?: string;
  submittedAt?: string;
  updatedAt?: string;
  draftVersion?: number;
  createdAt: string;
  questions: Question[];
  isDemo?: boolean;
  hasPrivateAnswerKeys?: boolean;
  questionStorage?: 'inline' | 'chunks';
  chunkCount?: number;
  answerKeyMigratedAt?: string;
}

export interface CandidateQuestionChunkDoc {
  testId: string;
  chunkIndex: number;
  questions: SanitizedExamQuestion[];
  updatedAt?: string;
}

export interface PrivateQuestionKey {
  correctAnswer: QuestionOptionKey;
  explanation: string;
  marks: number;
}

export interface TestAnswerKeyDoc {
  testId: string;
  createdBy: string;
  questionKeys: Record<string, PrivateQuestionKey>;
  questionCount: number;
  updatedAt: string;
}

export interface ExamSessionMetadata {
  sessionId: string;
  testId: string;
  studentId: string;
  startedAt: string;
  serverDeadlineMs: number;
}

export interface TestAttempt {
  id: string;
  testId: string;
  testTitle: string;
  category: TestCategory;
  subject: string;
  studentId: string;
  studentName: string;
  answers: Record<string, StudentResponseKey>; // questionId -> A|B|C|D|E
  questionStates: Record<string, QuestionState>;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number; // Includes explicit Option E and unselected
  obtainedMarks: number;
  maxMarks: number;
  accuracy: number; // percentage
  timeTakenSeconds: number;
  startedAt: string;
  submittedAt: string;
  rank?: number;
  totalParticipants?: number;
  standingKey?: string;
  isDemo?: boolean;
}

export interface StudentProfile {
  uid: string;
  name: string;
  email: string;
  photoURL: string;
  rankTitle: string; // e.g. "Special Jonin", "Hokage Aspirant"
  totalTestsAttempted: number;
  totalQuestionsSolved: number;
  averageAccuracy: number;
  lifetimePoints: number;
  currentDailyPoints: number;
  currentWeeklyPoints: number;
  currentMonthlyPoints?: number;
  currentGlobalRank: number;
  streakDays: number;
  recentTestActivity: {
    testName: string;
    date: string;
    score: number;
    maxScore: number;
    accuracy: number;
  }[];
}

export interface LeaderboardEntry {
  rank: number;
  studentId: string;
  name: string;
  avatar: string;
  points: number;
  accuracy: number;
  badge: 'Genin' | 'Chunin' | 'Jonin' | 'ANBU' | 'Hokage';
  testsAttempted: number;
  change: 'up' | 'down' | 'same';
}

export interface ImmutableAttemptScorecard {
  attemptId: string;
  testId: string;
  testTitle: string;
  category: TestCategory;
  subject: string;
  studentId: string;
  studentName: string;
  correctCount?: number;
  wrongCount?: number;
  unansweredCount?: number;
  totalQuestions?: number;
  obtainedMarks?: number;
  maxMarks?: number;
  accuracy?: number;
  timeTakenSeconds: number;
  startedAt: string;
  submittedAt: string;
  rank?: number;
  totalParticipants?: number;
  isDemo?: boolean;
  scoreOnly: true;
}

export interface BookmarkedQuestion {
  userId?: string;
  questionId: string;
  question: Question;
  savedDate: string;
  notes?: string;
}

export interface SubjectItem {
  id: string;
  name: string;
  hindiName: string;
  iconName: string;
  totalTests: number;
  totalQuestions: number;
  topics: string[];
}

export interface TeacherProfile {
  id: string;
  name: string;
  email: string;
  photoURL: string;
  qualification: string;
  specialization: string;
  status: 'Approved' | 'Pending' | 'Rejected' | 'Suspended';
  testsCreated: number;
  joinedDate: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectionReason?: string;
}

export interface AdminAuditLog {
  id: string;
  timestamp: string;
  actor: string;
  actorRole: 'Admin' | 'Teacher' | 'System' | 'Student';
  action: string;
  target: string;
  status: 'Success' | 'Warning' | 'Notice';
  ipAddress?: string;
  targetUserUid?: string;
  previousRole?: string;
  newRole?: string;
  actionPerformed?: string;
  adminUid?: string;
  reason?: string;
  category?: 'role_management' | 'account_status' | 'teacher_approval' | 'assessment' | 'system' | 'general';
}

export interface NotificationAnnouncement {
  id: string;
  title: string;
  message: string;
  targetAudience: 'All' | 'Students' | 'Teachers';
  type: 'info' | 'warning' | 'celebration' | 'alert';
  createdAt: string;
  isActive: boolean;
  bannerDisplay: boolean;
}

export interface PYQSet {
  id: string;
  examName: string;
  year: number;
  subject: string;
  totalQuestions: number;
  testId?: string;
  difficulty: 'Moderate' | 'Hard' | 'Tough';
}

export interface PlatformSettings {
  enforceOneAttempt: boolean;
  enforceOptionE: boolean; // 5-option OMR standard
  enableNegativeMarkingDefault: boolean;
  defaultNegativeMarkPenalty: number;
  sessionTimeoutMinutes?: number;
  dailyChallengeTestId: string;
  featuredTestIds: string[];
  bannerAnnouncement: string;
  isBannerActive: boolean;
  dailyResetAt?: string;
  weeklyResetAt?: string;
  monthlyResetAt?: string;
}

export interface SanitizedExamQuestion {
  id: string;
  testId?: string;
  statement: string;
  statementHindi?: string;
  imageURL?: string;
  options: {
    A: string;
    B: string;
    C: string;
    D: string;
  };
  subject: string;
  topic: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  marks: number;
  createdBy?: string;
  createdByName?: string;
}

export type ActiveExamTest = Omit<Test, 'questions'> & {
  questions: (Question | SanitizedExamQuestion)[];
};

export interface LeaderboardEntryDoc {
  id: string;
  studentId: string;
  name: string;
  avatar: string;
  lifetimePoints: number;
  dailyPoints: number;
  weeklyPoints: number;
  monthlyPoints?: number;
  lastDailyUpdatedAt?: string;
  lastWeeklyUpdatedAt?: string;
  lastMonthlyUpdatedAt?: string;
  testsAttempted: number;
  totalCorrect: number;
  totalAttemptedQuestions: number;
  updatedAt: string;
}

