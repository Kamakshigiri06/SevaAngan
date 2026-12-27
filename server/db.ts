import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ACTIVITY_LIBRARY } from '../config/activities.ts';

let dbInstance: DatabaseSync | null = null;

export function getDbPath(): string {
  return process.env.SQLITE_PATH
    ? path.resolve(process.cwd(), process.env.SQLITE_PATH)
    : path.resolve(process.cwd(), 'data', 'sevaangan.sqlite');
}

export function openDatabase(customPath?: string): DatabaseSync {
  const target = customPath ?? getDbPath();
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  const db = new DatabaseSync(target);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  runMigrations(db);
  seedActivities(db);
  return db;
}

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    dbInstance = openDatabase();
  }
  return dbInstance;
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
  }
}

export function runMigrations(db: DatabaseSync): void {
  const migrationsDir = path.resolve(process.cwd(), 'db', 'migrations');
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found at ${migrationsDir}`);
  }
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );`
  );
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const checkStmt = db.prepare('SELECT name FROM schema_migrations WHERE name = ?');
  const markStmt = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');

  for (const file of files) {
    const existing = checkStmt.get(file);
    if (existing) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    db.exec('BEGIN;');
    try {
      db.exec(sql);
      markStmt.run(file, Date.now());
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
}

function seedActivities(db: DatabaseSync): void {
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO activities
      (id, cat, title_hi, title_en, area_hi, area_en, min_age, max_age, materials_hi, materials_en, steps_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const a of ACTIVITY_LIBRARY) {
    stmt.run(
      a.id,
      a.cat,
      a.t[0],
      a.t[1],
      a.area[0],
      a.area[1],
      a.min,
      a.max,
      a.mat[0],
      a.mat[1],
      JSON.stringify(a.s),
      now,
      now
    );
  }
}

export function writeAudit(
  db: DatabaseSync,
  entry: {
    userId?: string | null;
    centreId?: string | null;
    action: string;
    entity: string;
    recordId?: string | null;
    detail?: string | null;
    ip?: string | null;
  }
): void {
  try {
    db.prepare(`
      INSERT INTO audit_log (id, user_id, centre_id, action, entity, record_id, detail, ip_address, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      entry.userId ?? null,
      entry.centreId ?? null,
      entry.action,
      entry.entity,
      entry.recordId ?? null,
      entry.detail ?? null,
      entry.ip ?? null,
      Date.now()
    );
  } catch (err) {
    console.error('Audit log write failed:', err);
  }
}

export function isoDate(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function daysAgoIso(n: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return isoDate(d);
}
