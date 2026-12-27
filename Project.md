# SevaAngan (सेवा आँगन) — Project Overview

## Problem Statement
Anganwadi workers in India spend a large part of their day recording daily attendance, weighing and measuring children aged 3 to 6, logging home visits, running preschool activities, and compiling monthly registers. On low-end Android phones with weak or roaming 3G networks, dropped entries force workers to restart work or lose records.

**SevaAngan** is an offline-first, bilingual (Hindi / English) Progressive Web App (PWA) built for **LOOP Hackathon PS 5: Anganwadi Worker Workload and Support System** to cut repetitive register work and keep data safe even without internet.

## Users & Roles
- **Worker (`worker`)**: Assigned to a single Anganwadi centre (typically 10–40 children). Can mark attendance, enter weights and heights, record home visits with voice notes, log activities, use the `+` New Entry sheet, manage/edit/erase children with DPDP consent, view monthly reports, and export PDF reports.
- **Supervisor (`supervisor`)**: Assigned to multiple centres. Has read-only oversight across centres (weighing coverage, average attendance, underweight children, pending home visits, sync conflict logs) in addition to reporting views.

## Core Features
1. **Offline-First Storage & Sync**:
   - Plain-JavaScript mobile-first PWA (`max-width: 560px`) with a lightweight Service Worker (`public/sw.js`, cache `sevaangan-shell-v9`).
   - All changes are saved first to IndexedDB (`public/idb.js`) and queued in a local outbox.
   - When real network connectivity returns, queued mutations sync to `POST /api/sync` idempotently (`clientMutationId`).
   - Concurrent edits on multiple devices use **last-write-wins** (latest `clientTs` wins) with losing values preserved in `sync_log`.
2. **One-Tap Daily Workflows**:
   - **Attendance**: Per-child Present/Absent toggle plus Mark All Present.
   - **Weight & Height**: Quick-entry row mode (steppers `±0.1 kg`, `Same` shortcut) and one-by-one mode with live growth flag classification.
   - **Home Visits**: Suggested priority list (underweight/drop/absent) with voice-to-translated-text note recording (`→ हिं` / `→ EN`) and keyboard mic fallback.
   - **Activities**: Curated bilingual library (`config/activities.ts`) for *kahani*, *geet*, and *khel* with completion logging.
   - **Floating `+` New Entry Sheet**: Combined voice/text entry with local Hindi/English/Devanagari-digit parser (`parseLocal`), optional server AI fallback, checkbox preview before saving, **Add entry**, and **Save entry** actions.
3. **Speech-to-Translated-Text (Server-Side)**:
   - `POST /api/voice/transcribe` uses **Gemini** (`gemini-3.5-transcribe` + `gemini-helium`) to transcribe short audio clips and translate into the chosen target language (`hi` or `en`). Phone keyboard mic stays available offline as a fallback.
4. **AI Parsing & Q&A (Server-Side)**:
   - `POST /api/ai/parse-entry` and `POST /api/ai/ask` call **Gemini** (`gemini-helium`) or optional **Anthropic Claude** (`claude-3-5-sonnet-latest`) on the server with rate limiting so API keys never reach the browser.
5. **Monthly Report & PDF Export**:
   - Server-computed monthly metrics (`server/metrics.ts`) matching the on-screen summary, plus downloadable PDF via `pdfkit` (`server/pdf.ts`).
6. **Child Management & Privacy (DPDP Act)**:
   - Parent/guardian consent checkbox required when adding children.
   - Full online/offline **Add**, **Edit** (Hindi/English name, gender, DOB, guardian), and **Erase/Anonymize** support.
   - No face recognition, no photo storage, audit logging for sensitive actions, and RBAC isolation per centre.
   - Approximate WHO weight-for-age thresholds live in `config/who-weight-for-age.ts` and are marked **"verify against the official WHO table"**.
7. **Authentication**:
   - Optional Google Sign-In via **Firebase Authentication** (`POST /api/auth/firebase`), verifying Firebase ID tokens on the server with `firebase-admin`.
   - Phone + password login (`scrypt` salted hashes, server session tokens) for demo and local setup.
8. **Safe Demo Mode (`DEMO=1`)**:
   - No demo data is created unless `DEMO=1` (or `DEMO=true`) is explicitly set.
   - Seeds 10 demo children in Centre A (labeled `DEMO`) with 22 weekday attendance days and 2 weight entries each (plus Centres B & C for supervisor view).
   - Re-running seed never duplicates records or overwrites edits.
   - Dedicated `npm run reset-demo` command and UI button restore the original 10 children, refuse to run on real centres/databases, and bump `demo_reset_at` so connected phones clear stale offline data automatically.

## Quick Start (Windows PowerShell)
```powershell
npm install
$env:DEMO="1"; npm run seed
$env:DEMO="1"; npm run dev
```
Open `http://localhost:3000`. Demo logins:
- **Worker (Centre A — 10 DEMO children):** `9876543210` / `seva2026`
- **Supervisor (all 3 DEMO centres):** `9876543200` / `super2026`
- **Reset demo:** `$env:DEMO="1"; npm run reset-demo`

## Decisions Still Needed Before Real Deployment
- Production hosting & managed PostgreSQL migration (schema path included in `db/schema.postgres.sql`).
- Official WHO weight-for-age verification against current MoWCD / WHO tables.
- Final legal review of DPDP Act guardian consent wording and retention policy.
- Confirming speech-to-text / AI API budget and rate limits for district-scale rollout.
