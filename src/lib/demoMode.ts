export const DEMO_SCORE_NOTICE = 'DEMO — scores are not official and are not saved';

/**
 * Strictly allows ONLY local loopback origins (localhost / 127.0.0.1 / ::1).
 * AI Studio preview origins (*.run.app), *.vercel.app, and custom public domains strictly return false.
 */
export function isLocalDevHostname(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return false;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function isPreviewHostname(hostname: string): boolean {
  return isLocalDevHostname(hostname);
}

/**
 * Pure fail-closed environment gate for opt-in local development Demo Mode.
 * Always returns false in production builds, non-serve mode, Vercel, AI Studio preview hosts, or Node.
 */
export function canEnableDemoMode(params: {
  isBuildDisabled?: boolean;
  isServeMode?: boolean;
  hostname?: string;
}): boolean {
  if (params.isBuildDisabled) return false;
  if (params.isServeMode === false) return false;
  if (!params.hostname) return false;
  return isLocalDevHostname(params.hostname);
}

/**
 * Runtime check used by the browser app.
 * Strictly requires vite serve (__ENABLE_LOCAL_DEMO__ === true) AND loopback localhost origin.
 * Never reads URL query parameters or hash fragments.
 */
export function isDemoModeEnvironment(): boolean {
  const isBuildDisabled =
    typeof __DISABLE_DEMO_MODE__ !== 'undefined' && __DISABLE_DEMO_MODE__ === true;
  if (isBuildDisabled) return false;
  const isServeMode =
    typeof __ENABLE_LOCAL_DEMO__ !== 'undefined' && __ENABLE_LOCAL_DEMO__ === true;
  if (!isServeMode) return false;
  if (typeof window === 'undefined') return false;
  return canEnableDemoMode({
    isBuildDisabled: false,
    isServeMode: true,
    hostname: window.location.hostname
  });
}

export function isDemoTestRecord(
  record: { id?: unknown; isDemo?: unknown } | null | undefined
): boolean {
  if (!record) return false;
  if (record.isDemo === true) return true;
  return typeof record.id === 'string' && record.id.startsWith('demo-');
}
