import type { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.ts';
import { ageInMonths, classifyWeightForAge } from '../config/who-weight-for-age.ts';
import { daysAgoIso, isoDate } from './db.ts';

// Stable demo IDs so reseeding is clean and idempotent
export const DEMO_CENTRE_A = '11111111-1111-4111-8111-111111111101';
export const DEMO_CENTRE_B = '11111111-1111-4111-8111-111111111102';
export const DEMO_CENTRE_C = '11111111-1111-4111-8111-111111111103';
export const DEMO_CENTRE_IDS = [DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C] as const;

export const DEMO_WORKER_ID = '22222222-2222-4222-8222-222222222201';
export const DEMO_WORKER_B_ID = '22222222-2222-4222-8222-222222222202';
export const DEMO_WORKER_C_ID = '22222222-2222-4222-8222-222222222203';
export const DEMO_SUPERVISOR_ID = '22222222-2222-4222-8222-222222222299';

function mulberry(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dobFromMonths(m: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - m, 1);
  return isoDate(d);
}

export function isDemoCentreId(centreId?: string | null): boolean {
  if (!centreId) return false;
  return (DEMO_CENTRE_IDS as readonly string[]).includes(centreId);
}

/**
 * Strictly requires DEMO=1 or DEMO=true. Without it, no demo data is created.
 */
export function isDemoEnabled(): boolean {
  const val = process.env.DEMO;
  if (!val) return false;
  const norm = val.trim().toLowerCase();
  return norm === '1' || norm === 'true';
}

export function getDemoResetAt(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT value FROM app_meta WHERE key = 'demo_reset_at'")
    .get() as { value: string } | undefined;
  return row ? Number(row.value) || 0 : 0;
}

export function setDemoResetAt(db: DatabaseSync, ts: number = Date.now()): number {
  db.prepare(`
    INSERT INTO app_meta (key, value, updated_at)
    VALUES ('demo_reset_at', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(String(ts), ts);
  return ts;
}

export function hasRealCentres(db: DatabaseSync): boolean {
  const row = db
    .prepare('SELECT COUNT(*) as c FROM centres WHERE id NOT IN (?, ?, ?) AND deleted_at IS NULL')
    .get(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C) as { c: number } | undefined;
  return Boolean(row && row.c > 0);
}

export function seedDemoData(
  db: DatabaseSync,
  forceReset = false,
  requestedCentreId?: string
): { seeded: boolean; demoResetAt: number; message: string } {
  if (!isDemoEnabled()) {
    if (forceReset) {
      throw new Error('Demo reset refused: DEMO=1 is not enabled.');
    }
    return {
      seeded: false,
      demoResetAt: getDemoResetAt(db),
      message: 'DEMO=1 is not set — skipped demo seed.',
    };
  }

  // Strict safety guards so reset-demo NEVER touches a real centre or real database
  if (forceReset) {
    if (requestedCentreId && !isDemoCentreId(requestedCentreId)) {
      throw new Error('Refused: cannot run reset-demo on a real (non-DEMO) centre.');
    }
    if (hasRealCentres(db)) {
      throw new Error('Refused: database contains a real (non-DEMO) centre. Reset-demo only runs on DEMO databases.');
    }
  }

  const hasDemoCentres = db
    .prepare('SELECT COUNT(*) as c FROM centres WHERE id IN (?, ?, ?)')
    .get(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C) as { c: number };

  if (hasDemoCentres.c > 0 && !forceReset) {
    return {
      seeded: false,
      demoResetAt: getDemoResetAt(db),
      message: 'Demo data already present — existing records preserved (no duplicates, no overwrites).',
    };
  }

  const now = Date.now();
  db.exec('BEGIN;');
  try {
    if (forceReset) {
      db.prepare('DELETE FROM sync_log WHERE centre_id IN (?, ?, ?)').run(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C);
      db.prepare('DELETE FROM activity_logs WHERE centre_id IN (?, ?, ?)').run(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C);
      db.prepare('DELETE FROM home_visits WHERE centre_id IN (?, ?, ?)').run(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C);
      db.prepare('DELETE FROM growth_entries WHERE centre_id IN (?, ?, ?)').run(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C);
      db.prepare('DELETE FROM attendance WHERE centre_id IN (?, ?, ?)').run(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C);
      db.prepare('DELETE FROM reports WHERE centre_id IN (?, ?, ?)').run(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C);
      // Remove all children in DEMO centres (including children added during the demo)
      db.prepare('DELETE FROM children WHERE centre_id IN (?, ?, ?)').run(DEMO_CENTRE_A, DEMO_CENTRE_B, DEMO_CENTRE_C);
    }

    // 1. Centres (clearly labeled as DEMO)
    const insertCentre = db.prepare(`
      INSERT OR IGNORE INTO centres (id, name_hi, name_en, code, village_block, district, state, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `);
    insertCentre.run(DEMO_CENTRE_A, 'रामपुर आँगनवाड़ी केंद्र A (DEMO)', 'Rampur AWC Centre A (DEMO)', 'AWC-A', 'Rampur Block', 'Lucknow', 'Uttar Pradesh', now, now);
    insertCentre.run(DEMO_CENTRE_B, 'सूरजपुर आँगनवाड़ी केंद्र B (DEMO)', 'Surajpur AWC Centre B (DEMO)', 'AWC-B', 'Rampur Block', 'Lucknow', 'Uttar Pradesh', now, now);
    insertCentre.run(DEMO_CENTRE_C, 'चंदनपुर आँगनवाड़ी केंद्र C (DEMO)', 'Chandanpur AWC Centre C (DEMO)', 'AWC-C', 'Rampur Block', 'Lucknow', 'Uttar Pradesh', now, now);

    if (forceReset) {
      db.prepare('UPDATE centres SET name_hi = ?, name_en = ?, updated_at = ?, deleted_at = NULL WHERE id = ?')
        .run('रामपुर आँगनवाड़ी केंद्र A (DEMO)', 'Rampur AWC Centre A (DEMO)', now, DEMO_CENTRE_A);
      db.prepare('UPDATE centres SET name_hi = ?, name_en = ?, updated_at = ?, deleted_at = NULL WHERE id = ?')
        .run('सूरजपुर आँगनवाड़ी केंद्र B (DEMO)', 'Surajpur AWC Centre B (DEMO)', now, DEMO_CENTRE_B);
      db.prepare('UPDATE centres SET name_hi = ?, name_en = ?, updated_at = ?, deleted_at = NULL WHERE id = ?')
        .run('चंदनपुर आँगनवाड़ी केंद्र C (DEMO)', 'Chandanpur AWC Centre C (DEMO)', now, DEMO_CENTRE_C);
    }

    // 2. Demo users (scrypt hashed)
    const workerPw = hashPassword('seva2026');
    const superPw = hashPassword('super2026');
    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, name, phone, role, password_hash, password_salt, preferred_lang, is_demo, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, 'hi', 1, ?, ?, NULL)
    `);
    insertUser.run(DEMO_WORKER_ID, 'सुनीता देवी (Worker DEMO)', '9876543210', 'worker', workerPw.hash, workerPw.salt, now, now);
    insertUser.run(DEMO_WORKER_B_ID, 'रेखा वर्मा (DEMO)', '9876543211', 'worker', workerPw.hash, workerPw.salt, now, now);
    insertUser.run(DEMO_WORKER_C_ID, 'अनीता यादव (DEMO)', '9876543212', 'worker', workerPw.hash, workerPw.salt, now, now);
    insertUser.run(DEMO_SUPERVISOR_ID, 'कविता शर्मा (Supervisor DEMO)', '9876543200', 'supervisor', superPw.hash, superPw.salt, now, now);

    const assign = db.prepare(
      'INSERT OR IGNORE INTO user_centres (user_id, centre_id, created_at) VALUES (?, ?, ?)'
    );
    assign.run(DEMO_WORKER_ID, DEMO_CENTRE_A, now);
    assign.run(DEMO_WORKER_B_ID, DEMO_CENTRE_B, now);
    assign.run(DEMO_WORKER_C_ID, DEMO_CENTRE_C, now);
    assign.run(DEMO_SUPERVISOR_ID, DEMO_CENTRE_A, now);
    assign.run(DEMO_SUPERVISOR_ID, DEMO_CENTRE_B, now);
    assign.run(DEMO_SUPERVISOR_ID, DEMO_CENTRE_C, now);

    // 3. Children (Centre A: 10 made-up children with 22 weekday attendance days & 2 weights each)
    const kidsA: Array<[string, string, 'M' | 'F', number, number, number]> = [
      ['आरव', 'Aarav', 'M', 38, 13.0, 13.1],
      ['सिया', 'Siya', 'F', 44, 11.6, 11.2],
      ['कबीर', 'Kabir', 'M', 49, 12.1, 12.0],
      ['अनन्या', 'Ananya', 'F', 53, 14.6, 14.8],
      ['रोहन', 'Rohan', 'M', 58, 15.4, 15.6],
      ['मीरा', 'Meera', 'F', 41, 10.2, 9.9],
      ['इमरान', 'Imran', 'M', 62, 16.8, 17.0],
      ['पूजा', 'Pooja', 'F', 66, 17.8, 18.0],
      ['दीपक', 'Deepak', 'M', 47, 14.1, 13.9],
      ['गुड़िया', 'Gudiya', 'F', 56, 15.3, 15.0],
    ];

    const insertChild = db.prepare(`
      INSERT OR IGNORE INTO children (id, centre_id, name_hi, name_en, sex, dob, guardian_name, consent_recorded_at, active, is_demo, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, NULL)
    `);
    const insertGrowth = db.prepare(`
      INSERT OR IGNORE INTO growth_entries (id, centre_id, child_id, entry_date, weight_kg, height_cm, status, drop_kg, entered_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `);
    const insertAtt = db.prepare(`
      INSERT OR IGNORE INTO attendance (id, centre_id, child_id, att_date, present, marked_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `);

    const d1 = daysAgoIso(36);
    const d2 = daysAgoIso(6);
    const d1Ts = Date.parse(`${d1}T09:00:00Z`);
    const d2Ts = Date.parse(`${d2}T09:00:00Z`);

    const childAIds: string[] = [];
    kidsA.forEach((k, idx) => {
      const id = `33333333-3333-4333-8333-3333333301${String(idx + 1).padStart(2, '0')}`;
      childAIds.push(id);
      const dob = dobFromMonths(k[3]);
      insertChild.run(id, DEMO_CENTRE_A, k[0], k[1], k[2], dob, `Guardian ${idx + 1} (DEMO)`, now, now, now);
      const cm1 = Math.round(84 + (k[3] - 24) * 0.5);
      const cm2 = cm1 + 1;
      const age1 = ageInMonths(dob, d1);
      const age2 = ageInMonths(dob, d2);
      const c1 = classifyWeightForAge(k[2], age1, k[4]);
      const c2 = classifyWeightForAge(k[2], age2, k[5], k[4]);
      insertGrowth.run(
        `44444444-4444-4444-8444-44444401${String(idx + 1).padStart(2, '0')}01`,
        DEMO_CENTRE_A, id, d1, k[4], cm1, c1.status, c1.dropKg, DEMO_WORKER_ID, d1Ts, d1Ts
      );
      insertGrowth.run(
        `44444444-4444-4444-8444-44444401${String(idx + 1).padStart(2, '0')}02`,
        DEMO_CENTRE_A, id, d2, k[5], cm2, c2.status, c2.dropKg, DEMO_WORKER_ID, d2Ts, d2Ts
      );
    });

    // 22 weekday school days of attendance for Centre A
    const rnd = mulberry(7);
    let n = 0;
    let back = 1;
    let di = 0;
    while (n < 22 && back < 45) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - back);
      const wd = d.getDay();
      if (wd !== 0 && wd !== 6) {
        const dt = isoDate(d);
        const ts = Date.parse(`${dt}T10:00:00Z`);
        childAIds.forEach((cid, idx) => {
          const p = idx === 2 ? 0.4 : idx === 5 ? 0.3 : 0.1;
          let ab = rnd() < p;
          if (idx === 2 && di < 4) ab = di !== 2; // Kabir absent 3 of last 5 days
          insertAtt.run(
            `55555555-5555-4555-8555-${String(di).padStart(4, '0')}${String(idx + 1).padStart(8, '0')}`,
            DEMO_CENTRE_A, cid, dt, ab ? 0 : 1, DEMO_WORKER_ID, ts, ts
          );
        });
        n++;
        di++;
      }
      back++;
    }

    // Home visit sample for Siya
    const vd = daysAgoIso(8);
    const vTs = Date.parse(`${vd}T12:00:00Z`);
    db.prepare(`
      INSERT OR IGNORE INTO home_visits (id, centre_id, child_id, visit_date, reason, note_hi, note_en, visited_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, 'wt', ?, ?, ?, ?, ?, NULL)
    `).run(
      '66666666-6666-4666-8666-666666660001',
      DEMO_CENTRE_A,
      childAIds[1],
      vd,
      'घर जाकर खान-पान के बारे में बात की।',
      'Visited home and talked about feeding.',
      DEMO_WORKER_ID,
      vTs,
      vTs
    );

    // Completed activity logs for Centre A
    const actSamples: Array<[number, string]> = [
      [2, 'a1'],
      [3, 'g1'],
      [5, 'k1'],
      [9, 'g2'],
    ];
    const insertActLog = db.prepare(`
      INSERT OR IGNORE INTO activity_logs (id, centre_id, activity_id, log_date, done, logged_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, NULL)
    `);
    actSamples.forEach(([ago, aid], idx) => {
      const ad = daysAgoIso(ago);
      const aTs = Date.parse(`${ad}T11:30:00Z`);
      insertActLog.run(`77777777-7777-4777-8777-77777777000${idx + 1}`, DEMO_CENTRE_A, aid, ad, DEMO_WORKER_ID, aTs, aTs);
    });

    // Extra DB rows for Centres B & C so Supervisor overview is live from SQLite
    const extraCentres: Array<{
      cid: string;
      wid: string;
      prefix: string;
      kids: Array<[string, string, 'M' | 'F', number, number]>;
      attRate: number;
      skipWeigh: number;
    }> = [
      {
        cid: DEMO_CENTRE_B,
        wid: DEMO_WORKER_B_ID,
        prefix: '02',
        attRate: 0.89,
        skipWeigh: 0,
        kids: [
          ['विवान', 'Vivaan', 'M', 42, 13.8],
          ['काव्या', 'Kavya', 'F', 50, 14.9],
          ['अर्जुन', 'Arjun', 'M', 54, 15.2],
          ['निधि', 'Nidhi', 'F', 39, 10.6],
          ['राजू', 'Raju', 'M', 60, 16.5],
        ],
      },
      {
        cid: DEMO_CENTRE_C,
        wid: DEMO_WORKER_C_ID,
        prefix: '03',
        attRate: 0.81,
        skipWeigh: 1,
        kids: [
          ['तनु', 'Tanu', 'F', 46, 13.4],
          ['मोहित', 'Mohit', 'M', 51, 11.4],
          ['प्रिया', 'Priya', 'F', 59, 16.0],
          ['सूरज', 'Suraj', 'M', 44, 14.2],
          ['रीना', 'Reena', 'F', 37, 11.5],
        ],
      },
    ];

    extraCentres.forEach((ec, cIdx) => {
      const er = mulberry(100 + cIdx);
      ec.kids.forEach((k, idx) => {
        const id = `33333333-3333-4333-8333-33333333${ec.prefix}${String(idx + 1).padStart(2, '0')}`;
        const dob = dobFromMonths(k[3]);
        insertChild.run(id, ec.cid, k[0], k[1], k[2], dob, `Guardian ${ec.prefix}-${idx + 1} (DEMO)`, now, now, now);
        if (idx >= ec.skipWeigh) {
          const dt = daysAgoIso(10 + idx);
          const ts = Date.parse(`${dt}T09:00:00Z`);
          const cls = classifyWeightForAge(k[2], ageInMonths(dob, dt), k[4]);
          insertGrowth.run(
            `44444444-4444-4444-8444-444444${ec.prefix}${String(idx + 1).padStart(2, '0')}01`,
            ec.cid, id, dt, k[4], 96, cls.status, 0, ec.wid, ts, ts
          );
        }
        for (let day = 1; day <= 15; day++) {
          const dt = daysAgoIso(day);
          const ts = Date.parse(`${dt}T10:00:00Z`);
          insertAtt.run(
            `55555555-5555-4555-8555-${ec.prefix}${String(day).padStart(2, '0')}${String(idx + 1).padStart(8, '0')}`,
            ec.cid, id, dt, er() < ec.attRate ? 1 : 0, ec.wid, ts, ts
          );
        }
      });
    });

    const resetEpoch = forceReset ? setDemoResetAt(db, now) : getDemoResetAt(db);
    db.exec('COMMIT;');
    return {
      seeded: true,
      demoResetAt: resetEpoch,
      message: forceReset
        ? 'Demo reset complete: restored original 10 children in DEMO Centre A (22 attendance days, 2 weights each) plus B & C for supervisor view.'
        : 'Demo data seeded: 10 children in DEMO Centre A (22 attendance days, 2 weights each) plus B & C for supervisor view.',
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
