import { initializeApp } from 'firebase/app';
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  getToken as getAppCheckToken,
  type AppCheck,
} from 'firebase/app-check';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../../firebase-applet-config.json';
import type { AppCheckStatus } from '../../types/fieldops';

export const firebaseApp = initializeApp(firebaseConfig);
export const db = getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(firebaseApp);
export const storage = getStorage(firebaseApp);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_STORAGE_BUCKET = firebaseConfig.storageBucket || '';

let appCheckInstance: AppCheck | null = null;
let appCheckState: { status: AppCheckStatus; detail: string } = {
  status: 'unconfigured',
  detail:
    'Set VITE_RECAPTCHA_ENTERPRISE_SITE_KEY to enforce Firebase App Check attestation in production.',
};

function bootstrapAppCheck(): void {
  if (typeof window === 'undefined') return;
  const siteKey = (import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY || '').trim();
  const enableDebug =
    import.meta.env.DEV &&
    String(import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG || '').toLowerCase() === 'true';

  if (!siteKey) {
    appCheckState = {
      status: 'unconfigured',
      detail:
        'App Check site key not configured (VITE_RECAPTCHA_ENTERPRISE_SITE_KEY). Authenticated Firebase ID tokens still protect cloud requests.',
    };
    return;
  }

  try {
    if (enableDebug) {
      // Enable non-production debug mode only when explicitly opted in during local dev; never hardcode a token
      (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN =
        true;
    }
    appCheckInstance = initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaEnterpriseProvider(siteKey),
      isTokenAutoRefreshEnabled: true,
    });
    appCheckState = {
      status: enableDebug ? 'debug' : 'active',
      detail: enableDebug
        ? 'Firebase App Check initialized in development debug mode (ReCaptchaEnterpriseProvider).'
        : 'Firebase App Check active with reCAPTCHA Enterprise attestation.',
    };
  } catch (err) {
    appCheckState = {
      status: 'error',
      detail:
        err instanceof Error
          ? `App Check initialization error: ${err.message}`
          : 'App Check initialization error.',
    };
  }
}

bootstrapAppCheck();

export const appCheck = appCheckInstance;

export function getAppCheckDiagnostics(): { status: AppCheckStatus; detail: string } {
  return appCheckState;
}

export async function getAppCheckTokenSafe(): Promise<string | null> {
  if (!appCheckInstance) return null;
  try {
    const result = await getAppCheckToken(appCheckInstance, false);
    return result.token || null;
  } catch {
    return null;
  }
}

export async function getFirebaseIdTokenSafe(): Promise<string | null> {
  const currentUser = auth.currentUser;
  if (!currentUser) return null;
  try {
    return await currentUser.getIdToken();
  } catch {
    return null;
  }
}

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

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const isProd = typeof import.meta !== 'undefined' && Boolean(import.meta.env?.PROD);
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: isProd
      ? {
          emailVerified: auth.currentUser?.emailVerified,
          isAnonymous: auth.currentUser?.isAnonymous,
        }
      : {
          userId: auth.currentUser?.uid,
          email: auth.currentUser?.email,
          emailVerified: auth.currentUser?.emailVerified,
          isAnonymous: auth.currentUser?.isAnonymous,
          tenantId: auth.currentUser?.tenantId,
          providerInfo:
            auth.currentUser?.providerData?.map((provider) => ({
              providerId: provider.providerId,
              email: provider.email,
            })) || [],
        },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    // Permission denied on /test/connection still proves live connectivity to Firestore server
    if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
      return true;
    }
    return false;
  }
}

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signInWithGoogleRedirect() {
  return signInWithRedirect(auth, googleProvider);
}

export async function checkRedirectResult() {
  return getRedirectResult(auth);
}

export async function signOutUser() {
  return firebaseSignOut(auth);
}
