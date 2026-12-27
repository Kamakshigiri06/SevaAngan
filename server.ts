import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { getDb, isoDate, writeAudit } from './server/db.ts';
import {
  canAccessCentre,
  createSession,
  hashPassword,
  loadUserById,
  makeAuthMiddleware,
  requireRole,
  revokeSession,
  verifyPassword,
  type AuthedRequest,
} from './server/auth.ts';
import {
  DEMO_CENTRE_A,
  DEMO_CENTRE_B,
  DEMO_CENTRE_C,
  getDemoResetAt,
  isDemoCentreId,
  isDemoEnabled,
  seedDemoData,
} from './server/seed.ts';
import { computeCentreMetrics, formatReportText } from './server/metrics.ts';
import { streamMonthlyReportPdf } from './server/pdf.ts';
import { processSyncBatch, type SyncMutation } from './server/sync.ts';
import { getVoiceStatus, transcribeAudioClip } from './server/voice.ts';
import { askAssistantWithAI, getAiProviderName, parseEntryWithAI } from './server/ai.ts';
import { getPublicFirebaseConfig, isFirebaseConfigured, verifyFirebaseIdToken } from './server/firebase.ts';
import { WHO_ANCHOR_ROWS, WHO_WARNING } from './config/who-weight-for-age.ts';

const PORT = Number(process.env.PORT) || 3000;

// Initialize SQLite database, run ordered migrations, and seed DEMO data only when DEMO flag is enabled
const db = getDb();
if (isDemoEnabled()) {
  const res = seedDemoData(db, false);
  if (res.seeded) {
    console.log('[SevaAngan]', res.message);
  }
}


export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  // Baseline security headers (no X-Frame-Options so AI Studio preview iframe works)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self)');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const requireAuth = makeAuthMiddleware(getDb);

  // Rate limiters
  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Please wait a minute.' },
  });
  const aiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'AI rate limit reached. Please try again in a minute / थोड़ी देर बाद कोशिश करें।' },
  });
  const voiceLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Voice request limit reached. Please wait a minute.' },
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 }, // max 5 MB short audio clip
  });

  // ---- Health & Status ----
  app.get('/api/health', async (_req: Request, res: Response) => {
    const voice = await getVoiceStatus();
    res.json({
      ok: true,
      serverTs: Date.now(),
      demoMode: isDemoEnabled(),
      aiProvider: getAiProviderName(),
      voiceMode: voice.mode,
    });
  });

  // ---- Auth ----
  app.get('/api/firebase-config', (_req: Request, res: Response) => {
    const cfg = getPublicFirebaseConfig();
    if (!cfg) {
      res.status(404).json({ error: 'Firebase is not configured.' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(cfg);
  });

  app.get('/api/auth/status', (_req: Request, res: Response) => {
    const userCount = (db.prepare('SELECT COUNT(*) as c FROM users WHERE deleted_at IS NULL').get() as { c: number }).c;
    res.json({
      demoMode: isDemoEnabled(),
      demoResetAt: getDemoResetAt(db),
      firebaseEnabled: isFirebaseConfigured(),
      needsSetup: userCount === 0,
      aiProvider: getAiProviderName(),
    });
  });

  // Exchange a verified Firebase Auth ID token for a SevaAngan session token.
  // Never trusts uid, email, or role from the request body.
  app.post('/api/auth/firebase', authLimiter, async (req: Request, res: Response) => {
    if (!isFirebaseConfigured()) {
      res.status(503).json({ error: 'Firebase Authentication is not configured on this server.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Firebase ID token.' });
      return;
    }

    let decoded;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch {
      writeAudit(db, { action: 'auth:firebase_failed', entity: 'users', ip: req.ip });
      res.status(401).json({ error: 'Invalid or expired Firebase sign-in token. Please sign in again.' });
      return;
    }

    const uid = decoded.uid;
    const email = decoded.email ? decoded.email.trim().toLowerCase() : null;
    const emailVerified = Boolean(decoded.email_verified && email);
    const displayName = (decoded.name || (email ? email.split('@')[0] : 'SevaAngan User')).slice(0, 80);
    const now = Date.now();

    const supervisorAllowlist = (process.env.SUPERVISOR_EMAILS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const isAllowlistedSupervisor = Boolean(emailVerified && email && supervisorAllowlist.includes(email));

    let userId: string | null = null;
    let isNew = false;

    let existing = db
      .prepare('SELECT id, firebase_uid, email, role FROM users WHERE firebase_uid = ? AND deleted_at IS NULL')
      .get(uid) as { id: string; firebase_uid: string | null; email: string | null; role: 'worker' | 'supervisor' } | undefined;

    if (!existing && emailVerified && email) {
      existing = db
        .prepare('SELECT id, firebase_uid, email, role FROM users WHERE lower(email) = ? AND deleted_at IS NULL')
        .get(email) as { id: string; firebase_uid: string | null; email: string | null; role: 'worker' | 'supervisor' } | undefined;
    }

    if (existing) {
      userId = existing.id;
      const nextRole = isAllowlistedSupervisor ? 'supervisor' : existing.role;
      db.prepare('UPDATE users SET firebase_uid = ?, email = COALESCE(?, email), role = ?, updated_at = ? WHERE id = ?').run(
        uid,
        emailVerified ? email : null,
        nextRole,
        now,
        userId
      );
      if (isAllowlistedSupervisor && isDemoEnabled()) {
        const assign = db.prepare('INSERT OR IGNORE INTO user_centres (user_id, centre_id, created_at) VALUES (?, ?, ?)');
        for (const cid of [DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C]) {
          const exists = db.prepare('SELECT id FROM centres WHERE id = ?').get(cid);
          if (exists) assign.run(userId, cid, now);
        }
      }
    } else {
      isNew = true;
      userId = crypto.randomUUID();
      const unusablePw = hashPassword(crypto.randomBytes(32).toString('hex'));
      const placeholderPhone = `fb-${uid.slice(0, 24)}`;

      db.exec('BEGIN;');
      try {
        const nonDemoSupervisors = (
          db
            .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'supervisor' AND is_demo = 0 AND deleted_at IS NULL")
            .get() as { c: number }
        ).c;
        const role: 'worker' | 'supervisor' =
          isAllowlistedSupervisor || (!isDemoEnabled() && nonDemoSupervisors === 0) ? 'supervisor' : 'worker';

        db.prepare(`
          INSERT INTO users (id, name, phone, email, firebase_uid, role, password_hash, password_salt, preferred_lang, is_demo, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'hi', 0, ?, ?)
        `).run(userId, displayName, placeholderPhone, emailVerified ? email : null, uid, role, unusablePw.hash, unusablePw.salt, now, now);

        const assign = db.prepare('INSERT OR IGNORE INTO user_centres (user_id, centre_id, created_at) VALUES (?, ?, ?)');
        const demoCentreExists = isDemoEnabled()
          ? Boolean(db.prepare('SELECT id FROM centres WHERE id = ? AND deleted_at IS NULL').get(DEMO_CENTRE_A))
          : false;

        if (demoCentreExists) {
          const assignIds = role === 'supervisor' ? [DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C] : [DEMO_CENTRE_A];
          for (const cid of assignIds) {
            const exists = db.prepare('SELECT id FROM centres WHERE id = ? AND deleted_at IS NULL').get(cid);
            if (exists) assign.run(userId, cid, now);
          }
        } else {
          const centreId = crypto.randomUUID();
          const code = `AWC-${uid.slice(0, 6).toUpperCase()}`;
          db.prepare(`
            INSERT INTO centres (id, name_hi, name_en, code, village_block, district, state, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'Default Block', 'District', 'State', ?, ?)
          `).run(centreId, `${displayName} आँगनवाड़ी केंद्र`, `${displayName} AWC Centre`, code, now, now);
          assign.run(userId, centreId, now);
        }
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
    }

    const session = createSession(db, userId);
    const user = loadUserById(db, userId)!;
    writeAudit(db, {
      userId: user.id,
      centreId: user.centreIds[0] || null,
      action: isNew ? 'auth:firebase_signup' : 'auth:firebase_login',
      entity: 'users',
      recordId: user.id,
      detail: `role=${user.role}`,
      ip: req.ip,
    });
    res.json({ token: session.token, expiresAt: session.expiresAt, user });
  });

  // One-time bootstrap route when DEMO=false and DB has zero users
  app.post('/api/auth/bootstrap', authLimiter, (req: Request, res: Response) => {
    const userCount = (db.prepare('SELECT COUNT(*) as c FROM users WHERE deleted_at IS NULL').get() as { c: number }).c;
    if (userCount > 0) {
      res.status(409).json({ error: 'Setup already completed. Please sign in.' });
      return;
    }
    const schema = z.object({
      name: z.string().min(2).max(80),
      phone: z.string().min(8).max(16),
      password: z.string().min(6).max(100),
      centreNameEn: z.string().min(2).max(100),
      centreNameHi: z.string().min(2).max(100).optional(),
      centreCode: z.string().min(2).max(20),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid setup details', issues: parsed.error.issues });
      return;
    }
    const now = Date.now();
    const userId = crypto.randomUUID();
    const centreId = crypto.randomUUID();
    const { hash, salt } = hashPassword(parsed.data.password);

    db.exec('BEGIN;');
    try {
      db.prepare(`
        INSERT INTO centres (id, name_hi, name_en, code, village_block, district, state, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'Default Block', 'District', 'State', ?, ?)
      `).run(centreId, parsed.data.centreNameHi || parsed.data.centreNameEn, parsed.data.centreNameEn, parsed.data.centreCode, now, now);

      db.prepare(`
        INSERT INTO users (id, name, phone, role, password_hash, password_salt, preferred_lang, is_demo, created_at, updated_at)
        VALUES (?, ?, ?, 'supervisor', ?, ?, 'hi', 0, ?, ?)
      `).run(userId, parsed.data.name, parsed.data.phone.trim(), hash, salt, now, now);

      db.prepare('INSERT INTO user_centres (user_id, centre_id, created_at) VALUES (?, ?, ?)').run(userId, centreId, now);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const session = createSession(db, userId);
    const user = loadUserById(db, userId)!;
    writeAudit(db, { userId, centreId, action: 'auth:bootstrap', entity: 'users', recordId: userId, ip: req.ip });
    res.status(201).json({ token: session.token, expiresAt: session.expiresAt, user });
  });

  app.post('/api/auth/login', authLimiter, (req: Request, res: Response) => {
    const schema = z.object({
      phone: z.string().min(4).max(30),
      password: z.string().min(1).max(120),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter phone number and password / फ़ोन नंबर और पासवर्ड भरें' });
      return;
    }
    const row = db
      .prepare(
        'SELECT id, password_hash, password_salt FROM users WHERE phone = ? AND deleted_at IS NULL'
      )
      .get(parsed.data.phone.trim()) as
      | { id: string; password_hash: string; password_salt: string }
      | undefined;

    if (!row || !verifyPassword(parsed.data.password, row.password_salt, row.password_hash)) {
      writeAudit(db, {
        action: 'auth:login_failed',
        entity: 'users',
        detail: `phone=${parsed.data.phone.trim().slice(0, 20)}`,
        ip: req.ip,
      });
      res.status(401).json({ error: 'Invalid phone or password / गलत फ़ोन नंबर या पासवर्ड' });
      return;
    }

    const session = createSession(db, row.id);
    const user = loadUserById(db, row.id)!;
    writeAudit(db, {
      userId: user.id,
      centreId: user.centreIds[0] || null,
      action: 'auth:login',
      entity: 'users',
      recordId: user.id,
      ip: req.ip,
    });
    res.json({ token: session.token, expiresAt: session.expiresAt, user });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res: Response) => {
    if (req.tokenHash) revokeSession(db, req.tokenHash);
    writeAudit(db, {
      userId: req.user?.id,
      centreId: req.user?.centreIds[0] || null,
      action: 'auth:logout',
      entity: 'sessions',
      ip: req.ip,
    });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.user });
  });

  app.post('/api/auth/language', requireAuth, (req: AuthedRequest, res: Response) => {
    const lang = req.body?.lang === 'en' ? 'en' : 'hi';
    db.prepare('UPDATE users SET preferred_lang = ?, updated_at = ? WHERE id = ?').run(lang, Date.now(), req.user!.id);
    res.json({ ok: true, lang });
  });

  // ---- Bootstrap centre data for offline-first IndexedDB cache ----
  app.get('/api/bootstrap', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const requestedCentreId = typeof req.query.centreId === 'string' ? req.query.centreId : user.centreIds[0];
    if (!requestedCentreId || !canAccessCentre(user, requestedCentreId)) {
      res.status(403).json({ error: 'Access to this centre is not allowed' });
      return;
    }

    const centres = user.centreIds.length
      ? db
          .prepare(
            `SELECT id, name_hi, name_en, code, village_block, district, state
             FROM centres WHERE id IN (${user.centreIds.map(() => '?').join(',')}) AND deleted_at IS NULL`
          )
          .all(...user.centreIds)
      : [];

    const activeCentre = db
      .prepare('SELECT id, name_hi, name_en, code, village_block, district, state FROM centres WHERE id = ?')
      .get(requestedCentreId);

    const children = db
      .prepare(
        `SELECT id, centre_id, name_hi, name_en, sex, dob, guardian_name, consent_recorded_at, is_demo, updated_at
         FROM children WHERE centre_id = ? AND active = 1 AND deleted_at IS NULL ORDER BY created_at ASC`
      )
      .all(requestedCentreId);

    const attendance = db
      .prepare(
        `SELECT id, centre_id, child_id, att_date, present, updated_at
         FROM attendance WHERE centre_id = ? AND deleted_at IS NULL`
      )
      .all(requestedCentreId);

    const weights = db
      .prepare(
        `SELECT id, centre_id, child_id, entry_date, weight_kg, height_cm, status, drop_kg, updated_at
         FROM growth_entries WHERE centre_id = ? AND deleted_at IS NULL ORDER BY entry_date ASC, updated_at ASC`
      )
      .all(requestedCentreId);

    const visits = db
      .prepare(
        `SELECT id, centre_id, child_id, visit_date, reason, note_hi, note_en, updated_at
         FROM home_visits WHERE centre_id = ? AND deleted_at IS NULL ORDER BY visit_date DESC, updated_at DESC`
      )
      .all(requestedCentreId);

    const activities = (
      db.prepare('SELECT id, cat, title_hi, title_en, area_hi, area_en, min_age, max_age, materials_hi, materials_en, steps_json FROM activities ORDER BY id').all() as Array<{
        id: string;
        cat: string;
        title_hi: string;
        title_en: string;
        area_hi: string;
        area_en: string;
        min_age: number;
        max_age: number;
        materials_hi: string;
        materials_en: string;
        steps_json: string;
      }>
    ).map((a) => ({
      id: a.id,
      cat: a.cat,
      t: [a.title_hi, a.title_en],
      area: [a.area_hi, a.area_en],
      min: a.min_age,
      max: a.max_age,
      mat: [a.materials_hi, a.materials_en],
      s: JSON.parse(a.steps_json),
    }));

    const activityLogs = db
      .prepare(
        `SELECT id, centre_id, activity_id, log_date, done, updated_at
         FROM activity_logs WHERE centre_id = ? AND deleted_at IS NULL AND done = 1`
      )
      .all(requestedCentreId);

    const conflictCount = (
      db.prepare('SELECT COUNT(*) as c FROM sync_log WHERE centre_id = ? AND conflict = 1').get(requestedCentreId) as {
        c: number;
      }
    ).c;

    writeAudit(db, {
      userId: user.id,
      centreId: requestedCentreId,
      action: 'read:bootstrap',
      entity: 'centres',
      recordId: requestedCentreId,
      ip: req.ip,
    });

    res.json({
      serverTs: Date.now(),
      demoMode: isDemoEnabled(),
      demoResetAt: getDemoResetAt(db),
      user,
      centres,
      activeCentre,
      children,
      attendance,
      weights,
      visits,
      activities,
      activityLogs,
      whoReference: {
        warning: WHO_WARNING,
        anchors: WHO_ANCHOR_ROWS,
      },
      conflictCount,
    });
  });

  // ---- Children CRUD + DPDP Erasure ----
  app.post('/api/children', requireAuth, (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      id: z.string().uuid().optional(),
      centre_id: z.string().uuid().optional(),
      name_hi: z.string().min(1).max(80),
      name_en: z.string().min(1).max(80),
      sex: z.enum(['M', 'F']),
      dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      guardian_name: z.string().max(100).optional(),
      consent_confirmed: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid child details', issues: parsed.error.issues });
      return;
    }
    if (!parsed.data.consent_confirmed) {
      res.status(400).json({
        error: 'Parent/guardian consent confirmation is required under India DPDP Act.',
      });
      return;
    }
    const centreId = parsed.data.centre_id || req.user!.centreIds[0];
    if (!centreId || !canAccessCentre(req.user!, centreId)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }
    const now = Date.now();
    const id = parsed.data.id || crypto.randomUUID();
    const isDemo = isDemoCentreId(centreId) ? 1 : 0;
    db.prepare(`
      INSERT INTO children (id, centre_id, name_hi, name_en, sex, dob, guardian_name, consent_recorded_at, active, is_demo, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(id, centreId, parsed.data.name_hi.trim(), parsed.data.name_en.trim(), parsed.data.sex, parsed.data.dob, parsed.data.guardian_name?.trim() || null, now, isDemo, now, now);

    writeAudit(db, {
      userId: req.user!.id,
      centreId,
      action: 'create',
      entity: 'children',
      recordId: id,
      detail: 'Parent/guardian DPDP consent confirmed',
      ip: req.ip,
    });
    res.status(201).json({
      id,
      centre_id: centreId,
      name_hi: parsed.data.name_hi.trim(),
      name_en: parsed.data.name_en.trim(),
      sex: parsed.data.sex,
      dob: parsed.data.dob,
      guardian_name: parsed.data.guardian_name?.trim() || null,
      consent_recorded_at: now,
      is_demo: isDemo,
      updated_at: now,
    });
  });

  app.patch('/api/children/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    const childId = String(req.params.id);
    const existing = db
      .prepare('SELECT id, centre_id, name_hi, name_en, sex, dob, guardian_name, is_demo, updated_at FROM children WHERE id = ? AND deleted_at IS NULL')
      .get(childId) as
      | {
          id: string;
          centre_id: string;
          name_hi: string;
          name_en: string;
          sex: 'M' | 'F';
          dob: string;
          guardian_name: string | null;
          is_demo: number;
          updated_at: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Child record not found' });
      return;
    }
    if (!canAccessCentre(req.user!, existing.centre_id)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }

    const schema = z.object({
      name_hi: z.string().min(1).max(80).optional(),
      name_en: z.string().min(1).max(80).optional(),
      sex: z.enum(['M', 'F']).optional(),
      dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      guardian_name: z.string().max(100).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid child update', issues: parsed.error.issues });
      return;
    }

    const next = {
      name_hi: parsed.data.name_hi !== undefined ? parsed.data.name_hi.trim() : existing.name_hi,
      name_en: parsed.data.name_en !== undefined ? parsed.data.name_en.trim() : existing.name_en,
      sex: parsed.data.sex ?? existing.sex,
      dob: parsed.data.dob ?? existing.dob,
      guardian_name:
        parsed.data.guardian_name === undefined
          ? existing.guardian_name
          : parsed.data.guardian_name === null || parsed.data.guardian_name.trim() === ''
            ? null
            : parsed.data.guardian_name.trim(),
    };

    const now = Date.now();
    db.prepare(`
      UPDATE children
      SET name_hi = ?, name_en = ?, sex = ?, dob = ?, guardian_name = ?, updated_at = ?
      WHERE id = ?
    `).run(next.name_hi, next.name_en, next.sex, next.dob, next.guardian_name, now, childId);

    writeAudit(db, {
      userId: req.user!.id,
      centreId: existing.centre_id,
      action: 'update',
      entity: 'children',
      recordId: childId,
      detail: 'Updated child profile',
      ip: req.ip,
    });

    res.json({
      id: childId,
      centre_id: existing.centre_id,
      ...next,
      is_demo: existing.is_demo,
      updated_at: now,
    });
  });

  // DPDP Act Right to Erasure route
  app.delete('/api/children/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    const childId = String(req.params.id);
    const child = db
      .prepare('SELECT id, centre_id FROM children WHERE id = ?')
      .get(childId) as { id: string; centre_id: string } | undefined;
    if (!child) {
      res.status(404).json({ error: 'Child record not found' });
      return;
    }
    if (!canAccessCentre(req.user!, child.centre_id)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }

    const hard = req.query.hard === 'true';
    const now = Date.now();
    if (hard) {
      // Permanent purge (cascades attendance, growth_entries, home_visits)
      db.prepare('DELETE FROM children WHERE id = ?').run(childId);
    } else {
      // Soft-delete + anonymize PII while keeping aggregate historical counts safe
      db.prepare(`
        UPDATE children
        SET name_hi = 'हटाया गया रिकॉर्ड', name_en = 'Deleted Record', guardian_name = NULL, active = 0, deleted_at = ?, updated_at = ?
        WHERE id = ?
      `).run(now, now, childId);
      db.prepare('UPDATE attendance SET deleted_at = ?, updated_at = ? WHERE child_id = ?').run(now, now, childId);
      db.prepare('UPDATE growth_entries SET deleted_at = ?, updated_at = ? WHERE child_id = ?').run(now, now, childId);
      db.prepare('UPDATE home_visits SET note_hi = NULL, note_en = NULL, deleted_at = ?, updated_at = ? WHERE child_id = ?').run(now, now, childId);
    }

    writeAudit(db, {
      userId: req.user!.id,
      centreId: child.centre_id,
      action: hard ? 'dpdp_delete:hard' : 'dpdp_delete:anonymize',
      entity: 'children',
      recordId: childId,
      ip: req.ip,
    });
    res.json({ ok: true, deletedId: childId, mode: hard ? 'hard_purge' : 'soft_anonymized' });
  });

  // ---- Offline-First Conflict-Free Sync ----
  app.post('/api/sync', requireAuth, (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      deviceId: z.string().min(1).max(120),
      demoResetAt: z.number().finite().optional(),
      mutations: z
        .array(
          z.object({
            clientMutationId: z.string().min(4).max(120),
            entity: z.enum(['children', 'attendance', 'growth_entries', 'home_visits', 'activity_logs']),
            recordId: z.string().min(1).max(120),
            operation: z.enum(['upsert', 'delete']),
            clientTs: z.number().finite(),
            payload: z.record(z.string(), z.unknown()),
          })
        )
        .max(200),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid sync payload', issues: parsed.error.issues });
      return;
    }

    const serverResetAt = getDemoResetAt(db);
    const clientResetAt = parsed.data.demoResetAt ?? 0;
    if (serverResetAt > 0 && clientResetAt < serverResetAt) {
      res.json({
        outcomes: [],
        serverTs: Date.now(),
        resetRequired: true,
        demoResetAt: serverResetAt,
      });
      return;
    }

    const mutations: SyncMutation[] = parsed.data.mutations.map((m) => ({
      ...m,
      deviceId: parsed.data.deviceId,
    }));

    const result = processSyncBatch(db, req.user!, mutations, req.ip);
    res.json({ ...result, demoResetAt: serverResetAt, resetRequired: false });
  });

  app.get('/api/sync/conflicts', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const placeholders = user.centreIds.map(() => '?').join(',');
    const rows = user.centreIds.length
      ? db
          .prepare(
            `SELECT id, client_mutation_id, device_id, entity, record_id, client_ts, server_ts, result, incoming_payload, losing_payload, reason
             FROM sync_log
             WHERE centre_id IN (${placeholders}) AND conflict = 1
             ORDER BY server_ts DESC LIMIT 50`
          )
          .all(...user.centreIds)
      : [];
    res.json({ conflicts: rows });
  });

  // ---- Monthly Report + PDF Export ----
  app.get('/api/reports/monthly', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const centreId = typeof req.query.centreId === 'string' ? req.query.centreId : user.centreIds[0];
    const lang: 'hi' | 'en' = req.query.lang === 'en' ? 'en' : 'hi';
    if (!centreId || !canAccessCentre(user, centreId)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }
    const metrics = computeCentreMetrics(db, centreId);
    res.json({
      metrics,
      text: formatReportText(metrics, lang),
      textHi: formatReportText(metrics, 'hi'),
      textEn: formatReportText(metrics, 'en'),
    });
  });

  app.post('/api/reports/snapshot', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const centreId = typeof req.body?.centreId === 'string' ? req.body.centreId : user.centreIds[0];
    const manualHours = Math.max(0, Number(req.body?.manualHours) || 3);
    if (!centreId || !canAccessCentre(user, centreId)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }
    const metrics = computeCentreMetrics(db, centreId);
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(`
      INSERT INTO reports (id, centre_id, period_start, period_end, metrics_json, manual_hours, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, centreId, metrics.periodStart, metrics.periodEnd, JSON.stringify(metrics), manualHours, user.id, now, now);

    writeAudit(db, {
      userId: user.id,
      centreId,
      action: 'report:snapshot',
      entity: 'reports',
      recordId: id,
      ip: req.ip,
    });
    res.status(201).json({ id, createdAt: now, metrics });
  });

  app.get('/api/reports/monthly.pdf', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const centreId = typeof req.query.centreId === 'string' ? req.query.centreId : user.centreIds[0];
    const manualHours = Math.max(0, Number(req.query.manualHours) || 3);
    if (!centreId || !canAccessCentre(user, centreId)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }
    const metrics = computeCentreMetrics(db, centreId);
    writeAudit(db, {
      userId: user.id,
      centreId,
      action: 'report:export_pdf',
      entity: 'reports',
      ip: req.ip,
    });
    streamMonthlyReportPdf(res, metrics, manualHours);
  });

  // ---- Supervisor Overview (Strict RBAC) ----
  app.get(
    '/api/supervisor/overview',
    requireAuth,
    requireRole('supervisor'),
    (req: AuthedRequest, res: Response) => {
      const user = req.user!;
      const centres = user.centreIds.map((cid) => computeCentreMetrics(db, cid));
      const allRisk = centres.flatMap((c) =>
        c.risk.map((r) => ({
          ...r,
          centreId: c.centreId,
          centreCode: c.centreCode,
          centreNameEn: c.centreNameEn,
          centreNameHi: c.centreNameHi,
        }))
      );
      const totals = centres.reduce(
        (acc, c) => {
          acc.registered += c.registered;
          acc.weighed += c.weighedCount;
          acc.underweight += c.underweight;
          acc.severe += c.severe;
          acc.watch += c.watch;
          acc.pendingVisits += c.pendingVisits;
          acc.conflicts += c.pendingSyncConflicts;
          acc.attSum += c.avgAttendancePct;
          return acc;
        },
        { registered: 0, weighed: 0, underweight: 0, severe: 0, watch: 0, pendingVisits: 0, conflicts: 0, attSum: 0 }
      );
      writeAudit(db, {
        userId: user.id,
        action: 'supervisor:overview',
        entity: 'centres',
        ip: req.ip,
      });
      res.json({
        generatedAt: isoDate(),
        centresCount: centres.length,
        totals: {
          ...totals,
          coveragePct: totals.registered > 0 ? Math.round((totals.weighed / totals.registered) * 100) : 0,
          avgAttendancePct: centres.length > 0 ? Math.round(totals.attSum / centres.length) : 0,
        },
        centres,
        riskChildren: allRisk,
        whoNote: WHO_WARNING,
      });
    }
  );

  // ---- Audit Logs (Supervisor only) ----
  app.get('/api/audit-logs', requireAuth, requireRole('supervisor'), (_req: AuthedRequest, res: Response) => {
    const logs = db
      .prepare('SELECT id, user_id, centre_id, action, entity, record_id, detail, created_at FROM audit_log ORDER BY created_at DESC LIMIT 60')
      .all();
    res.json({ logs });
  });

  // ---- Voice Speech-to-Translated-Text (Gemini) ----
  app.get('/api/voice/status', async (_req: Request, res: Response) => {
    const status = await getVoiceStatus();
    res.json(status);
  });

  app.post('/api/voice/transcribe', requireAuth, voiceLimiter, upload.single('audio'), async (req: AuthedRequest, res: Response) => {
    try {
      if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
        res.status(400).json({ error: 'No audio clip received. Please hold/tap mic and speak.' });
        return;
      }
      const lang: 'hi' | 'en' = req.body?.lang === 'en' ? 'en' : 'hi';
      const targetLang: 'hi' | 'en' =
        req.body?.targetLang === 'en' ? 'en' : req.body?.targetLang === 'hi' ? 'hi' : lang;
      const translate = req.body?.translate !== 'false';
      const result = await transcribeAudioClip({
        buffer: req.file.buffer,
        mimeType: req.file.mimetype || 'audio/webm',
        filename: req.file.originalname || 'entry.webm',
        lang,
        targetLang,
        translate,
      });
      writeAudit(db, {
        userId: req.user!.id,
        centreId: req.user!.centreIds[0] || null,
        action: 'voice:transcribe',
        entity: 'audio',
        detail: `provider=${result.provider} detected=${result.detectedLanguage} target=${result.targetLang} translated=${result.translated} bytes=${req.file.buffer.length}`,
        ip: req.ip,
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Transcription failed';
      res.status(503).json({ error: message });
    }
  });

  // ---- Server-Side AI Assistant (Rate-Limited, API key never leaves server) ----
  app.post('/api/ai/parse-entry', requireAuth, aiLimiter, async (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      text: z.string().min(1).max(600),
      centreId: z.string().uuid().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a short message first.' });
      return;
    }
    const centreId = parsed.data.centreId || req.user!.centreIds[0];
    if (!centreId || !canAccessCentre(req.user!, centreId)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }
    const children = db
      .prepare('SELECT id, name_hi as nameHi, name_en as nameEn FROM children WHERE centre_id = ? AND active = 1 AND deleted_at IS NULL')
      .all(centreId) as Array<{ id: string; nameHi: string; nameEn: string }>;

    try {
      const out = await parseEntryWithAI(parsed.data.text, children);
      writeAudit(db, {
        userId: req.user!.id,
        centreId,
        action: 'ai:parse_entry',
        entity: 'ai',
        detail: `provider=${out.provider}`,
        ip: req.ip,
      });
      res.json(out);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI parser failed';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/ai/ask', requireAuth, aiLimiter, async (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      question: z.string().min(1).max(400),
      lang: z.enum(['hi', 'en']).optional(),
      centreId: z.string().uuid().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please type or speak a question first.' });
      return;
    }
    const centreId = parsed.data.centreId || req.user!.centreIds[0];
    if (!centreId || !canAccessCentre(req.user!, centreId)) {
      res.status(403).json({ error: 'Centre access denied' });
      return;
    }

    const metrics = computeCentreMetrics(db, centreId);
    const allKids = db
      .prepare('SELECT id, name_hi, name_en, sex, dob FROM children WHERE centre_id = ? AND active = 1 AND deleted_at IS NULL')
      .all(centreId) as Array<{ id: string; name_hi: string; name_en: string; sex: 'M' | 'F'; dob: string }>;

    const riskById = new Map(metrics.risk.map((r) => [r.childId, r]));
    const growthStmt = db.prepare(
      'SELECT entry_date, weight_kg, status FROM growth_entries WHERE child_id = ? AND deleted_at IS NULL ORDER BY entry_date DESC LIMIT 1'
    );

    const kidsCtx = allKids.map((c) => {
      const r = riskById.get(c.id);
      const lw = growthStmt.get(c.id) as { entry_date: string; weight_kg: number; status: string } | undefined;
      return {
        id: c.id,
        nameHi: c.name_hi,
        nameEn: c.name_en,
        sex: c.sex,
        ageMonths: r?.ageMonths ?? 48,
        lastWeightKg: lw ? lw.weight_kg : null,
        lastWeightDate: lw ? lw.entry_date : null,
        status: lw ? lw.status : 'not weighed',
        absentLast5: r?.absentLast5 ?? 0,
        visitedLast7: r?.visitedLast7 ?? false,
      };
    });

    try {
      const out = await askAssistantWithAI(parsed.data.question, kidsCtx, parsed.data.lang || req.user!.preferredLang);
      writeAudit(db, {
        userId: req.user!.id,
        centreId,
        action: 'ai:ask',
        entity: 'ai',
        detail: `provider=${out.provider}`,
        ip: req.ip,
      });
      res.json(out);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI assistant failed';
      res.status(502).json({ error: message });
    }
  });

  // ---- Demo Reset (ONLY when DEMO=1/true AND no real centres) ----
  app.post('/api/demo/reset', requireAuth, (req: AuthedRequest, res: Response) => {
    if (!isDemoEnabled()) {
      res.status(403).json({ error: 'Demo reset refused: DEMO=1 is not enabled.' });
      return;
    }
    const requestedCentreId =
      typeof req.body?.centreId === 'string' && req.body.centreId.trim()
        ? req.body.centreId.trim()
        : undefined;
    try {
      const result = seedDemoData(db, true, requestedCentreId);
      writeAudit(db, {
        userId: req.user!.id,
        centreId: requestedCentreId || DEMO_CENTRE_A,
        action: 'demo:reset',
        entity: 'centres',
        ip: req.ip,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Demo reset refused.';
      res.status(403).json({ error: message });
    }
  });

  // ---- Serve lightweight plain-JS PWA (zero framework runtime!) ----
  const distDir = path.resolve(process.cwd(), 'dist');
  const publicDir = path.resolve(process.cwd(), 'public');
  const useDist = process.env.NODE_ENV === 'production' && fs.existsSync(path.join(distDir, 'index.html'));
  const staticRoot = useDist ? distDir : publicDir;

  app.use(express.static(staticRoot, { maxAge: useDist ? '1d' : 0 }));
  // Ensure sw.js is never aggressively cached so PWA updates land quickly
  app.get('/sw.js', (_req: Request, res: Response) => {
    const swPath = path.join(staticRoot, 'sw.js');
    if (fs.existsSync(swPath)) {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(swPath);
    } else {
      res.status(404).end();
    }
  });

  // Direct download route for the standalone demo walkthrough video
  app.get(['/download/sevaangan-demo-walkthrough.mp4', '/sevaangan-demo-walkthrough.mp4'], (req: Request, res: Response) => {
    const videoPath = path.resolve(process.cwd(), 'sevaangan-demo-walkthrough.mp4');
    if (!fs.existsSync(videoPath)) {
      res.status(404).json({ error: 'Demo video not found' });
      return;
    }
    if (req.query.play === '1') {
      res.type('video/mp4');
      res.sendFile(videoPath);
      return;
    }
    res.download(videoPath, 'sevaangan-demo-walkthrough.mp4');
  });

  app.get('*', (req: Request, res: Response) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ error: 'API route not found' });
      return;
    }
    const indexPath = useDist ? path.join(distDir, 'index.html') : path.resolve(process.cwd(), 'index.html');
    res.sendFile(indexPath);
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const app = createApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[SevaAngan] Server listening on http://localhost:${PORT} (DEMO=${isDemoEnabled()})`);
  });
}
