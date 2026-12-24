-- phase: expand
-- Times are milliseconds since 1970. JSON is canonical text. "fields" is the search index written by src/front/fields.ts.

CREATE TABLE kv (
  tenant_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  version INTEGER NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (tenant_id, namespace, key)
) STRICT, WITHOUT ROWID;
-- For the sweep, which looks across tenants.
CREATE INDEX kv_expiring ON kv (expires_at, tenant_id, namespace, key) WHERE expires_at IS NOT NULL;

CREATE TABLE documents (
  tenant_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  value TEXT NOT NULL,
  fields TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, collection, id)
) STRICT;

CREATE TABLE event_streams (
  tenant_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  last_sequence INTEGER NOT NULL,
  first_retained INTEGER NOT NULL,
  -- The value of change_position after the last append.
  position INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, stream)
) STRICT, WITHOUT ROWID;
-- For the search for changes, which looks across tenants.
CREATE INDEX event_streams_changed ON event_streams (position, stream, tenant_id);

-- Counts appends. The file has one writer at a time, so a higher number was committed later.
CREATE TABLE change_position (value INTEGER NOT NULL) STRICT;
INSERT INTO change_position (value) VALUES (0);

CREATE TABLE events (
  tenant_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, stream, sequence)
) STRICT;

CREATE TABLE jobs (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  queue TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'leased', 'done', 'failed')),
  attempts INTEGER NOT NULL,
  max_attempts INTEGER,
  run_at INTEGER,
  -- When it can next be taken: its start while queued, the end of the lease while leased.
  available_at INTEGER NOT NULL,
  dedupe_key TEXT,
  lease_token TEXT,
  leased_by TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, id)
) STRICT;
CREATE UNIQUE INDEX jobs_dedupe ON jobs (tenant_id, queue, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'leased');
CREATE INDEX jobs_due ON jobs (tenant_id, queue, available_at, id) WHERE status IN ('queued', 'leased');
-- For workers that serve every tenant.
CREATE INDEX jobs_due_any ON jobs (queue, available_at, tenant_id, id) WHERE status IN ('queued', 'leased');

CREATE TABLE vector_collections (
  tenant_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  dimension INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, collection)
) STRICT, WITHOUT ROWID;

CREATE TABLE vectors (
  tenant_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  -- Unit length, 32-bit little-endian floats.
  embedding BLOB NOT NULL,
  metadata TEXT NOT NULL,
  fields TEXT NOT NULL,
  PRIMARY KEY (tenant_id, collection, id)
) STRICT;

CREATE TABLE blobs (
  tenant_id TEXT NOT NULL,
  key TEXT NOT NULL,
  size INTEGER NOT NULL,
  digest TEXT NOT NULL,
  content_type TEXT,
  created_at INTEGER NOT NULL,
  -- Null for an empty blob: Node's driver binds an empty array as null.
  bytes BLOB,
  PRIMARY KEY (tenant_id, key)
) STRICT;

-- Platform level: no tenant data, reached only through the platform port.
CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  version INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE directory (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  owner TEXT NOT NULL,
  PRIMARY KEY (kind, key)
) STRICT, WITHOUT ROWID;
