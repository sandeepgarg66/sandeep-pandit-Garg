import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

export const LEGACY_PROJECT_ID = 'strange-world-2lkcn';
export const LEGACY_ROOT_OWNER_EMAIL = 'sandeepgarg6375494692@gmail.com';

export const SPARK_PROJECT_ID = 'sanskar-x-narutoquiz';
export const SPARK_DATABASE_ID = '(default)';
export const SPARK_BOOTSTRAP_OWNER_EMAIL = 'flutterflow6375@gmail.com';

export const GOOGLE_SIGN_IN_PROVIDER = 'google.com';

export interface BootstrapOwnerProjectScope {
  projectId?: string | null;
  databaseId?: string | null;
  firestoreDatabaseId?: string | null;
}

export interface BootstrapOwnerPolicy {
  mode: 'legacy' | 'spark' | 'none';
  projectId: string | null;
  databaseId: string | null;
  ownerEmail: string | null;
  requireGoogleProvider: boolean;
}

export interface BootstrapOwnerCandidate {
  email?: string | null;
  emailVerified?: boolean | null;
  signInProvider?: string | null;
}

export const DEFAULT_BOOTSTRAP_OWNER_SCOPE: Readonly<BootstrapOwnerProjectScope> = Object.freeze({
  projectId: typeof firebaseConfig?.projectId === 'string' ? firebaseConfig.projectId : '',
  databaseId:
    typeof firebaseConfig?.firestoreDatabaseId === 'string'
      ? firebaseConfig.firestoreDatabaseId
      : ''
});

function normalizeEmail(email?: string | null): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function readScopeDatabaseId(scope?: BootstrapOwnerProjectScope | null): string {
  if (!scope) return '';
  if (typeof scope.databaseId === 'string') return scope.databaseId.trim();
  if (typeof scope.firestoreDatabaseId === 'string') return scope.firestoreDatabaseId.trim();
  return '';
}

/**
 * Resolves the bootstrap root-owner policy for the given Firebase project + database.
 * - `sanskar-x-narutoquiz` + `(default)` => ONLY verified Google login `flutterflow6375@gmail.com`.
 * - `strange-world-2lkcn` => legacy verified root owner email (preserved unchanged).
 * - Any unknown project, lookalike project, missing scope, or non-default Spark database => DENY.
 */
export function resolveBootstrapOwnerPolicy(
  scope: BootstrapOwnerProjectScope | null | undefined = DEFAULT_BOOTSTRAP_OWNER_SCOPE
): BootstrapOwnerPolicy {
  const projectId = typeof scope?.projectId === 'string' ? scope.projectId.trim() : '';
  const databaseId = readScopeDatabaseId(scope);

  if (projectId === SPARK_PROJECT_ID) {
    if (databaseId !== SPARK_DATABASE_ID) {
      return {
        mode: 'none',
        projectId,
        databaseId: databaseId || null,
        ownerEmail: null,
        requireGoogleProvider: true
      };
    }
    return {
      mode: 'spark',
      projectId: SPARK_PROJECT_ID,
      databaseId: SPARK_DATABASE_ID,
      ownerEmail: SPARK_BOOTSTRAP_OWNER_EMAIL,
      requireGoogleProvider: true
    };
  }

  if (projectId === LEGACY_PROJECT_ID) {
    return {
      mode: 'legacy',
      projectId: LEGACY_PROJECT_ID,
      databaseId: databaseId || null,
      ownerEmail: LEGACY_ROOT_OWNER_EMAIL,
      requireGoogleProvider: false
    };
  }

  return {
    mode: 'none',
    projectId: projectId || null,
    databaseId: databaseId || null,
    ownerEmail: null,
    requireGoogleProvider: true
  };
}

export function resolveBootstrapOwnerEmail(
  scope: BootstrapOwnerProjectScope | null | undefined = DEFAULT_BOOTSTRAP_OWNER_SCOPE
): string | null {
  return resolveBootstrapOwnerPolicy(scope).ownerEmail;
}

export function isSparkBootstrapScope(
  scope: BootstrapOwnerProjectScope | null | undefined = DEFAULT_BOOTSTRAP_OWNER_SCOPE
): boolean {
  return resolveBootstrapOwnerPolicy(scope).mode === 'spark';
}

export function extractSignInProviderFromClaims(
  claims?: Record<string, unknown> | null
): string | null {
  if (!claims || typeof claims !== 'object') return null;
  const firebaseClaim = claims.firebase;
  if (!firebaseClaim || typeof firebaseClaim !== 'object' || Array.isArray(firebaseClaim)) {
    return null;
  }
  const provider = (firebaseClaim as Record<string, unknown>).sign_in_provider;
  return typeof provider === 'string' && provider.trim() ? provider.trim() : null;
}

export function isBootstrapOwnerEmail(
  email?: string | null,
  scope: BootstrapOwnerProjectScope | null | undefined = DEFAULT_BOOTSTRAP_OWNER_SCOPE
): boolean {
  const ownerEmail = resolveBootstrapOwnerEmail(scope);
  if (!ownerEmail) return false;
  return normalizeEmail(email) === ownerEmail;
}

export function isVerifiedBootstrapOwner(
  candidate?: BootstrapOwnerCandidate | null,
  scope: BootstrapOwnerProjectScope | null | undefined = DEFAULT_BOOTSTRAP_OWNER_SCOPE
): boolean {
  const policy = resolveBootstrapOwnerPolicy(scope);
  if (!policy.ownerEmail || !candidate) return false;
  if (normalizeEmail(candidate.email) !== policy.ownerEmail) return false;
  if (candidate.emailVerified !== true) return false;
  if (policy.requireGoogleProvider && candidate.signInProvider !== GOOGLE_SIGN_IN_PROVIDER) {
    return false;
  }
  return true;
}
