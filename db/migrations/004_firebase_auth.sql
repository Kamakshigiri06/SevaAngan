-- Migration 004: Link SevaAngan users with Firebase Authentication UIDs and verified emails.
-- SQLite does not support ADD COLUMN ... UNIQUE directly, so unique partial indexes enforce uniqueness.

ALTER TABLE users ADD COLUMN firebase_uid TEXT;
ALTER TABLE users ADD COLUMN email TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid
  ON users(firebase_uid)
  WHERE firebase_uid IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
  ON users(email)
  WHERE email IS NOT NULL;
