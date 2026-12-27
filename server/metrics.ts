import type { DatabaseSync } from 'node:sqlite';
import { ageInMonths, classifyWeightForAge, WHO_WARNING } from '../config/who-weight-for-age.ts';
import { daysAgoIso, isoDate } from './db.ts';

export interface ChildRiskRow {
  childId: string;
  nameHi: string;
  nameEn: string;
  sex: 'M' | 'F';
  dob: string;
  ageMonths: number;
  lastWeightKg: number | null;
  lastWeightDate: string | null;
  dropKg: number;
  status: 'ok' | 'watch' | 'under' | 'severe' | 'none';
  absentLast5: number;
  visitedLast7: boolean;
  reasons: string[];
}

export interface CentreMetrics {
  centreId: string;
  centreNameHi: string;
  centreNameEn: string;
  centreCode: string;
  periodStart: string;
  periodEnd: string;
  registered: number;
  attendanceDays: number;
  avgAttendancePct: number;
  weighedCount: number;
  coveragePct: number;
  underweight: number;
  severe: number;
  watch: number;
  homeVisits: number;
  pendingVisits: number;
  activityDays: number;
  pendingSyncConflicts: number;
  risk: ChildRiskRow[];
  whoNote: string;
}

export function computeCentreMetrics(db: DatabaseSync, centreId: string): CentreMetrics {
  const periodStart = daysAgoIso(29);
  const periodEnd = isoDate();
  const visitCutoff = daysAgoIso(7);

  const centre = db
    .prepare('SELECT id, name_hi, name_en, code FROM centres WHERE id = ? AND deleted_at IS NULL')
    .get(centreId) as { id: string; name_hi: string; name_en: string; code: string } | undefined;

  if (!centre) {
    throw new Error('Centre not found');
  }

  const children = db
    .prepare(
      'SELECT id, name_hi, name_en, sex, dob FROM children WHERE centre_id = ? AND active = 1 AND deleted_at IS NULL ORDER BY created_at ASC'
    )
    .all(centreId) as Array<{ id: string; name_hi: string; name_en: string; sex: 'M' | 'F'; dob: string }>;

  const attDaysRows = db
    .prepare(
      `SELECT att_date, COUNT(*) as total, SUM(present) as pres
       FROM attendance
       WHERE centre_id = ? AND att_date >= ? AND att_date <= ? AND deleted_at IS NULL
       GROUP BY att_date
       ORDER BY att_date DESC`
    )
    .all(centreId, periodStart, periodEnd) as Array<{ att_date: string; total: number; pres: number }>;

  let totalMarks = 0;
  let totalPres = 0;
  for (const r of attDaysRows) {
    totalMarks += r.total;
    totalPres += r.pres;
  }
  const avgAttendancePct = totalMarks > 0 ? Math.round((totalPres / totalMarks) * 100) : 0;

  const last5Dates = db
    .prepare(
      `SELECT DISTINCT att_date FROM attendance
       WHERE centre_id = ? AND deleted_at IS NULL
       ORDER BY att_date DESC LIMIT 5`
    )
    .all(centreId) as Array<{ att_date: string }>;
  const last5Set = last5Dates.map((d) => d.att_date);

  const growthStmt = db.prepare(
    `SELECT entry_date, weight_kg, height_cm, status, drop_kg
     FROM growth_entries
     WHERE child_id = ? AND deleted_at IS NULL
     ORDER BY entry_date DESC, updated_at DESC
     LIMIT 2`
  );
  const visitedStmt = db.prepare(
    `SELECT COUNT(*) as c FROM home_visits
     WHERE child_id = ? AND visit_date >= ? AND deleted_at IS NULL`
  );

  let weighedCount = 0;
  let severe = 0;
  let underweight = 0;
  let watch = 0;
  let pendingVisits = 0;
  const risk: ChildRiskRow[] = [];

  for (const child of children) {
    const weights = growthStmt.all(child.id) as Array<{
      entry_date: string;
      weight_kg: number;
      height_cm: number | null;
      status: 'ok' | 'watch' | 'under' | 'severe';
      drop_kg: number;
    }>;
    const latest = weights[0];
    const prev = weights[1];
    const mo = ageInMonths(child.dob, periodEnd);

    let status: ChildRiskRow['status'] = 'none';
    let dropKg = 0;
    if (latest) {
      if (latest.entry_date >= periodStart) weighedCount++;
      const cls = classifyWeightForAge(child.sex, mo, latest.weight_kg, prev ? prev.weight_kg : null);
      status = cls.status;
      dropKg = cls.dropKg;
    }

    if (status === 'severe') severe++;
    else if (status === 'under') underweight++;
    else if (status === 'watch') watch++;

    let absentLast5 = 0;
    if (last5Set.length > 0) {
      const placeholders = last5Set.map(() => '?').join(',');
      const absRow = db
        .prepare(
          `SELECT COUNT(*) as c FROM attendance
           WHERE child_id = ? AND att_date IN (${placeholders}) AND present = 0 AND deleted_at IS NULL`
        )
        .get(child.id, ...last5Set) as { c: number };
      absentLast5 = absRow.c;
    }

    const visRow = visitedStmt.get(child.id, visitCutoff) as { c: number };
    const visitedLast7 = visRow.c > 0;

    const reasons: string[] = [];
    if (status === 'severe' || status === 'under' || status === 'watch') {
      reasons.push(status);
    }
    if (absentLast5 >= 3) {
      reasons.push(`absent_${absentLast5}_of_5`);
    }

    if (reasons.length > 0) {
      if (!visitedLast7) pendingVisits++;
      risk.push({
        childId: child.id,
        nameHi: child.name_hi,
        nameEn: child.name_en,
        sex: child.sex,
        dob: child.dob,
        ageMonths: mo,
        lastWeightKg: latest ? latest.weight_kg : null,
        lastWeightDate: latest ? latest.entry_date : null,
        dropKg,
        status,
        absentLast5,
        visitedLast7,
        reasons,
      });
    }
  }

  const visitCountRow = db
    .prepare(
      `SELECT COUNT(*) as c FROM home_visits
       WHERE centre_id = ? AND visit_date >= ? AND visit_date <= ? AND deleted_at IS NULL`
    )
    .get(centreId, periodStart, periodEnd) as { c: number };

  const actDaysRow = db
    .prepare(
      `SELECT COUNT(DISTINCT log_date) as c FROM activity_logs
       WHERE centre_id = ? AND log_date >= ? AND log_date <= ? AND done = 1 AND deleted_at IS NULL`
    )
    .get(centreId, periodStart, periodEnd) as { c: number };

  const conflictRow = db
    .prepare(`SELECT COUNT(*) as c FROM sync_log WHERE centre_id = ? AND conflict = 1`)
    .get(centreId) as { c: number };

  return {
    centreId: centre.id,
    centreNameHi: centre.name_hi,
    centreNameEn: centre.name_en,
    centreCode: centre.code,
    periodStart,
    periodEnd,
    registered: children.length,
    attendanceDays: attDaysRows.length,
    avgAttendancePct,
    weighedCount,
    coveragePct: children.length > 0 ? Math.round((weighedCount / children.length) * 100) : 0,
    underweight,
    severe,
    watch,
    homeVisits: visitCountRow.c,
    pendingVisits,
    activityDays: actDaysRow.c,
    pendingSyncConflicts: conflictRow.c,
    risk,
    whoNote: WHO_WARNING,
  };
}

export function formatReportText(m: CentreMetrics, lang: 'hi' | 'en'): string {
  const fmt = (iso: string) => {
    const [y, mo, d] = iso.split('-');
    return `${d}/${mo}/${y}`;
  };
  if (lang === 'en') {
    return [
      'Anganwadi monthly report (last 30 days)',
      `Period: ${fmt(m.periodStart)} to ${fmt(m.periodEnd)}`,
      `Centre: ${m.centreNameEn} (${m.centreCode})`,
      '',
      `Registered children: ${m.registered}`,
      `Days with attendance recorded: ${m.attendanceDays}`,
      `Average attendance: ${m.avgAttendancePct}%`,
      `Children weighed: ${m.weighedCount} / ${m.registered} (${m.coveragePct}%)`,
      `Underweight: ${m.underweight}`,
      `Severely underweight: ${m.severe}`,
      `Weight drop, under watch: ${m.watch}`,
      `Home visits: ${m.homeVisits}`,
      `Days with activities held: ${m.activityDays}`,
      '',
      `Note: ${m.whoNote}`,
    ].join('\n');
  }
  return [
    'आँगनवाड़ी मासिक रिपोर्ट (पिछले 30 दिन)',
    `अवधि: ${fmt(m.periodStart)} से ${fmt(m.periodEnd)}`,
    `केंद्र: ${m.centreNameHi} (${m.centreCode})`,
    '',
    `पंजीकृत बच्चे: ${m.registered}`,
    `हाज़िरी दर्ज दिन: ${m.attendanceDays}`,
    `औसत उपस्थिति: ${m.avgAttendancePct}%`,
    `वज़न लिए गए बच्चे: ${m.weighedCount} / ${m.registered} (${m.coveragePct}%)`,
    `कम वज़न: ${m.underweight}`,
    `गंभीर कम वज़न: ${m.severe}`,
    `वज़न गिरावट पर निगरानी: ${m.watch}`,
    `गृह दौरे: ${m.homeVisits}`,
    `गतिविधि कराए गए दिन: ${m.activityDays}`,
    '',
    'नोट: कम वज़न सीमाएँ अनुमानित हैं; असली उपयोग से पहले आधिकारिक WHO तालिका से मिलान करें।',
  ].join('\n');
}
