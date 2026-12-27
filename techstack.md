# SevaAngan — Tech Stack

SevaAngan keeps the phone-side bundle tiny and fast for low-end 3G Android devices while moving AI, speech translation, authentication verification, reports, and database storage cleanly to the server.

## Frontend (Plain-JS PWA)
- **HTML / CSS / Vanilla JavaScript**: Zero frontend framework runtime in `public/` (`index.html`, `public/style.css`, `public/app.js`) for fast load times on low-end phones.
- **Offline Storage**: Browser **IndexedDB** (`public/idb.js`) storing centre state cache and pending mutation outbox.
- **Offline Shell & Installability**: **Service Worker** (`public/sw.js`, cache `sevaangan-shell-v9`) + **Web App Manifest** (`public/manifest.json`) with maskable icons.
- **Firebase Client Auth**: Zero-build CDN ESM (`firebasejs/11.4.0` in `public/firebase-auth.js`) for Google Sign-In.
- **Local Rule Parser**: Lightweight Hindi / English / Devanagari-digit parser in `public/app.js` that works completely offline.

## Backend
- **Runtime**: Node.js (TypeScript via `tsx` in dev, bundled via `esbuild` to `server.mjs` for production).
- **Web Framework**: **Express 4** (`express` `^4.21.2`).
- **Validation**: **Zod** (`zod` `^4.6.7`) for strict request schema validation.
- **File Uploads**: **Multer** (`multer` `^2.5.0`) in-memory upload handling for short audio clips (max 5 MB).
- **Rate Limiting**: **express-rate-limit** (`^8.7.6`) protecting auth, AI, and voice endpoints.
- **PDF Generation**: **PDFKit** (`pdfkit` `^0.21.0`) for downloadable monthly reports.
- **Environment Config**: **dotenv** (`^17.2.3`).

## Database & Data Layer
- **Local / Dev Database**: Built-in **`node:sqlite`** (`DatabaseSync`) with WAL mode, foreign keys, busy timeout, and ordered SQL migrations (`db/migrations/`).
- **Sync Strategy**: Custom idempotent last-write-wins sync engine (`server/sync.ts`) with full conflict logging (`sync_log`) and demo reset epoch tracking (`app_meta`).
- **Production Migration Path**: PostgreSQL schema reference included at `db/schema.postgres.sql`.

## Authentication & Security
- **Firebase Admin SDK** (`firebase-admin` `^14.7.0`): Server-side ID token verification (`verifyIdToken`) with no private keys sent to the browser.
- **Local Password Hashing**: Built-in Node.js `crypto.scryptSync` with per-user salts and server-side session tokens in SQLite (`sessions`).
- **Role-Based Access Control (RBAC)**: Strict `worker` (own centre only) and `supervisor` (assigned centres) checks on every protected route.
- **Audit Logging**: All logins, child creates/edits/erasures, sync operations, and demo resets logged in `audit_log`.
- **Firestore Security Rules**: Default-deny (`allow read, write: if false;`) in `firestore.rules` because application records live in SQLite.

## AI & Speech Services (Server-Side Only)
- **SDK**: **`@google/genai`** (`^2.4.0`).
- **Speech-to-Translated-Text** (`server/voice.ts`):
  - Transcription: **`gemini-3.5-transcribe`**
  - Language detection & translation (`hi` / `en`): **`gemini-helium`**
- **Smart Entry Parsing & Q&A** (`server/ai.ts`):
  - Default: **`gemini-helium`** (via `GEMINI_API_KEY`)
  - Optional fallback provider: **Anthropic Claude** (`claude-3-5-sonnet-latest`, via `ANTHROPIC_API_KEY` + `AI_PROVIDER=anthropic`)
- **Offline Fallback**: Phone keyboard mic + local rule parser (`parseLocal`).

## Build & Tooling
- **TypeScript** (`^7.0.2`) + `tsc --noEmit` linting.
- **Vite** (`^8.3.0`) + **Tailwind CSS v4** (`@tailwindcss/vite` `^4.3.3`) for the workspace shell build.
- **esbuild** (`^0.25.0`) for server bundling.
- **Automated Verification**: `scripts/test.ts` (run with `npm test` via `tsx`) using Node's built-in `node:assert/strict`.
