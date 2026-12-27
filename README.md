# SevaAngan (सेवा आँगन)

An offline-first, bilingual (**Hindi / English**) Anganwadi worker workload & support PWA built for **Devpost ForgeHack 2026 (December edition)**.

- **Frontend:** Plain HTML, CSS, and JavaScript (no heavy framework — tiny payload for low-end Android phones on 3G).
- **Offline Storage:** Service Worker (`public/sw.js`) + IndexedDB (`public/idb.js`) with an outbox sync queue.
- **Backend:** Node.js + Express + SQLite (`node:sqlite` built into Node 22+, with a PostgreSQL migration schema in `db/schema.postgres.sql`).
- **Voice Input:** Server-side **Gemini speech-to-translated-text** (`gemini-3.5-transcribe` + `gemini-helium`) supporting spoken input in any language translated to Hindi or English, with phone keyboard mic as offline fallback.
- **AI Assistant:** Strictly server-side (`server/ai.ts`) with rate limiting — API keys never reach the browser.
- **Reports:** Auto-generated monthly report from SQLite + copy text + **real PDF export** (`pdfkit`).

---

## 1. Tech Stack Overview (Simple Comparison)

| Option | What it is | Cost | Difficulty | Offline / 3G | Risks |
|---|---|---|---|---|---|
| **A. Plain JS PWA + Node/Express + SQLite *(Chosen)*** | One small server, one database file, zero frontend framework | Free (local) / ~$5–7/mo VPS | **Easy** | **Excellent** (tiny bundle + IndexedDB + SW) | Single-file DB needs backup & WAL mode |
| B. React/Next.js + FastAPI + PostgreSQL | Separate JS frontend + Python backend + hosted DB | Free tier / ~$10+/mo | Medium | Good (larger JS bundle) | Two languages & heavier cold starts |
| C. Supabase / Firebase managed BaaS | Cloud DB + Auth SDK directly in browser | Free tier, scales with usage | Easy–Medium | Good (vendor SDK size) | Vendor lock-in & stricter offline conflict customization |

---

## 2. Folder Structure

```
sevaangan/
├── index.html                    # Plain-HTML mobile-first PWA shell (no framework)
├── public/
│   ├── app.js                    # Plain JavaScript app logic, parser, sync, voice
│   ├── style.css                 # Lightweight teal/saffron stylesheet (light + dark)
│   ├── idb.js                    # IndexedDB cache & offline mutation outbox
│   ├── sw.js                     # Service Worker (shell + Devanagari font cache)
│   ├── manifest.json             # PWA manifest (standalone, separate maskable icon)
│   ├── icon.svg                  # App SVG icon
│   └── pwa-*.png                 # 192px, 512px, maskable-512px, 180px iOS icons
├── server.ts                     # Express server (auth, sync, PDF, AI, voice, RBAC)
├── server/
│   ├── db.ts                     # SQLite manager, migrations, audit logger
│   ├── auth.ts                   # scrypt password hashing, Bearer sessions, RBAC
│   ├── seed.ts                   # Demo seed behind DEMO flag
│   ├── sync.ts                   # Idempotent LWW conflict-free sync engine
│   ├── metrics.ts                # Live SQLite monthly report & risk calculations
│   ├── pdf.ts                    # PDFKit monthly report exporter
│   ├── voice.ts                  # Gemini speech-to-translated-text pipeline
│   ├── ai.ts                     # Server-side AI routes (rate-limited)
│   └── firebase.ts               # Server-side Firebase ID token verification
├── config/
│   ├── who-weight-for-age.ts     # SINGLE config for WHO limits (APPROXIMATE!)
│   └── activities.ts             # 12 bilingual stories, songs & games
├── db/
│   ├── schema.sql                # Combined runnable SQLite schema
│   ├── schema.postgres.sql       # PostgreSQL upgrade schema + RLS policy example
│   ├── queries.sql               # 5 example analytical SQL queries
│   └── migrations/               # Ordered SQLite migrations (001–004)
├── scripts/
│   ├── seed.ts                   # Standalone demo seed CLI
│   └── test.ts                   # Automated test suite (npm test)
├── API.md                        # Endpoint reference with example JSON
└── README.md                     # This guide
```

---

## 3. Setup & Run Commands (For Non-Coders)

Copy and paste each command one at a time in your terminal:

```bash
# 1. Install Node.js packages
npm install

# 2. Copy the example settings file
cp .env.example .env

# 3. Start the server (auto-creates SQLite DB, runs migrations, seeds DEMO data if DEMO=true)
npm run dev
```

Open **http://localhost:3000** in your browser.

### Demo Logins *(only available when `DEMO=true`)*
- **Worker (Rampur Centre A):** Phone `9876543210` · Password `seva2026`
- **Supervisor (Centres A, B, C):** Phone `9876543200` · Password `super2026`

Set `DEMO=false` in `.env` for production — zero demo data will be created, and the app displays a first-run Supervisor setup form.

### Run Automated Tests
```bash
npm test
```
Verifies offline save, sync after reconnect, idempotent retry, conflict resolution (losing value saved in `sync_log`), worker vs supervisor RBAC, Gemini voice status & audio validation, PDF generation, DPDP child erasure, and 6 Hindi/English/Devanagari-digit parser sentences.

### Production Build & Start
```bash
npm run build
npm start
```

---

## 4. Speech-to-Translated-Text (Gemini)

Audio clips recorded in the **Assistant** sheet or the **Home Visit note** field are sent to `POST /api/voice/transcribe` where the server runs:
1. **`gemini-3.5-transcribe`** (`v1beta`) to transcribe speech verbatim in its spoken language.
2. **`gemini-helium`** to detect the spoken language and translate cleanly into the selected target language (`→ हिं` or `→ EN`), preserving names, weights, heights, and attendance words.

When offline, workers can use their phone keyboard microphone directly inside any text box.

---

## 5. Database Entity Diagram

```mermaid
erDiagram
  centres ||--o{ user_centres : assigns
  users ||--o{ user_centres : accesses
  centres ||--o{ children : registers
  children ||--o{ attendance : tracks
  children ||--o{ growth_entries : weighs
  children ||--o{ home_visits : visits
  centres ||--o{ activity_logs : logs
  activities ||--o{ activity_logs : defines
  centres ||--o{ reports : snapshots
  users ||--o{ sync_log : syncs
  users ||--o{ audit_log : audits
```

- **centres:** Anganwadi centres (name Hindi/English, code, block, district, state).
- **users / user_centres:** Workers (`1` centre) & Supervisors (many centres), `scrypt` password hashes.
- **children:** Bilingual name, sex (`M`/`F`), DOB, optional guardian name, DPDP consent timestamp. **No face images or biometrics.**
- **attendance:** One row per child per date (`present` 0/1), UUID, soft delete.
- **growth_entries:** Weight `CHECK (5..40 kg)`, height `CHECK (40..140 cm)`, server-computed status (`ok`/`watch`/`under`/`severe`).
- **home_visits:** Reason (`ab`, `wt`, `mo`, `vx`), bilingual note, timestamp.
- **activities / activity_logs:** 12 bilingual stories, songs & games + completion log per centre/date.
- **who_reference:** Approximate weight-for-age limits (`-3SD`, `-2SD`, `median`) — **verify against the official WHO table before real use**.
- **reports:** Saved monthly report snapshots.
- **sync_log:** Every mutation with unique `client_mutation_id` (idempotent retries) and `losing_payload` (no silent conflict loss).
- **audit_log:** Immutable trail of logins, reads, writes, syncs, PDF exports, AI calls, and DPDP deletions.

### Backup & Restore (SQLite)
```bash
# Backup (safe even while running)
cp data/sevaangan.sqlite data/backup-$(date +%F).sqlite

# Restore (stop server first)
cp data/backup-2026-12-26.sqlite data/sevaangan.sqlite
```

---

## 6. Privacy & India's DPDP Act, 2023

- **Data minimization:** Collects only name, sex, DOB, weight, optional height, attendance, and visit notes. **No face recognition, photos, or biometrics.**
- **Consent required:** Under the **Digital Personal Data Protection Act, 2023 (Section 9)**, verifiable consent of a **parent or lawful guardian** is mandatory before processing a child's personal data. The app enforces a consent checkbox when adding a child (`POST /api/children`).
- **Right to Erasure:** `DELETE /api/children/:id` anonymizes the child's PII (`?hard=true` permanently purges all linked rows) and writes an entry to `audit_log`.
- **Encryption & HTTPS:** Serve over HTTPS in production, store SQLite on an encrypted volume (or migrate to encrypted PostgreSQL using `db/schema.postgres.sql`).
- **WHO Limits Warning:** The values in `config/who-weight-for-age.ts` and `db/migrations/003_who_reference.sql` are **approximate**. Verify them against the official WHO Child Growth Standards table before real field use.

---

## 7. Real Decisions Still Needed From Your Team

1. **Hosting & Domain:** Choose a low-cost HTTPS host (e.g., Railway, Render, Fly.io, or a State/NIC server inside India for data residency).
2. **Official WHO Table:** Replace the approximate anchors in `config/who-weight-for-age.ts` with official WHO month-by-month weight-for-age LMS/SD tables (0–60 months).
3. **Speech-to-Text Provider Cost & Offline Option:** Gemini handles speech-to-translated-text online; decide whether to add an on-device offline recognizer later for zero-network villages.
4. **DPDP Consent Text & Data Controller:** Draft the official Hindi/English guardian consent form naming the Data Fiduciary (ICDS/WCD department or NGO partner), retention period, and grievance officer contact.
5. **Devanagari PDF Font:** Add `NotoSansDevanagari-Regular.ttf` to `server/pdf.ts` if you need Hindi Devanagari script rendered inside downloaded PDFs (currently PDF uses English labels; copy Hindi text directly from the app).
6. **Database Upgrade:** Move from local SQLite to managed encrypted PostgreSQL (`db/schema.postgres.sql`) before deploying across multiple districts.
