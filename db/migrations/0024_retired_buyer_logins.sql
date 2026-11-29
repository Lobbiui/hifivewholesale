ALTER TABLE users
  ADD COLUMN IF NOT EXISTS retired_original_email TEXT;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS login_retired_at TIMESTAMPTZ;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS login_retired_by TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS users_retired_original_email_idx
  ON users (LOWER(retired_original_email))
  WHERE retired_original_email IS NOT NULL;
