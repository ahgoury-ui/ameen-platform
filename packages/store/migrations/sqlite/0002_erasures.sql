-- phase: expand
-- Tenants whose data is being erased, or was, until one is made again under the same id.
CREATE TABLE erasures (
  id TEXT PRIMARY KEY,
  mark TEXT NOT NULL
) STRICT, WITHOUT ROWID;
