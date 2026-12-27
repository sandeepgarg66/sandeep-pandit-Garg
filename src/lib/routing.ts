export const SECTION_TO_PATH: Record<string, string> = {
  'home': '/',
  'about': '/about',
  'contact': '/contact',
  'privacy-policy': '/privacy-policy',
  'student-new-tests': '/new-tests',
  'student-practice': '/practice',
  'student-leaderboard': '/leaderboard',
  'student-dashboard': '/student',
  'student-performance': '/student/performance',
  'student-previous-rank': '/student/rank',
  'student-bookmarks': '/student/bookmarks',
  'student-profile': '/student/profile',
  'teacher-dashboard': '/teacher',
  'teacher-pending': '/teacher-pending',
  'admin-dashboard': '/admin'
};

const SAFE_RANK_TARGET_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export interface StudentRankTarget {
  testId: string;
  attemptId?: string;
}

export function sanitizeRankTargetId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_RANK_TARGET_ID_REGEX.test(trimmed) ? trimmed : null;
}

export function buildStudentRankPath(target?: StudentRankTarget | null): string {
  const base = SECTION_TO_PATH['student-previous-rank'] || '/student/rank';
  const testId = sanitizeRankTargetId(target?.testId);
  if (!testId) return base;
  const params = new URLSearchParams({ testId });
  const attemptId = sanitizeRankTargetId(target?.attemptId);
  if (attemptId) {
    params.set('attemptId', attemptId);
  }
  return `${base}?${params.toString()}`;
}

export function parseStudentRankTarget(search = '', hash = ''): StudentRankTarget | null {
  let queryString = '';
  if (typeof search === 'string' && search.trim()) {
    queryString = search.trim().replace(/^\?/, '');
  } else if (typeof hash === 'string' && hash.includes('?')) {
    queryString = hash.slice(hash.indexOf('?') + 1);
  }
  if (!queryString) return null;

  try {
    const params = new URLSearchParams(queryString);
    const testId = sanitizeRankTargetId(params.get('testId'));
    if (!testId) return null;
    const attemptId = sanitizeRankTargetId(params.get('attemptId'));
    return attemptId ? { testId, attemptId } : { testId };
  } catch {
    return null;
  }
}

export function resolveSectionFromPath(pathname: string, hash = ''): string {
  const rawHashFull = String(hash || '')
    .replace(/^#\/?/, '')
    .trim();
  const rawHash = rawHashFull
    .split('?')[0]
    .replace(/\/+$/, '')
    .trim()
    .toLowerCase();
  const rawPath =
    String(pathname || '/')
      .split('?')[0]
      .replace(/\/+$/, '')
      .trim()
      .toLowerCase() || '/';

  const candidate = rawHash || rawPath;

  if (candidate === '/' || candidate === '' || candidate === 'home') return 'home';
  if (candidate === '/about' || candidate === 'about') return 'about';
  if (candidate === '/contact' || candidate === 'contact') return 'contact';
  if (candidate === '/privacy-policy' || candidate === 'privacy-policy' || candidate === '/privacy') {
    return 'privacy-policy';
  }
  if (candidate === '/new-tests' || candidate === 'new-tests' || candidate === 'student-new-tests') {
    return 'student-new-tests';
  }
  if (candidate === '/practice' || candidate === 'practice' || candidate === 'student-practice') {
    return 'student-practice';
  }
  if (candidate === '/leaderboard' || candidate === 'leaderboard' || candidate === 'student-leaderboard') {
    return 'student-leaderboard';
  }
  if (
    candidate === '/student' ||
    candidate === '/student-dashboard' ||
    candidate === 'student' ||
    candidate === 'student-dashboard'
  ) {
    return 'student-dashboard';
  }
  if (candidate === '/student/performance' || candidate === 'student/performance' || candidate === 'student-performance') {
    return 'student-performance';
  }
  if (candidate === '/student/rank' || candidate === 'student/rank' || candidate === 'student-previous-rank') {
    return 'student-previous-rank';
  }
  if (candidate === '/student/bookmarks' || candidate === 'student/bookmarks' || candidate === 'student-bookmarks') {
    return 'student-bookmarks';
  }
  if (candidate === '/student/profile' || candidate === 'student/profile' || candidate === 'student-profile') {
    return 'student-profile';
  }
  if (
    candidate === '/teacher' ||
    candidate === '/teacher-dashboard' ||
    candidate === 'teacher' ||
    candidate === 'teacher-dashboard'
  ) {
    return 'teacher-dashboard';
  }
  if (candidate === '/teacher-pending' || candidate === 'teacher-pending') {
    return 'teacher-pending';
  }
  if (
    candidate === '/admin' ||
    candidate === '/admin-dashboard' ||
    candidate === 'admin' ||
    candidate === 'admin-dashboard'
  ) {
    return 'admin-dashboard';
  }

  return 'not-found';
}

export function resolveSectionFromLocation(): string {
  if (typeof window === 'undefined') return 'home';
  return resolveSectionFromPath(window.location.pathname, window.location.hash);
}

/**
 * Resolves an internal section token (e.g. 'student-performance', 'student-bookmarks',
 * 'teacher-dashboard', 'admin-dashboard') or raw path to its canonical user-facing public URL path.
 * Guarantees that internal state tokens are never exposed in access denied or error screens.
 */
export function resolvePublicPath(sectionOrPath?: string): string {
  if (!sectionOrPath || typeof sectionOrPath !== 'string') {
    if (typeof window !== 'undefined' && window.location.pathname) {
      return window.location.pathname;
    }
    return '/';
  }

  const trimmed = sectionOrPath.trim();
  if (!trimmed || trimmed === '/') return '/';

  // Direct section key lookup
  if (SECTION_TO_PATH[trimmed]) {
    return SECTION_TO_PATH[trimmed];
  }

  // Handle slash-prefixed internal token (e.g. '/student-performance' or '/teacher-dashboard')
  const withoutLeadingSlash = trimmed.replace(/^\/+/, '');
  if (SECTION_TO_PATH[withoutLeadingSlash]) {
    return SECTION_TO_PATH[withoutLeadingSlash];
  }

  // If already a valid public path (e.g. '/student/performance', '/teacher', '/admin', '/new-tests')
  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  return `/${trimmed}`;
}

