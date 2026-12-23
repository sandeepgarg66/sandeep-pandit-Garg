import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  updateProfile,
  setPersistence,
  browserLocalPersistence
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDocFromServer,
  type Firestore
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { formatFriendlyAuthError } from './studentMetrics';
import { isEmailPasswordAuthEnabled } from './authConfig';
import { getFirestoreInitSettings } from './firestoreResilience';

// Initialize Firebase App with provisioned credentials (do not replace project)
const app = initializeApp(firebaseConfig);

export const firebaseProjectScope = Object.freeze({
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId
});

// CRITICAL: Must pass firebaseConfig.firestoreDatabaseId to Firestore initialization
function createFirestoreClient(): Firestore {
  try {
    return initializeFirestore(
      app,
      getFirestoreInitSettings(typeof window !== 'undefined'),
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreClient();
export const auth = getAuth(app);

// Ensure persistent login across browser refreshes
setPersistence(auth, browserLocalPersistence).catch(err => {
  console.warn('Auth persistence setup notice:', err);
});

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account'
});

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Optional manual connection check helper (avoid eager server round-trip on boot)
export async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function getFriendlyAuthError(err: unknown): string {
  return formatFriendlyAuthError(err, { emailPasswordEnabled: isEmailPasswordAuthEnabled() });
}

function createDisabledEmailAuthError() {
  return Object.assign(new Error('Email/Password sign-in is disabled.'), {
    code: 'auth/operation-not-allowed'
  });
}

// Google Sign-In with popup helper
export async function signInWithGoogle() {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (error) {
    console.error('Google sign-in failed:', error);
    throw error;
  }
}

// Sign-Out helper
export async function logOutUser() {
  try {
    await signOut(auth);
  } catch (error) {
    console.error('Sign-out failed:', error);
    throw error;
  }
}

// Email & Password Registration
export async function registerWithEmailPassword(email: string, pass: string, displayName: string) {
  if (!isEmailPasswordAuthEnabled()) {
    throw createDisabledEmailAuthError();
  }
  try {
    const userCredential = await createUserWithEmailAndPassword(auth, email, pass);
    if (displayName) {
      await updateProfile(userCredential.user, { displayName });
    }
    return userCredential.user;
  } catch (error) {
    console.error('Registration failed:', error);
    throw error;
  }
}

// Email & Password Sign In
export async function loginWithEmailPassword(email: string, pass: string) {
  if (!isEmailPasswordAuthEnabled()) {
    throw createDisabledEmailAuthError();
  }
  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, pass);
    return userCredential.user;
  } catch (error) {
    console.error('Sign-in failed:', error);
    throw error;
  }
}

// Forgot Password Reset Email
export async function resetUserPassword(email: string) {
  if (!isEmailPasswordAuthEnabled()) {
    throw createDisabledEmailAuthError();
  }
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (error) {
    console.error('Password reset failed:', error);
    throw error;
  }
}
