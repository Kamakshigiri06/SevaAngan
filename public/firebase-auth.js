/* SevaAngan Firebase Authentication bridge (zero-build CDN ESM, Google Sign-In popup) */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut as fbSignOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';

let auth = null;
let googleProvider = null;
let readyResolve = null;
const readyPromise = new Promise((resolve) => {
  readyResolve = resolve;
});
const listeners = new Set();

function emit(user) {
  listeners.forEach((fn) => {
    try {
      fn(user);
    } catch {
      // ignore listener errors
    }
  });
}

async function init() {
  try {
    const res = await fetch('/api/firebase-config', { cache: 'default' });
    if (!res.ok) {
      readyResolve(false);
      return false;
    }
    const cfg = await res.json();
    if (!cfg || !cfg.projectId || !cfg.apiKey) {
      readyResolve(false);
      return false;
    }
    const app = initializeApp(cfg);
    auth = getAuth(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    onAuthStateChanged(auth, (user) => {
      emit(user);
    });
    readyResolve(true);
    return true;
  } catch {
    readyResolve(false);
    return false;
  }
}

window.SevaFirebase = {
  isReady() {
    return readyPromise;
  },
  isEnabled() {
    return Boolean(auth);
  },
  onAuthChange(cb) {
    listeners.add(cb);
    if (auth) cb(auth.currentUser);
    return () => listeners.delete(cb);
  },
  async signInWithGoogle() {
    const ok = await readyPromise;
    if (!ok || !auth || !googleProvider) {
      throw new Error('Firebase Auth is not available offline or unconfigured.');
    }
    const cred = await signInWithPopup(auth, googleProvider);
    const idToken = await cred.user.getIdToken();
    return { user: cred.user, idToken };
  },
  async getIdToken(forceRefresh = false) {
    if (!auth || !auth.currentUser) return null;
    return auth.currentUser.getIdToken(forceRefresh);
  },
  async signOut() {
    if (!auth) return;
    try {
      await fbSignOut(auth);
    } catch {
      // ignore sign-out errors while offline
    }
  },
};

init();
