import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Request, Response, NextFunction } from 'express';

export interface AuthUser {
  id: string;
  name: string;
  phone: string;
  email?: string | null;
  firebaseLinked?: boolean;
  role: 'worker' | 'supervisor';
  preferredLang: 'hi' | 'en';
  isDemo: boolean;
  centreIds: string[];
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  tokenHash?: string;
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(db: DatabaseSync, userId: string): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const ttlHours = Math.max(1, Number(process.env.SESSION_TTL_HOURS) || 72);
  const now = Date.now();
  const expiresAt = now + ttlHours * 3600 * 1000;
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, revoked, created_at) VALUES (?, ?, ?, 0, ?)'
  ).run(tokenHash, userId, expiresAt, now);
  return { token, expiresAt };
}

export function revokeSession(db: DatabaseSync, tokenHash: string): void {
  db.prepare('UPDATE sessions SET revoked = 1 WHERE token_hash = ?').run(tokenHash);
}

export function loadUserById(db: DatabaseSync, userId: string): AuthUser | null {
  const row = db
    .prepare(
      'SELECT id, name, phone, email, firebase_uid, role, preferred_lang, is_demo FROM users WHERE id = ? AND deleted_at IS NULL'
    )
    .get(userId) as
    | {
        id: string;
        name: string;
        phone: string;
        email: string | null;
        firebase_uid: string | null;
        role: 'worker' | 'supervisor';
        preferred_lang: 'hi' | 'en';
        is_demo: number;
      }
    | undefined;
  if (!row) return null;
  const centres = db
    .prepare('SELECT centre_id FROM user_centres WHERE user_id = ?')
    .all(row.id) as { centre_id: string }[];
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    firebaseLinked: Boolean(row.firebase_uid),
    role: row.role,
    preferredLang: row.preferred_lang,
    isDemo: row.is_demo === 1,
    centreIds: centres.map((c) => c.centre_id),
  };
}

export function makeAuthMiddleware(getDb: () => DatabaseSync) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required / साइन इन आवश्यक है' });
      return;
    }
    const db = getDb();
    const tokenHash = hashToken(token);
    const session = db
      .prepare('SELECT user_id, expires_at, revoked FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as { user_id: string; expires_at: number; revoked: number } | undefined;

    if (!session || session.revoked === 1 || session.expires_at < Date.now()) {
      res.status(401).json({ error: 'Session expired. Please sign in again / दोबारा साइन इन करें' });
      return;
    }
    const user = loadUserById(db, session.user_id);
    if (!user) {
      res.status(401).json({ error: 'User not found' });
      return;
    }
    req.user = user;
    req.tokenHash = tokenHash;
    next();
  };
}

export function requireRole(role: 'worker' | 'supervisor') {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({
        error: `Requires ${role} role / केवल ${role === 'supervisor' ? 'सुपरवाइज़र' : 'कार्यकर्ता'} के लिए`,
      });
      return;
    }
    next();
  };
}

export function canAccessCentre(user: AuthUser, centreId: string): boolean {
  return user.centreIds.includes(centreId);
}
