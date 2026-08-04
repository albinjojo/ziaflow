PRAGMA foreign_keys = ON;

CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  category TEXT NOT NULL,
  note TEXT,
  spent_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE INDEX idx_expenses_spent_at ON expenses (spent_at);
CREATE INDEX idx_expenses_category_spent_at ON expenses (category, spent_at);

CREATE TABLE pending_actions (
  id TEXT PRIMARY KEY,
  action_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TEXT
) STRICT;

CREATE INDEX idx_pending_actions_status_expires
  ON pending_actions (status, expires_at);

CREATE TABLE activity_log (
  id TEXT PRIMARY KEY,
  command_text TEXT,
  action_type TEXT NOT NULL,
  status TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE INDEX idx_activity_log_created_at ON activity_log (created_at);
