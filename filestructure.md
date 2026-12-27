# SevaAngan — File Structure

Below is the actual repository layout (generated/local folders such as `node_modules/`, `dist/`, `data/`, `.env`, `server.mjs`, and `*.zip` are excluded via `.gitignore`).

```text
sevaangan/
├── .env.example                 # Environment variable template (no real secrets)
├── .gitignore                   # Excludes node_modules, dist, data, *.sqlite*, .env, *.zip
├── API.md                       # API endpoint reference with request/response examples
├── Project.md                   # High-level project overview and quick start
├── README.md                    # Setup and usage guide
├── filestructure.md             # This file
├── report.md                    # Implementation status, verification results & open items
├── techstack.md                 # Technology stack and architecture choices
├── package.json                 # Scripts (dev, build, start, seed, reset-demo, test, lint)
├── bun.lock                     # Lockfile
├── tsconfig.json                # TypeScript configuration
├── vite.config.ts               # Vite build configuration
├── index.html                   # App HTML entry point
├── metadata.json                # App metadata and capabilities
├── firebase-applet-config.json  # Public Firebase web client configuration
├── firestore.rules              # Default-deny Firestore rules (data stored in SQLite)
├── server.ts                    # Express server entry point, API routes, RBAC & static PWA
│
├── config/
│   ├── activities.ts            # Bilingual preschool activity library (kahani, geet, khel)
│   └── who-weight-for-age.ts    # Approximate WHO weight-for-age thresholds (verify officially)
│
├── db/
│   ├── schema.sql               # Current SQLite schema reference
│   ├── schema.postgres.sql      # PostgreSQL migration path schema
│   ├── queries.sql              # Useful SQL inspection queries
│   └── migrations/
│       ├── 001_initial.sql      # Core tables (centres, users, children, attendance, growth, visits, sync_log, audit_log, app_meta)
│       ├── 002_indexes.sql      # Performance indexes
│       ├── 003_who_reference.sql # WHO threshold reference table
│       └── 004_firebase_auth.sql # firebase_uid & email columns + unique partial indexes
│
├── public/                      # Zero-framework plain JS offline-first PWA
│   ├── app.js                   # Main frontend logic, tabs, parser, offline CRUD, voice notes, + New Entry sheet
│   ├── idb.js                   # Lightweight IndexedDB state cache & sync outbox
│   ├── firebase-auth.js         # Zero-build CDN ESM Firebase Auth client wrapper
│   ├── style.css                # Mobile-first responsive CSS (dark/light theme)
│   ├── sw.js                    # Service worker (shell cache sevaangan-shell-v9)
│   ├── manifest.json            # PWA install manifest
│   ├── icon.svg                 # App vector icon
│   ├── apple-touch-icon.png     # iOS home screen icon
│   ├── pwa-192x192.png          # PWA icon (192x192)
│   ├── pwa-512x512.png          # PWA icon (512x512)
│   └── pwa-maskable-512x512.png # Maskable PWA icon (512x512)
│
├── server/
│   ├── ai.ts                    # Server-side Gemini / optional Claude entry parsing & Q&A
│   ├── auth.ts                  # scrypt password hashing, session tokens & RBAC helpers
│   ├── db.ts                    # node:sqlite connection, ordered migrations & audit logger
│   ├── firebase.ts              # firebase-admin ID token verification
│   ├── metrics.ts               # Monthly report calculations & reportText formatting
│   ├── pdf.ts                   # PDFKit monthly report exporter
│   ├── seed.ts                  # DEMO=1 seed logic, idempotency, real-centre reset guard & demo_reset_at
│   ├── sync.ts                  # Idempotent offline sync engine (children, attendance, growth, visits, activities)
│   └── voice.ts                 # Gemini speech-to-translated-text (gemini-3.5-transcribe + gemini-helium)
│
├── scripts/
│   ├── seed.ts                  # CLI script: npm run seed (requires DEMO=1/true)
│   ├── reset-demo.ts            # CLI script: npm run reset-demo (requires DEMO=1/true, refuses real centres)
│   └── test.ts                  # Automated test suite (offline sync, idempotency, conflict, RBAC, voice, PDF, DPDP, parser)
│
└── src/                         # Minimal template wrapper files
    ├── App.tsx
    ├── index.css
    └── main.tsx
```

## Key Data & Runtime Paths (Excluded from Git)
- `data/sevaangan.sqlite` (plus `-wal` and `-shm` files): Local SQLite database created automatically on startup.
- `.env`: Local secrets (never committed). Copy `.env.example` to configure locally.
- `dist/` and `server.mjs`: Generated production build outputs (`npm run build`).
