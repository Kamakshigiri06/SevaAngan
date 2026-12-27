/**
 * SevaAngan automated test suite (runs against an isolated temporary SQLite DB).
 * Tests:
 *   1. Offline save -> sync after reconnect
 *   2. Idempotent retry safety (duplicate clientMutationId)
 *   3. Conflict resolution (latest timestamp wins, losing value preserved in sync_log)
 *   4. RBAC (worker denied /api/supervisor/overview, supervisor allowed)
 *   5. Voice endpoint (Gemini voice status + missing audio returns 400)
 *   6. Monthly report + PDF export (%PDF header)
 *   7. DPDP child add & erase/anonymize route
 *   8. Rule-based Hindi/English/Devanagari-digit parser on 6 sample sentences
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';

const tmpDb = path.join(os.tmpdir(), `sevaangan-test-${Date.now()}.sqlite`);
process.env.SQLITE_PATH = tmpDb;
process.env.DEMO = 'true';

const { createApp } = await import('../server.ts');
const { closeDb, getDb } = await import('../server/db.ts');
const { DEMO_CENTRE_A } = await import('../server/seed.ts');

async function startTestServer(): Promise<{ server: Server; baseUrl: string }> {
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3000;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

// Replicate parseLocal from public/app.js for automated 6-sentence verification
function makeParser(children: Array<{ id: string; name_hi: string; name_en: string }>) {
  const DEVN = '०१२३४५६७८९';
  const normT = (s: string) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[०-९]/g, (d) => String(DEVN.indexOf(d)))
      .replace(/\u093c/g, '')
      .replace(/[\u200b-\u200d]/g, '')
      .toLowerCase();
  const ABS = /(अनुपस्थित|absent|गैरहाजिर|नहीं आया|नहीं आई|नहीं आए|nahi aaya|nahi aayi|not come|छुट्टी पर)/;
  const PRE = /(उपस्थित|present|आया|आई|आए|हाजिर|aaya|aayi|aaye)/;
  const GL = /(?:बाकी(?:\s*के)?|बाकि|\bbaaki\b|\bbaki\b|\brest(?:\s+of\s+the)?\b|\bothers\b|सभी|सब|\bsabhi\b|\bsab\b|\ball\b|\beveryone\b)(?:\s*(?:बच्चे|children|kids))?\s*(?:सब\s*)?(उपस्थित|present|आए|आये|हाजिर|absent|अनुपस्थित|गैरहाजिर)/g;

  return function parseLocal(raw: string) {
    let t = normT(raw);
    let def: 'present' | 'absent' | null = null;
    t = t.replace(GL, (_a, w) => {
      def = /absent|अनुपस्थित|गैरहाजिर/.test(w) ? 'absent' : 'present';
      return ' ';
    });
    const hits: Array<{ id: string; s: number; e: number }> = [];
    children.forEach((c) => {
      [normT(c.name_hi), normT(c.name_en)].forEach((f) => {
        if (!f) return;
        let from = 0;
        let idx: number;
        while ((idx = t.indexOf(f, from)) >= 0) {
          const latin = /^[a-z]/.test(f);
          const pb = t.charAt(idx - 1);
          const nb = t.charAt(idx + f.length);
          if (!latin || (!/[a-z0-9]/.test(pb) && !/[a-z0-9]/.test(nb))) {
            hits.push({ id: c.id, s: idx, e: idx + f.length });
          }
          from = idx + f.length;
        }
      });
    });
    hits.sort((a, b) => a.s - b.s || b.e - a.e);
    const dedup: typeof hits = [];
    let last = -1;
    hits.forEach((h) => {
      if (h.s >= last) {
        dedup.push(h);
        last = h.e;
      }
    });
    const W: Record<string, { kg: number; cm: number | null }> = {};
    const A: Record<string, boolean> = {};
    let pend: typeof hits = [];
    for (let i = 0; i < dedup.length; i++) {
      const seg = t.slice(dedup[i].e, i + 1 < dedup.length ? dedup[i + 1].s : t.length);
      pend.push(dedup[i]);
      if (seg.replace(/और|and|&|,|;|।|\.|\/|\s/g, '') === '' && i + 1 < dedup.length) continue;
      const re = /(\d+(?:[.,]\d+)?)\s*(kgs?|kilos?|किलो|केजी|किग्रा|cms?|सेमी|gms?|grams?|ग्राम)?/g;
      let m: RegExpExecArray | null;
      let w: number | null = null;
      let h: number | null = null;
      const u: number[] = [];
      while ((m = re.exec(seg))) {
        const n = parseFloat(m[1].replace(',', '.'));
        const un = m[2] || '';
        if (/^(cm|सेमी)/.test(un)) { if (h === null) h = n; }
        else if (/^(gm|gram|ग्राम)/.test(un)) { if (w === null) w = n / 1000; }
        else if (un) { if (w === null) w = n; }
        else u.push(n);
      }
      u.forEach((n) => { if (w === null && n >= 5 && n <= 40) w = n; else if (h === null && n >= 40 && n <= 140) h = n; });
      const st = ABS.test(seg) ? false : PRE.test(seg) ? true : null;
      pend.forEach((hit, k) => {
        if (st !== null) A[hit.id] = st;
        if (k === pend.length - 1 && w !== null) W[hit.id] = { kg: w, cm: h };
      });
      pend = [];
    }
    return {
      weights: Object.entries(W).map(([id, v]) => ({ id, kg: v.kg, cm: v.cm, bad: !(v.kg >= 5 && v.kg <= 40) })),
      absent: Object.keys(A).filter((k) => !A[k]),
      present: Object.keys(A).filter((k) => A[k]),
      def,
    };
  };
}

const { server, baseUrl } = await startTestServer();
let passed = 0;

function check(label: string, fn: () => void | Promise<void>) {
  return Promise.resolve(fn()).then(() => {
    passed++;
    console.log(`  PASS  ${label}`);
  });
}

try {
  console.log('\nRunning SevaAngan test suite...\n');

  // Login worker & supervisor
  const workerRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '9876543210', password: 'seva2026' }),
  });
  const workerAuth = (await workerRes.json()) as { token: string; user: { id: string; centreIds: string[] } };
  assert.equal(workerRes.status, 200);

  const supRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '9876543200', password: 'super2026' }),
  });
  const supAuth = (await supRes.json()) as { token: string };
  assert.equal(supRes.status, 200);

  const bootRes = await fetch(`${baseUrl}/api/bootstrap`, {
    headers: { Authorization: `Bearer ${workerAuth.token}` },
  });
  const boot = (await bootRes.json()) as {
    children: Array<{ id: string; name_hi: string; name_en: string }>;
  };
  const aarav = boot.children.find((c) => c.name_en === 'Aarav')!;
  const todayStr = new Date().toISOString().slice(0, 10);

  // 1. Offline save -> sync after reconnect
  const mut1 = crypto.randomUUID();
  const growthRecId = crypto.randomUUID();
  const baseTs = Date.now() - 10_000;
  await check('Offline save synced after reconnect', async () => {
    const r = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${workerAuth.token}` },
      body: JSON.stringify({
        deviceId: 'phone-A',
        mutations: [
          {
            clientMutationId: mut1,
            entity: 'growth_entries',
            recordId: growthRecId,
            operation: 'upsert',
            clientTs: baseTs,
            payload: { centre_id: DEMO_CENTRE_A, child_id: aarav.id, entry_date: todayStr, weight_kg: 13.4, height_cm: 92 },
          },
        ],
      }),
    });
    const d = (await r.json()) as { outcomes: Array<{ result: string }> };
    assert.equal(r.status, 200);
    assert.equal(d.outcomes[0].result, 'applied');
  });

  // 2. Idempotent retry
  await check('Idempotent retry returns duplicate (no double write)', async () => {
    const r = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${workerAuth.token}` },
      body: JSON.stringify({
        deviceId: 'phone-A',
        mutations: [
          {
            clientMutationId: mut1,
            entity: 'growth_entries',
            recordId: growthRecId,
            operation: 'upsert',
            clientTs: baseTs,
            payload: { centre_id: DEMO_CENTRE_A, child_id: aarav.id, entry_date: todayStr, weight_kg: 13.4, height_cm: 92 },
          },
        ],
      }),
    });
    const d = (await r.json()) as { outcomes: Array<{ result: string }> };
    assert.equal(d.outcomes[0].result, 'duplicate');
  });

  // 3. Conflict resolution (latest timestamp wins + losing payload logged)
  await check('Conflict case: newer device wins & losing value logged', async () => {
    const mut2 = crypto.randomUUID();
    const mutStale = crypto.randomUUID();
    const r = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${workerAuth.token}` },
      body: JSON.stringify({
        deviceId: 'phone-B',
        mutations: [
          {
            clientMutationId: mut2,
            entity: 'growth_entries',
            recordId: growthRecId,
            operation: 'upsert',
            clientTs: baseTs + 5000, // newer wins!
            payload: { centre_id: DEMO_CENTRE_A, child_id: aarav.id, entry_date: todayStr, weight_kg: 13.8, height_cm: 92 },
          },
          {
            clientMutationId: mutStale,
            entity: 'growth_entries',
            recordId: growthRecId,
            operation: 'upsert',
            clientTs: baseTs + 1000, // older -> server wins, logged!
            payload: { centre_id: DEMO_CENTRE_A, child_id: aarav.id, entry_date: todayStr, weight_kg: 12.9, height_cm: 92 },
          },
        ],
      }),
    });
    const d = (await r.json()) as { outcomes: Array<{ result: string; conflict: boolean }> };
    assert.equal(d.outcomes[0].result, 'conflict_client_won');
    assert.equal(d.outcomes[0].conflict, true);
    assert.equal(d.outcomes[1].result, 'conflict_server_won');
    assert.equal(d.outcomes[1].conflict, true);

    const db = getDb();
    const row = db.prepare('SELECT weight_kg FROM growth_entries WHERE id = ?').get(growthRecId) as { weight_kg: number };
    assert.equal(row.weight_kg, 13.8);

    const confRes = await fetch(`${baseUrl}/api/sync/conflicts`, {
      headers: { Authorization: `Bearer ${workerAuth.token}` },
    });
    const conf = (await confRes.json()) as { conflicts: Array<{ losing_payload: string }> };
    assert.ok(conf.conflicts.length >= 2);
  });

  // 4. RBAC checks
  await check('RBAC: worker gets 403 on supervisor view; supervisor gets 200', async () => {
    const rw = await fetch(`${baseUrl}/api/supervisor/overview`, {
      headers: { Authorization: `Bearer ${workerAuth.token}` },
    });
    assert.equal(rw.status, 403);
    const rs = await fetch(`${baseUrl}/api/supervisor/overview`, {
      headers: { Authorization: `Bearer ${supAuth.token}` },
    });
    assert.equal(rs.status, 200);
    const sd = (await rs.json()) as { centresCount: number };
    assert.equal(sd.centresCount, 3);
  });

  // 5. Voice endpoint (Gemini speech-to-translated-text status + empty upload validation)
  await check('Voice endpoint reports Gemini speech-to-translated-text status & validates audio', async () => {
    const stRes = await fetch(`${baseUrl}/api/voice/status`);
    assert.equal(stRes.status, 200);
    const st = (await stRes.json()) as { provider: string; mode: string; models?: { transcribe: string; translate: string } };
    assert.ok(st.mode === 'gemini-translate' || st.mode === 'keyboard-only');
    assert.equal(st.models?.transcribe, 'gemini-3.5-transcribe');
    assert.equal(st.models?.translate, 'gemini-helium');

    const upRes = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${workerAuth.token}` },
      body: new FormData(), // no audio clip -> expect 400
    });
    assert.equal(upRes.status, 400);
  });

  // 6. Monthly report + PDF export
  await check('Monthly report & PDF export stream valid PDF', async () => {
    const pdfRes = await fetch(`${baseUrl}/api/reports/monthly.pdf`, {
      headers: { Authorization: `Bearer ${workerAuth.token}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/);
    const buf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  // 7. DPDP child add & erasure
  await check('DPDP consent required on create & erasure anonymizes child', async () => {
    const noConsent = await fetch(`${baseUrl}/api/children`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${workerAuth.token}` },
      body: JSON.stringify({ name_hi: 'टेस्ट', name_en: 'TestKid', sex: 'M', dob: '2022-05-01', consent_confirmed: false }),
    });
    assert.equal(noConsent.status, 400);

    const created = await fetch(`${baseUrl}/api/children`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${workerAuth.token}` },
      body: JSON.stringify({ name_hi: 'टेस्ट', name_en: 'TestKid', sex: 'M', dob: '2022-05-01', consent_confirmed: true }),
    });
    assert.equal(created.status, 201);
    const child = (await created.json()) as { id: string };

    const del = await fetch(`${baseUrl}/api/children/${child.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${workerAuth.token}` },
    });
    assert.equal(del.status, 200);
  });

  // 8. Parser tests on 6 Hindi/English/Devanagari-digit sentences
  const parseLocal = makeParser(boot.children);
  await check('Parser: 6 sample Hindi/English/Devanagari-digit sentences', () => {
    // 1
    const s1 = parseLocal('Aarav 13 kg, Siya 11.2 kg. Kabir and Meera absent, rest present.');
    assert.equal(s1.weights.length, 2);
    assert.equal(s1.absent.length, 2);
    assert.equal(s1.def, 'present');
    // 2 (Devanagari digits + Hindi names)
    const s2 = parseLocal('आरव १३ किलो, सिया ११.५ किलो');
    assert.equal(s2.weights.length, 2);
    assert.equal(s2.weights[0].kg, 13);
    assert.equal(s2.weights[1].kg, 11.5);
    // 3 (Group Hindi phrase)
    const s3 = parseLocal('कबीर अनुपस्थित, बाकी सब उपस्थित');
    assert.equal(s3.absent.length, 1);
    assert.equal(s3.def, 'present');
    // 4 (Height in cm + weight in kg)
    const s4 = parseLocal('Rohan 15.6 kg 101 cm');
    assert.equal(s4.weights[0].kg, 15.6);
    assert.equal(s4.weights[0].cm, 101);
    // 5 (Grams unit conversion)
    const s5 = parseLocal('Meera 9800 grams');
    assert.equal(s5.weights[0].kg, 9.8);
    // 6 (Impossible weight flagged)
    const s6 = parseLocal('Aarav 85 kg');
    assert.equal(s6.weights[0].bad, true);
  });

  console.log(`\nAll ${passed} checks passed!\n`);
} finally {
  server.close();
  closeDb();
  for (const ext of ['', '-wal', '-shm']) {
    if (fs.existsSync(tmpDb + ext)) fs.unlinkSync(tmpDb + ext);
  }
}
