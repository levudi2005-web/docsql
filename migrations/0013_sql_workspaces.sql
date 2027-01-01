-- Isolated SQLite workspaces are stored in SQLite-backed Durable Objects.
-- D1 contains only ownership metadata, saved SQL text and bounded history.
CREATE TABLE sql_workspaces (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id  TEXT NOT NULL UNIQUE REFERENCES projects (id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (LENGTH(TRIM(name)) BETWEEN 1 AND 120),
  engine      TEXT NOT NULL DEFAULT 'sqlite' CHECK (engine = 'sqlite'),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (id, owner_id)
);

CREATE INDEX idx_sql_workspaces_owner ON sql_workspaces (owner_id, updated_at DESC);

CREATE TRIGGER trg_sql_workspace_limit
BEFORE INSERT ON sql_workspaces
WHEN (SELECT COUNT(*) FROM sql_workspaces WHERE owner_id = NEW.owner_id) >= 10
BEGIN
  SELECT RAISE(ABORT, 'sql_workspace_limit_reached');
END;

CREATE TABLE sql_saved_queries (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       TEXT NOT NULL COLLATE NOCASE CHECK (LENGTH(TRIM(title)) BETWEEN 1 AND 120),
  sql_text    TEXT NOT NULL CHECK (LENGTH(sql_text) BETWEEN 1 AND 16384),
  engine      TEXT NOT NULL DEFAULT 'sqlite' CHECK (engine = 'sqlite'),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (owner_id, title)
);

CREATE INDEX idx_sql_saved_queries_owner ON sql_saved_queries (owner_id, updated_at DESC);

CREATE TRIGGER trg_sql_saved_query_limit
BEFORE INSERT ON sql_saved_queries
WHEN (SELECT COUNT(*) FROM sql_saved_queries WHERE owner_id = NEW.owner_id) >= 100
BEGIN
  SELECT RAISE(ABORT, 'saved_query_limit_reached');
END;

CREATE TABLE sql_query_history (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  owner_id         TEXT NOT NULL,
  sql_text         TEXT NOT NULL CHECK (LENGTH(sql_text) BETWEEN 1 AND 16384),
  status           TEXT NOT NULL CHECK (status IN ('success', 'error')),
  duration_ms      INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  row_count        INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  truncated        INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  error_message    TEXT CHECK (error_message IS NULL OR LENGTH(error_message) <= 300),
  executed_at      INTEGER NOT NULL,
  FOREIGN KEY (workspace_id, owner_id) REFERENCES sql_workspaces (id, owner_id) ON DELETE CASCADE
);

CREATE INDEX idx_sql_query_history_workspace ON sql_query_history (workspace_id, owner_id, executed_at DESC);
