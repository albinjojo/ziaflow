CREATE TABLE google_drive_vault (
  id TEXT PRIMARY KEY CHECK (id = 'primary'),
  root_folder_id TEXT NOT NULL,
  root_folder_name TEXT NOT NULL DEFAULT 'Zia Vault',
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE vault_files (
  path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  drive_file_id TEXT NOT NULL UNIQUE,
  content TEXT NOT NULL,
  checksum TEXT NOT NULL,
  drive_modified_time TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_vault_files_name ON vault_files (name);
CREATE INDEX idx_vault_files_updated_at ON vault_files (updated_at);
