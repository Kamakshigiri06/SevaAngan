import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, getApps, getApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

export interface PublicFirebaseConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  storageBucket: string;
  messagingSenderId: string;
  measurementId?: string;
  firestoreDatabaseId?: string;
}

let cachedConfig: PublicFirebaseConfig | null | undefined;
let adminApp: App | null = null;

function isPlaceholder(val?: string): boolean {
  if (!val) return true;
  return val.includes('remixed-project-id') || val.includes('remixed-firestore-database-id');
}

export function getPublicFirebaseConfig(): PublicFirebaseConfig | null {
  if (cachedConfig !== undefined) return cachedConfig;
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) {
    cachedConfig = null;
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<PublicFirebaseConfig>;
    if (isPlaceholder(raw.projectId) || !raw.apiKey || !raw.authDomain || !raw.appId) {
      cachedConfig = null;
      return null;
    }
    cachedConfig = {
      projectId: String(raw.projectId),
      appId: String(raw.appId),
      apiKey: String(raw.apiKey),
      authDomain: String(raw.authDomain),
      storageBucket: String(raw.storageBucket || ''),
      messagingSenderId: String(raw.messagingSenderId || ''),
      measurementId: raw.measurementId ? String(raw.measurementId) : '',
      firestoreDatabaseId: raw.firestoreDatabaseId ? String(raw.firestoreDatabaseId) : '',
    };
    return cachedConfig;
  } catch {
    cachedConfig = null;
    return null;
  }
}

export function isFirebaseConfigured(): boolean {
  return getPublicFirebaseConfig() !== null;
}

function getFirebaseAdminApp(): App | null {
  const cfg = getPublicFirebaseConfig();
  if (!cfg) return null;
  if (adminApp) return adminApp;
  // Initialize with projectId only — verifyIdToken(token) needs no IAM role and works on Starter Tier.
  adminApp = getApps().length ? getApp() : initializeApp({ projectId: cfg.projectId });
  return adminApp;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<DecodedIdToken> {
  const app = getFirebaseAdminApp();
  if (!app) {
    throw new Error('Firebase Authentication is not configured on this server.');
  }
  // Do NOT pass checkRevoked=true (requires IAM / firebaseauth.viewer on Starter Tier).
  return getAuth(app).verifyIdToken(idToken);
}
