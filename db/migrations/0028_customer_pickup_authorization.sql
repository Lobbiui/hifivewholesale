ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS pickup_allowed BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN organizations.pickup_allowed IS
  'Super Admin approval required before a wholesale buyer may select warehouse pickup.';
