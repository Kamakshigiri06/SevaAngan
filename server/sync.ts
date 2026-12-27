import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { canAccessCentre, type AuthUser } from './auth.ts';
import { ageInMonths, classifyWeightForAge, VALID_HEIGHT_CM, VALID_WEIGHT_KG } from '../config/who-weight-for-age.ts';
import { writeAudit } from './db.ts';
import { isDemoCentreId } from './seed.ts';

export interface SyncMutation {
  clientMutationId: string;
  deviceId: string;
  entity: 'children' | 'attendance' | 'growth_entries' | 'home_visits' | 'activity_logs';
  recordId: string;
  operation: 'upsert' | 'delete';
  clientTs: number;
  payload: Record<string, unknown>;
}

export interface SyncOutcome {
  clientMutationId: string;
  entity: string;
  recordId: string;
  result: 'applied' | 'duplicate' | 'conflict_client_won' | 'conflict_server_won' | 'rejected';
  conflict: boolean;
  reason?: string;
}

function logSync(
  db: DatabaseSync,
  m: SyncMutation,
  user: AuthUser,
  centreId: string | null,
  result: SyncOutcome['result'],
  conflict: boolean,
  losingPayload: unknown,
  reason?: string
): void {
  db.prepare(`
    INSERT OR IGNORE INTO sync_log
      (id, client_mutation_id, device_id, user_id, centre_id, entity, record_id, operation, client_ts, server_ts, result, conflict, incoming_payload, losing_payload, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    m.clientMutationId,
    m.deviceId,
    user.id,
    centreId,
    m.entity,
    m.recordId,
    m.operation,
    m.clientTs,
    Date.now(),
    result,
    conflict ? 1 : 0,
    JSON.stringify(m.payload ?? null),
    losingPayload !== undefined ? JSON.stringify(losingPayload) : null,
    reason ?? null
  );
}

export function processSyncBatch(
  db: DatabaseSync,
  user: AuthUser,
  mutations: SyncMutation[],
  ip?: string | null
): { outcomes: SyncOutcome[]; serverTs: number } {
  const outcomes: SyncOutcome[] = [];
  const serverTs = Date.now();

  for (const m of mutations) {
    // 1. Idempotency check: safe to retry the same clientMutationId forever
    const dup = db
      .prepare('SELECT result, conflict, reason FROM sync_log WHERE client_mutation_id = ?')
      .get(m.clientMutationId) as { result: string; conflict: number; reason: string | null } | undefined;
    if (dup) {
      outcomes.push({
        clientMutationId: m.clientMutationId,
        entity: m.entity,
        recordId: m.recordId,
        result: 'duplicate',
        conflict: dup.conflict === 1,
        reason: 'Already processed (idempotent retry)',
      });
      continue;
    }

    const p = m.payload || {};
    const requestedCentre = typeof p.centre_id === 'string' ? p.centre_id : user.centreIds[0] || '';
    if (!requestedCentre || !canAccessCentre(user, requestedCentre)) {
      logSync(db, m, user, requestedCentre || null, 'rejected', false, undefined, 'Centre access denied');
      outcomes.push({
        clientMutationId: m.clientMutationId,
        entity: m.entity,
        recordId: m.recordId,
        result: 'rejected',
        conflict: false,
        reason: 'Centre access denied',
      });
      continue;
    }

    try {
      const outcome = applySingleMutation(db, user, m, requestedCentre, serverTs);
      outcomes.push(outcome);
      writeAudit(db, {
        userId: user.id,
        centreId: requestedCentre,
        action: `sync:${outcome.result}`,
        entity: m.entity,
        recordId: m.recordId,
        detail: outcome.conflict ? `conflict resolved (${outcome.result})` : m.operation,
        ip,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync mutation error';
      logSync(db, m, user, requestedCentre, 'rejected', false, undefined, msg);
      outcomes.push({
        clientMutationId: m.clientMutationId,
        entity: m.entity,
        recordId: m.recordId,
        result: 'rejected',
        conflict: false,
        reason: msg,
      });
    }
  }

  return { outcomes, serverTs };
}

function applySingleMutation(
  db: DatabaseSync,
  user: AuthUser,
  m: SyncMutation,
  centreId: string,
  serverTs: number
): SyncOutcome {
  const p = m.payload || {};
  const clientTs = Number(m.clientTs) || serverTs;

  if (m.entity === 'children') {
    const existing = db
      .prepare('SELECT * FROM children WHERE id = ? LIMIT 1')
      .get(m.recordId) as Record<string, unknown> | undefined;

    if (existing && String(existing.centre_id) !== centreId) {
      throw new Error('Child belongs to another centre');
    }

    if (m.operation === 'delete') {
      if (!existing) {
        logSync(db, m, user, centreId, 'applied', false, undefined, 'Child already removed');
        return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'applied', conflict: false };
      }
      const exTs = Number(existing.updated_at);
      if (exTs > clientTs) {
        logSync(db, m, user, centreId, 'conflict_server_won', true, p, 'Server child record is newer');
        return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'conflict_server_won', conflict: true };
      }
      db.prepare(`
        UPDATE children
        SET name_hi = 'हटाया गया रिकॉर्ड', name_en = 'Deleted Record', guardian_name = NULL, active = 0, deleted_at = ?, updated_at = ?
        WHERE id = ?
      `).run(clientTs, clientTs, m.recordId);
      db.prepare('UPDATE attendance SET deleted_at = ?, updated_at = ? WHERE child_id = ?').run(clientTs, clientTs, m.recordId);
      db.prepare('UPDATE growth_entries SET deleted_at = ?, updated_at = ? WHERE child_id = ?').run(clientTs, clientTs, m.recordId);
      db.prepare('UPDATE home_visits SET note_hi = NULL, note_en = NULL, deleted_at = ?, updated_at = ? WHERE child_id = ?').run(clientTs, clientTs, m.recordId);
      logSync(db, m, user, centreId, 'applied', false, undefined, 'dpdp_delete:anonymize');
      return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'applied', conflict: false };
    }

    const nameHi = String(p.name_hi || '').trim().slice(0, 80);
    const nameEn = String(p.name_en || '').trim().slice(0, 80);
    const sex = String(p.sex || '');
    const dob = String(p.dob || '');
    const guardianName = p.guardian_name === undefined || p.guardian_name === null || String(p.guardian_name).trim() === ''
      ? null
      : String(p.guardian_name).trim().slice(0, 100);

    if (!nameHi || !nameEn) throw new Error('Child Hindi and English names are required');
    if (sex !== 'M' && sex !== 'F') throw new Error('sex must be M or F');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) throw new Error('dob must be YYYY-MM-DD');

    if (existing) {
      const exTs = Number(existing.updated_at);
      if (exTs > clientTs) {
        logSync(db, m, user, centreId, 'conflict_server_won', true, p, 'Server child record is newer');
        return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'conflict_server_won', conflict: true };
      }
      const changed =
        existing.name_hi !== nameHi ||
        existing.name_en !== nameEn ||
        existing.sex !== sex ||
        existing.dob !== dob ||
        (existing.guardian_name ?? null) !== guardianName;
      const isConflict = exTs !== clientTs && changed;
      db.prepare(`
        UPDATE children
        SET name_hi = ?, name_en = ?, sex = ?, dob = ?, guardian_name = ?, active = 1, updated_at = ?, deleted_at = NULL
        WHERE id = ?
      `).run(nameHi, nameEn, sex, dob, guardianName, clientTs, m.recordId);
      const res: SyncOutcome['result'] = isConflict ? 'conflict_client_won' : 'applied';
      logSync(db, m, user, centreId, res, isConflict, isConflict ? existing : undefined, isConflict ? 'Client child record is newer (LWW)' : undefined);
      return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: res, conflict: isConflict };
    }

    const consentTs = p.consent_recorded_at ? Number(p.consent_recorded_at) : clientTs;
    const isDemo = isDemoCentreId(centreId) ? 1 : 0;
    db.prepare(`
      INSERT INTO children (id, centre_id, name_hi, name_en, sex, dob, guardian_name, consent_recorded_at, active, is_demo, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL)
    `).run(m.recordId, centreId, nameHi, nameEn, sex, dob, guardianName, consentTs, isDemo, clientTs, clientTs);
    logSync(db, m, user, centreId, 'applied', false, undefined);
    return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'applied', conflict: false };
  }

  if (m.entity === 'attendance') {
    const childId = String(p.child_id || '');
    const attDate = String(p.att_date || '');
    const present = p.present ? 1 : 0;
    const child = db
      .prepare('SELECT id, centre_id FROM children WHERE id = ? AND centre_id = ?')
      .get(childId, centreId) as { id: string; centre_id: string } | undefined;
    if (!child) throw new Error('Child not found in your centre');

    const existing = db
      .prepare('SELECT * FROM attendance WHERE (id = ? OR (child_id = ? AND att_date = ?)) LIMIT 1')
      .get(m.recordId, childId, attDate) as Record<string, unknown> | undefined;

    if (existing) {
      const exTs = Number(existing.updated_at);
      if (exTs > clientTs) {
        logSync(db, m, user, centreId, 'conflict_server_won', true, p, 'Server record is newer');
        return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: String(existing.id), result: 'conflict_server_won', conflict: true };
      }
      const isConflict = exTs !== clientTs && (existing.present !== present || (m.operation === 'delete') !== Boolean(existing.deleted_at));
      db.prepare('UPDATE attendance SET present = ?, marked_by = ?, updated_at = ?, deleted_at = ? WHERE id = ?').run(
        present,
        user.id,
        clientTs,
        m.operation === 'delete' ? clientTs : null,
        String(existing.id)
      );
      const res: SyncOutcome['result'] = isConflict ? 'conflict_client_won' : 'applied';
      logSync(db, m, user, centreId, res, isConflict, isConflict ? existing : undefined, isConflict ? 'Client record is newer (LWW)' : undefined);
      return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: String(existing.id), result: res, conflict: isConflict };
    }

    db.prepare(`
      INSERT INTO attendance (id, centre_id, child_id, att_date, present, marked_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(m.recordId, centreId, childId, attDate, present, user.id, clientTs, clientTs, m.operation === 'delete' ? clientTs : null);
    logSync(db, m, user, centreId, 'applied', false, undefined);
    return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'applied', conflict: false };
  }

  if (m.entity === 'growth_entries') {
    const childId = String(p.child_id || '');
    const entryDate = String(p.entry_date || '');
    const weightKg = Number(p.weight_kg);
    const heightCm = p.height_cm === null || p.height_cm === undefined || p.height_cm === '' ? null : Number(p.height_cm);
    if (!(weightKg >= VALID_WEIGHT_KG.min && weightKg <= VALID_WEIGHT_KG.max)) {
      throw new Error(`weight_kg must be between ${VALID_WEIGHT_KG.min} and ${VALID_WEIGHT_KG.max}`);
    }
    if (heightCm !== null && !(heightCm >= VALID_HEIGHT_CM.min && heightCm <= VALID_HEIGHT_CM.max)) {
      throw new Error(`height_cm must be between ${VALID_HEIGHT_CM.min} and ${VALID_HEIGHT_CM.max}`);
    }
    const child = db
      .prepare('SELECT id, sex, dob FROM children WHERE id = ? AND centre_id = ?')
      .get(childId, centreId) as { id: string; sex: 'M' | 'F'; dob: string } | undefined;
    if (!child) throw new Error('Child not found in your centre');

    const prevRow = db
      .prepare('SELECT weight_kg FROM growth_entries WHERE child_id = ? AND entry_date < ? AND deleted_at IS NULL ORDER BY entry_date DESC LIMIT 1')
      .get(childId, entryDate) as { weight_kg: number } | undefined;
    const cls = classifyWeightForAge(child.sex, ageInMonths(child.dob, entryDate), weightKg, prevRow?.weight_kg ?? null);

    const existing = db
      .prepare('SELECT * FROM growth_entries WHERE (id = ? OR (child_id = ? AND entry_date = ?)) LIMIT 1')
      .get(m.recordId, childId, entryDate) as Record<string, unknown> | undefined;

    if (existing) {
      const exTs = Number(existing.updated_at);
      if (exTs > clientTs) {
        logSync(db, m, user, centreId, 'conflict_server_won', true, p, 'Server growth entry is newer');
        return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: String(existing.id), result: 'conflict_server_won', conflict: true };
      }
      const isConflict = exTs !== clientTs && Number(existing.weight_kg) !== Math.round(weightKg * 10) / 10;
      db.prepare(`
        UPDATE growth_entries
        SET weight_kg = ?, height_cm = ?, status = ?, drop_kg = ?, entered_by = ?, updated_at = ?, deleted_at = ?
        WHERE id = ?
      `).run(
        Math.round(weightKg * 10) / 10,
        heightCm,
        cls.status,
        cls.dropKg,
        user.id,
        clientTs,
        m.operation === 'delete' ? clientTs : null,
        String(existing.id)
      );
      const res: SyncOutcome['result'] = isConflict ? 'conflict_client_won' : 'applied';
      logSync(db, m, user, centreId, res, isConflict, isConflict ? existing : undefined, isConflict ? 'Client growth entry is newer (LWW)' : undefined);
      return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: String(existing.id), result: res, conflict: isConflict };
    }

    db.prepare(`
      INSERT INTO growth_entries (id, centre_id, child_id, entry_date, weight_kg, height_cm, status, drop_kg, entered_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      m.recordId,
      centreId,
      childId,
      entryDate,
      Math.round(weightKg * 10) / 10,
      heightCm,
      cls.status,
      cls.dropKg,
      user.id,
      clientTs,
      clientTs,
      m.operation === 'delete' ? clientTs : null
    );
    logSync(db, m, user, centreId, 'applied', false, undefined);
    return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'applied', conflict: false };
  }

  if (m.entity === 'home_visits') {
    const childId = String(p.child_id || '');
    const visitDate = String(p.visit_date || '');
    const reason = String(p.reason || 'wt');
    if (!['ab', 'wt', 'mo', 'vx'].includes(reason)) throw new Error('Invalid visit reason');
    const noteHi = typeof p.note_hi === 'string' ? p.note_hi.trim() : typeof p.note === 'string' ? p.note.trim() : '';
    const noteEn = typeof p.note_en === 'string' ? p.note_en.trim() : noteHi;
    const child = db
      .prepare('SELECT id FROM children WHERE id = ? AND centre_id = ?')
      .get(childId, centreId);
    if (!child) throw new Error('Child not found in your centre');

    const existing = db.prepare('SELECT * FROM home_visits WHERE id = ?').get(m.recordId) as Record<string, unknown> | undefined;
    if (existing) {
      const exTs = Number(existing.updated_at);
      if (exTs > clientTs) {
        logSync(db, m, user, centreId, 'conflict_server_won', true, p, 'Server home visit is newer');
        return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'conflict_server_won', conflict: true };
      }
      db.prepare(`
        UPDATE home_visits SET reason = ?, note_hi = ?, note_en = ?, visit_date = ?, updated_at = ?, deleted_at = ?
        WHERE id = ?
      `).run(reason, noteHi, noteEn, visitDate, clientTs, m.operation === 'delete' ? clientTs : null, m.recordId);
      logSync(db, m, user, centreId, 'conflict_client_won', true, existing, 'Client home visit is newer (LWW)');
      return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'conflict_client_won', conflict: true };
    }

    db.prepare(`
      INSERT INTO home_visits (id, centre_id, child_id, visit_date, reason, note_hi, note_en, visited_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(m.recordId, centreId, childId, visitDate, reason, noteHi, noteEn, user.id, clientTs, clientTs, m.operation === 'delete' ? clientTs : null);
    logSync(db, m, user, centreId, 'applied', false, undefined);
    return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'applied', conflict: false };
  }

  if (m.entity === 'activity_logs') {
    const activityId = String(p.activity_id || '');
    const logDate = String(p.log_date || '');
    const done = p.done ? 1 : 0;
    const existing = db
      .prepare('SELECT * FROM activity_logs WHERE (id = ? OR (centre_id = ? AND activity_id = ? AND log_date = ?)) LIMIT 1')
      .get(m.recordId, centreId, activityId, logDate) as Record<string, unknown> | undefined;

    if (existing) {
      const exTs = Number(existing.updated_at);
      if (exTs > clientTs) {
        logSync(db, m, user, centreId, 'conflict_server_won', true, p, 'Server activity log is newer');
        return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: String(existing.id), result: 'conflict_server_won', conflict: true };
      }
      db.prepare('UPDATE activity_logs SET done = ?, updated_at = ?, deleted_at = ? WHERE id = ?').run(
        done,
        clientTs,
        m.operation === 'delete' ? clientTs : null,
        String(existing.id)
      );
      logSync(db, m, user, centreId, 'applied', false, undefined);
      return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: String(existing.id), result: 'applied', conflict: false };
    }

    db.prepare(`
      INSERT INTO activity_logs (id, centre_id, activity_id, log_date, done, logged_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(m.recordId, centreId, activityId, logDate, done, user.id, clientTs, clientTs, m.operation === 'delete' ? clientTs : null);
    logSync(db, m, user, centreId, 'applied', false, undefined);
    return { clientMutationId: m.clientMutationId, entity: m.entity, recordId: m.recordId, result: 'applied', conflict: false };
  }

  throw new Error(`Unsupported sync entity: ${m.entity}`);
}
