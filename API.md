# SevaAngan API Reference

All protected routes expect:
```
Authorization: Bearer <token>
```

---

## Health & Authentication

### `GET /api/health`
Check live server reachability (used by real network status detector), demo mode, AI provider, and active voice mode.
```json
{ "ok": true, "serverTs": 1766770000000, "demoMode": true, "aiProvider": "gemini", "voiceMode": "gemini-translate" }
```

### `GET /api/auth/status`
Returns `{ "demoMode": true, "firebaseEnabled": true, "needsSetup": false, "aiProvider": "gemini" }`.

### `POST /api/auth/bootstrap`
First-run supervisor creation (only available when `DEMO=false` and DB has zero users). Locks itself automatically once claimed.

### `POST /api/auth/login`
Request:
```json
{ "phone": "9876543210", "password": "your-password" }
```
Response:
```json
{
  "token": "<bearer-token>",
  "expiresAt": 1767029200000,
  "user": { "id": "...", "name": "...", "phone": "9876543210", "role": "worker", "centreIds": ["..."] }
}
```

### `POST /api/auth/logout`
Revokes the active session token in SQLite.

---

## Offline-First Data & Sync

### `GET /api/bootstrap?centreId=<uuid>`
Fetches the centre's children, attendance, growth entries, home visits, 12-activity library, completed activity logs, approximate WHO limits, and sync conflict count for local IndexedDB caching.

### `POST /api/sync`
Idempotent, conflict-free batch sync (Latest Timestamp Wins). Safe to retry identical `clientMutationId` values.
Request:
```json
{
  "deviceId": "dev-abc",
  "mutations": [
    {
      "clientMutationId": "uuid-1",
      "entity": "growth_entries",
      "recordId": "uuid-rec",
      "operation": "upsert",
      "clientTs": 1766770000000,
      "payload": {
        "centre_id": "...",
        "child_id": "...",
        "entry_date": "2026-12-26",
        "weight_kg": 13.4,
        "height_cm": 92
      }
    }
  ]
}
```
Response:
```json
{
  "outcomes": [
    { "clientMutationId": "uuid-1", "entity": "growth_entries", "recordId": "uuid-rec", "result": "applied", "conflict": false }
  ],
  "serverTs": 1766770000500
}
```
Possible `result` values: `applied`, `duplicate`, `conflict_client_won`, `conflict_server_won`, `rejected`. Losing payloads are always stored in `sync_log`.

### `GET /api/sync/conflicts`
Returns the last 50 logged sync conflicts for the user's centres.

---

## Children & DPDP Act Erasure

### `POST /api/children`
Requires `consent_confirmed: true`. Rejects requests without guardian consent confirmation.

### `DELETE /api/children/:id?hard=false`
- Default (`hard=false`): anonymizes PII (`Deleted Record`), sets `deleted_at`, and records `dpdp_delete:anonymize` in `audit_log`.
- `hard=true`: permanently purges the child row and cascades attendance, growth, and visit rows, recorded as `dpdp_delete:hard` in `audit_log`.

---

## Voice Speech-to-Translated-Text (Gemini)

### `GET /api/voice/status`
Reports whether Gemini voice translation is configured and the active models (`gemini-3.5-transcribe` + `gemini-helium`).

### `POST /api/voice/transcribe` (rate-limited: 15/min)
`multipart/form-data` with fields: `audio` (file, max 5 MB), `lang` (`hi` or `en`), optional `targetLang` (`hi` or `en`), and optional `translate` (`true`/`false`, default `true`).
Response:
```json
{
  "text": "Aarav 13 kg",
  "originalText": "आरव 13 किलो",
  "translatedText": "Aarav 13 kg",
  "detectedLanguage": "Hindi",
  "targetLang": "en",
  "translated": true,
  "provider": "gemini-translate",
  "model": "gemini-3.5-transcribe + gemini-helium",
  "offlineCapable": false
}
```

---

## Server-Side AI Assistant (rate-limited: 20/min)

### `POST /api/ai/parse-entry`
Body: `{ "text": "आरव तेरह पॉइंट पाँच किलो", "centreId": "..." }`

### `POST /api/ai/ask`
Body: `{ "question": "आज किसे देखना है?", "lang": "hi", "centreId": "..." }`

---

## Reports & Supervisor

### `GET /api/reports/monthly?centreId=<uuid>&lang=hi|en`
Generates 30-day metrics and bilingual report text directly from SQLite.

### `GET /api/reports/monthly.pdf?centreId=<uuid>&manualHours=3`
Streams a downloadable A4 PDF generated server-side with `pdfkit`.

### `POST /api/reports/snapshot`
Saves a monthly snapshot into the `reports` table.

### `GET /api/supervisor/overview` *(supervisor role only — workers receive HTTP 403)*
Returns live multi-centre coverage, average attendance, underweight/severe counts, pending home visits, sync conflict totals, and children-at-risk across all assigned centres.

### `GET /api/audit-logs` *(supervisor role only)*
Returns the latest 60 audit log entries.
