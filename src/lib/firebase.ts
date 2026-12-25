import { initializeApp } from 'firebase/app';
import {
  ConfirmationResult,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { formatGoogleAuthError } from './firebaseAuthErrors';

export { formatGoogleAuthError };

export function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

const app = initializeApp(firebaseConfig);
const typedConfig = firebaseConfig as Record<string, string | undefined>;
const databaseId = typedConfig.firestoreDatabaseId;

// Cloud Firestore & Auth enabled using the provisioned project in firebase-applet-config.json
export const LOCAL_ONLY_MODE = false;

function createFirestoreInstance() {
  if (LOCAL_ONLY_MODE) {
    return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  }
  try {
    return databaseId
      ? initializeFirestore(
          app,
          { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) },
          databaseId,
        )
      : initializeFirestore(app, {
          localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
        });
  } catch {
    return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
// Keep basic Google Sign-In identity-only so users aren't blocked by extra Drive consent screens
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Dedicated provider with Drive scope, requested strictly when connecting Google Drive backups
export const googleDriveProvider = new GoogleAuthProvider();
googleDriveProvider.addScope('https://www.googleapis.com/auth/drive.file');
googleDriveProvider.setCustomParameters({ prompt: 'select_account' });

// Cache OAuth access token strictly in memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedDriveAccessToken: string | null = null;
let activeRecaptchaVerifier: RecaptchaVerifier | null = null;
let activePhoneConfirmation: ConfirmationResult | null = null;

if (!LOCAL_ONLY_MODE) {
  onAuthStateChanged(auth, (user) => {
    if (!user && !isSigningIn) {
      cachedDriveAccessToken = null;
    }
  });
}

export function normalizePhoneE164(raw: string): string {
  const cleaned = raw.replace(/[\s\-().]/g, '');
  let candidate = cleaned;
  if (/^\d{10}$/.test(cleaned)) {
    candidate = `+91${cleaned}`;
  } else if (/^0\d{10}$/.test(cleaned)) {
    candidate = `+91${cleaned.slice(1)}`;
  } else if (/^91\d{10}$/.test(cleaned)) {
    candidate = `+${cleaned}`;
  }
  if (!/^\+[1-9]\d{7,14}$/.test(candidate)) {
    throw new Error('Enter a valid 10-digit mobile number or international number with +country code (e.g. +919820000001).');
  }
  return candidate;
}

export function resetPhoneOtpSession(): void {
  activePhoneConfirmation = null;
  if (activeRecaptchaVerifier) {
    try {
      activeRecaptchaVerifier.clear();
    } catch {
      // ignore cleanup error
    }
    activeRecaptchaVerifier = null;
  }
}

export async function sendPhoneLoginOtp(
  phoneRaw: string,
  recaptchaContainer: HTMLElement,
): Promise<string> {
  if (LOCAL_ONLY_MODE) {
    throw new Error(
      `Phone OTP sign-in is paused while project ${firebaseConfig.projectId} has cloud access disabled. Your data continues auto-saving locally.`,
    );
  }
  const phoneE164 = normalizePhoneE164(phoneRaw);
  resetPhoneOtpSession();

  // Ensure container is clean before rendering invisible reCAPTCHA
  recaptchaContainer.innerHTML = '';
  const verifier = new RecaptchaVerifier(auth, recaptchaContainer, {
    size: 'invisible',
  });
  activeRecaptchaVerifier = verifier;

  try {
    isSigningIn = true;
    activePhoneConfirmation = await signInWithPhoneNumber(auth, phoneE164, verifier);
    return phoneE164;
  } catch (err) {
    resetPhoneOtpSession();
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/operation-not-allowed') {
      throw new Error(
        `Phone OTP sign-in is not yet enabled in Firebase Console. Enable Authentication → Sign-in method → Phone for project ${firebaseConfig.projectId}.`,
      );
    }
    if (code === 'auth/unauthorized-domain' || code === 'auth/invalid-app-credential') {
      throw new Error(
        'This app domain needs to be listed under Firebase Console → Authentication → Settings → Authorized domains (and ensure Phone provider is enabled).',
      );
    }
    if (code === 'auth/too-many-requests') {
      throw new Error('Too many OTP attempts from this number/device. Please wait a few minutes and try again.');
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export async function verifyPhoneLoginOtp(otpCode: string): Promise<User> {
  const cleanCode = otpCode.replace(/\D/g, '').trim();
  if (cleanCode.length < 4) {
    throw new Error('Enter the 6-digit OTP code sent to your mobile number.');
  }
  if (!activePhoneConfirmation) {
    throw new Error('OTP session expired. Click Send OTP again.');
  }
  try {
    isSigningIn = true;
    const cred = await activePhoneConfirmation.confirm(cleanCode);
    resetPhoneOtpSession();
    return cred.user;
  } finally {
    isSigningIn = false;
  }
}

export async function signInGoogleAccount(): Promise<{
  user: User;
}> {
  if (LOCAL_ONLY_MODE) {
    throw new Error(
      `Google sign-in & cloud sync are paused because project ${firebaseConfig.projectId} has its OAuth Brand disabled. Use Smart Merge Backup Share inside Install App / Devices & Share to sync PC and Android.`,
    );
  }
  if (isSigningIn) {
    throw new Error('A Google sign-in window is already open. Please finish or close it and try again.');
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    return { user: result.user };
  } catch (err) {
    if (isFirebaseServiceDeniedError(err)) {
      throw new Error(
        `Google sign-in is blocked because project ${firebaseConfig.projectId} has its OAuth Brand disabled and Firebase Auth access denied. Your data continues auto-saving and backing up safely on this device.`,
      );
    }
    const formatted = formatGoogleAuthError(err, {
      isEmbedded: isEmbeddedFrame(),
      hostname: typeof window !== 'undefined' ? window.location.hostname : undefined,
      projectId: firebaseConfig.projectId,
      forDrive: false,
    });
    const friendly = new Error(formatted.message) as Error & {
      code?: string;
      isDismissed?: boolean;
      suggestNewTab?: boolean;
    };
    friendly.code = formatted.code;
    friendly.isDismissed = formatted.isDismissed;
    friendly.suggestNewTab = formatted.suggestNewTab;
    throw friendly;
  } finally {
    isSigningIn = false;
  }
}

export async function signInGoogleWithWorkspace(): Promise<{
  user: User;
  accessToken: string | null;
}> {
  if (LOCAL_ONLY_MODE) {
    throw new Error(
      `Google sign-in & cloud sync are paused because project ${firebaseConfig.projectId} has its OAuth Brand disabled. Use Smart Merge Backup Share inside Install App / Devices & Share to sync PC and Android.`,
    );
  }
  if (isSigningIn) {
    throw new Error('A Google sign-in window is already open. Please finish or close it and try again.');
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleDriveProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedDriveAccessToken = credential.accessToken;
    }
    return { user: result.user, accessToken: cachedDriveAccessToken };
  } catch (err) {
    if (isFirebaseServiceDeniedError(err)) {
      throw new Error(
        `Google sign-in & Drive are blocked because project ${firebaseConfig.projectId} has its OAuth Brand disabled and Firebase Auth access denied. Your data continues auto-saving and backing up safely on this device.`,
      );
    }
    const formatted = formatGoogleAuthError(err, {
      isEmbedded: isEmbeddedFrame(),
      hostname: typeof window !== 'undefined' ? window.location.hostname : undefined,
      projectId: firebaseConfig.projectId,
      forDrive: true,
    });
    const friendly = new Error(formatted.message) as Error & {
      code?: string;
      isDismissed?: boolean;
      suggestNewTab?: boolean;
    };
    friendly.code = formatted.code;
    friendly.isDismissed = formatted.isDismissed;
    friendly.suggestNewTab = formatted.suggestNewTab;
    throw friendly;
  } finally {
    isSigningIn = false;
  }
}

export async function signOutGoogleWorkspace(): Promise<void> {
  cachedDriveAccessToken = null;
  resetPhoneOtpSession();
  await signOut(auth);
}

export function getCachedDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function clearCachedDriveAccessToken(): void {
  cachedDriveAccessToken = null;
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
    phoneNumber?: string | null;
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
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      phoneNumber: auth.currentUser?.phoneNumber,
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

export function isFirebaseServiceDeniedError(error: unknown): boolean {
  const code = (error as { code?: string })?.code || '';
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return (
    code.includes('permission-denied-on-the-service') ||
    msg.includes('permission-denied-on-the-service') ||
    msg.includes('Permission denied on the service') ||
    msg.includes('ACCESS_DENIED') ||
    msg.includes('the client is offline')
  );
}

export async function testConnection(): Promise<boolean> {
  if (LOCAL_ONLY_MODE) return false;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      return false;
    }
    return false;
  }
}
