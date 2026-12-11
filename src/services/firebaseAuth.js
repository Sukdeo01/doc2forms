import { getGoogleSession, saveGoogleSession, clearGoogleSession } from './storage.js';

const FIREBASE_VERSION = '11.6.0';
const REQUIRED_FIELDS = ['apiKey', 'authDomain', 'projectId', 'appId'];
const OPTIONAL_FIELDS = ['storageBucket', 'messagingSenderId', 'measurementId'];

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/forms.body',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file'
];

export class AuthError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

export function parseFirebaseConfigInput(rawInput) {
  if (!rawInput) return null;
  if (typeof rawInput === 'object') {
    const valid = REQUIRED_FIELDS.every((k) => typeof rawInput[k] === 'string' && rawInput[k].trim());
    if (!valid) return null;
    const out = {};
    [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS].forEach((k) => {
      if (rawInput[k]) out[k] = String(rawInput[k]).trim();
    });
    return out;
  }

  const text = String(rawInput).trim();
  if (!text) return null;

  // Try pure JSON first
  try {
    const parsed = JSON.parse(text);
    const normalized = parseFirebaseConfigInput(parsed);
    if (normalized) return normalized;
  } catch {
    // Fall through to JS snippet extraction
  }

  // Extract key: "value" pairs from pasted Firebase Console JS snippet
  const extracted = {};
  for (const key of [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]) {
    const re = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`);
    const match = text.match(re);
    if (match && match[1]) {
      extracted[key] = match[1].trim();
    }
  }

  const hasAllRequired = REQUIRED_FIELDS.every((k) => Boolean(extracted[k]));
  return hasAllRequired ? extracted : null;
}

export function resolveFirebaseConfig(serverConfig, settings) {
  const override = parseFirebaseConfigInput(settings?.firebaseConfigOverride);
  if (override) {
    return { config: override, source: 'local' };
  }
  const envCfg = parseFirebaseConfigInput(serverConfig?.firebase);
  if (envCfg) {
    return { config: envCfg, source: 'cloudflare' };
  }
  const staticCfg = typeof window !== 'undefined'
    ? parseFirebaseConfigInput(window.DOC2FORM_CONFIG?.firebase)
    : null;
  if (staticCfg) {
    return { config: staticCfg, source: 'config.js' };
  }
  return { config: null, source: 'none' };
}

let firebaseSdkPromise = null;
async function loadFirebaseSdk() {
  if (!firebaseSdkPromise) {
    firebaseSdkPromise = Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`)
    ]).then(([appMod, authMod]) => ({ appMod, authMod }));
  }
  return firebaseSdkPromise;
}

let activeApp = null;
let activeAuth = null;
let activeConfigKey = '';
let unsubscribeAuth = null;

export async function initFirebaseAuth(config, onUserChanged) {
  if (!config) {
    activeApp = null;
    activeAuth = null;
    activeConfigKey = '';
    if (onUserChanged) onUserChanged(null);
    return null;
  }

  const { appMod, authMod } = await loadFirebaseSdk();
  const configKey = `${config.projectId}:${config.apiKey}:${config.appId}`;

  if (activeConfigKey !== configKey) {
    if (unsubscribeAuth) {
      unsubscribeAuth();
      unsubscribeAuth = null;
    }
    const existingApps = appMod.getApps();
    const appName = `doc2form_${config.projectId}_${config.apiKey.slice(-6)}`;
    activeApp = existingApps.find((a) => a.name === appName) || appMod.initializeApp(config, appName);
    activeAuth = authMod.getAuth(activeApp);
    activeConfigKey = configKey;
  }

  if (onUserChanged) {
    if (unsubscribeAuth) unsubscribeAuth();
    unsubscribeAuth = authMod.onAuthStateChanged(activeAuth, (user) => {
      onUserChanged(user || null);
    });
  }

  return { auth: activeAuth, authMod };
}

export async function signInWithGoogleFirebase({ loginHint = '' } = {}) {
  if (!activeAuth) {
    throw new AuthError(
      'MISSING_FIREBASE_CONFIG',
      'Firebase is not configured yet. Add your Firebase Web App config in Settings (or Cloudflare Pages environment variables).'
    );
  }

  const { authMod } = await loadFirebaseSdk();
  const provider = new authMod.GoogleAuthProvider();
  GOOGLE_SCOPES.forEach((scope) => provider.addScope(scope));

  const customParams = { prompt: 'select_account' };
  if (loginHint) customParams.login_hint = loginHint;
  provider.setCustomParameters(customParams);

  let result;
  try {
    result = await authMod.signInWithPopup(activeAuth, provider);
  } catch (err) {
    const code = err?.code || 'FIREBASE_AUTH_ERROR';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new AuthError('OAUTH_CANCELLED', 'Google sign-in popup was closed before completing.');
    }
    if (code === 'auth/unauthorized-domain') {
      throw new AuthError(
        'UNAUTHORIZED_DOMAIN',
        `Add "${window.location.hostname}" to Firebase Console → Authentication → Settings → Authorized domains.`
      );
    }
    throw new AuthError(code, err?.message || 'Firebase Google sign-in failed.');
  }

  const credential = authMod.GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken || '';
  if (!accessToken) {
    throw new AuthError(
      'NO_TOKEN',
      'Signed in to Firebase, but Google did not grant a Drive/Forms access token. Please allow Drive & Forms permissions when prompted.'
    );
  }

  const user = result.user;
  const session = {
    accessToken,
    expiresAt: Date.now() + 55 * 60 * 1000,
    email: user?.email || '',
    displayName: user?.displayName || '',
    photoURL: user?.photoURL || ''
  };

  saveGoogleSession(session);
  return session;
}

export function getValidGoogleToken() {
  const session = getGoogleSession();
  if (!session || !session.accessToken) {
    throw new AuthError('AUTH_REQUIRED', 'Please click "Sign in with Google" first.');
  }
  if (Date.now() >= (session.expiresAt || 0) - 60000) {
    throw new AuthError('AUTH_EXPIRED', 'Your Google Drive/Forms access token expired (~1 hr limit). Click "Sign in with Google" to refresh access.');
  }
  return session.accessToken;
}

export async function signOutFirebase() {
  clearGoogleSession();
  if (activeAuth) {
    const { authMod } = await loadFirebaseSdk();
    await authMod.signOut(activeAuth).catch(() => {});
  }
}
