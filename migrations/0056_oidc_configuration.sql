CREATE TABLE IF NOT EXISTS oidc_configuration (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 1,
  configuration BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);
