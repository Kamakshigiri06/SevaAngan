-- Migration 003: WHO weight-for-age approximate anchors
-- WARNING: Verify against the official WHO Child Growth Standards table before real use.

INSERT OR IGNORE INTO who_reference (sex, age_months, sd3, sd2, median, source_note) VALUES
  ('M', 36, 10.0, 11.3, 14.3, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('M', 48, 11.2, 12.7, 16.3, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('M', 60, 12.4, 14.1, 18.3, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('F', 36,  9.6, 10.8, 13.9, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('F', 48, 10.8, 12.3, 16.1, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('F', 60, 11.8, 13.7, 18.2, 'APPROXIMATE — verify against the official WHO table before real use');
