CREATE TABLE google_connections (
  id TEXT PRIMARY KEY CHECK (id = 'primary'),
  refresh_token_ciphertext TEXT NOT NULL,
  refresh_token_iv TEXT NOT NULL,
  scope TEXT NOT NULL,
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
