import type {
  ActiveExamTest,
  LeaderboardEntryDoc,
  QuestionState,
  StudentResponseKey,
  Test,
  TestAttempt
} from '../types/quiz';
import { auth } from './firebase';

async function requestJson<T>(path: string, payload?: unknown, requiresAuth = false): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method: payload === undefined ? 'GET' : 'POST', headers, cache: 'no-store' };
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(payload);
  }
  if (requiresAuth) {
    const user = auth.currentUser;
    if (!user) throw new Error('Please sign in to continue.');
    headers.Authorization = `Bearer ${await user.getIdToken()}`;
  }

  const response = await fetch(path, init);
  const data = await response.json().catch(() => ({})) as { error?: string } & Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : 'The request could not be completed.');
  }
  return data as T;
}

export async function fetchTrustedPublishedTests(): Promise<Test[]> {
  const response = await requestJson<{ tests?: Test[] }>('/api/exams/published');
  return Array.isArray(response.tests) ? response.tests : [];
}

export interface TrustedExamSession {
  sessionId: string;
  test: ActiveExamTest;
  startedAt: string;
  deadlineMs: number;
  leaderboardPublicId: string;
}

export function startTrustedExam(testId: string): Promise<TrustedExamSession> {
  return requestJson('/api/exams/start', { testId }, true);
}

export interface TrustedExamSubmission {
  attempt: TestAttempt;
  reviewTest: Test;
  leaderboardPublicId: string;
}

export function submitTrustedExam(params: {
  sessionId: string;
  answers: Record<string, StudentResponseKey>;
  questionStates: Record<string, QuestionState>;
}): Promise<TrustedExamSubmission> {
  return requestJson('/api/exams/submit', params, true);
}

export async function fetchTrustedLeaderboard(): Promise<LeaderboardEntryDoc[]> {
  const response = await requestJson<{ entries?: LeaderboardEntryDoc[] }>('/api/leaderboard');
  return Array.isArray(response.entries) ? response.entries : [];
}

export async function fetchMyLeaderboardPublicId(): Promise<string | null> {
  try {
    const response = await requestJson<{ studentId?: string | null }>('/api/leaderboard/me', undefined, true);
    return typeof response.studentId === 'string' ? response.studentId : null;
  } catch {
    return null;
  }
}
