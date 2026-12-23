-- phase: expand
-- Runs as the owner role with search_path = ameen. Times are milliseconds since 1970. JSON is
-- canonical text, because jsonb changes numbers and refuses some strings; "fields" is the search
-- index written by src/front/fields.ts. COLLATE "C" sorts by code point, as the other adapters do.

CREATE TABLE kv (
  tenant_id text COLLATE "C" NOT NULL,
  namespace text COLLATE "C" NOT NULL,
  key text COLLATE "C" NOT NULL,
  value text NOT NULL,
  version bigint NOT NULL,
  expires_at bigint,
  PRIMARY KEY (tenant_id, namespace, key)
);

CREATE TABLE documents (
  tenant_id text COLLATE "C" NOT NULL,
  collection text COLLATE "C" NOT NULL,
  id text COLLATE "C" NOT NULL,
  value text NOT NULL,
  fields jsonb NOT NULL,
  version bigint NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (tenant_id, collection, id)
);

CREATE TABLE event_streams (
  tenant_id text COLLATE "C" NOT NULL,
  stream text COLLATE "C" NOT NULL,
  last_sequence bigint NOT NULL,
  first_retained bigint NOT NULL,
  appended_at bigint NOT NULL,
  PRIMARY KEY (tenant_id, stream)
);
-- For the change poll, which looks across tenants.
CREATE INDEX event_streams_appended ON event_streams (appended_at, tenant_id);

CREATE TABLE events (
  tenant_id text COLLATE "C" NOT NULL,
  stream text COLLATE "C" NOT NULL,
  sequence bigint NOT NULL,
  type text NOT NULL,
  data text NOT NULL,
  recorded_at bigint NOT NULL,
  PRIMARY KEY (tenant_id, stream, sequence)
);

CREATE TABLE jobs (
  tenant_id text COLLATE "C" NOT NULL,
  id text COLLATE "C" NOT NULL,
  queue text COLLATE "C" NOT NULL,
  payload text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'leased', 'done', 'failed')),
  attempts bigint NOT NULL,
  max_attempts bigint,
  run_at bigint,
  -- When it can next be taken: its start while queued, the end of the lease while leased.
  available_at bigint NOT NULL,
  dedupe_key text COLLATE "C",
  lease_token text,
  leased_by text,
  last_error text,
  created_at bigint NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX jobs_dedupe ON jobs (tenant_id, queue, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'leased');
CREATE INDEX jobs_due ON jobs (tenant_id, queue, available_at, id) WHERE status IN ('queued', 'leased');
-- For workers that serve every tenant.
CREATE INDEX jobs_due_any ON jobs (queue, available_at, tenant_id, id) WHERE status IN ('queued', 'leased');

CREATE TABLE vector_collections (
  tenant_id text COLLATE "C" NOT NULL,
  collection text COLLATE "C" NOT NULL,
  dimension integer NOT NULL,
  PRIMARY KEY (tenant_id, collection)
);

CREATE TABLE vectors (
  tenant_id text COLLATE "C" NOT NULL,
  collection text COLLATE "C" NOT NULL,
  id text COLLATE "C" NOT NULL,
  -- Unit length. A plain array, so that the schema does not depend on the pgvector extension.
  embedding real[] NOT NULL,
  metadata text NOT NULL,
  fields jsonb NOT NULL,
  PRIMARY KEY (tenant_id, collection, id)
);

CREATE TABLE blobs (
  tenant_id text COLLATE "C" NOT NULL,
  key text COLLATE "C" NOT NULL,
  size bigint NOT NULL,
  digest text NOT NULL,
  content_type text,
  created_at bigint NOT NULL,
  bytes bytea NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

-- Platform level: no tenant data, reached only through the platform port.
CREATE TABLE tenants (
  id text COLLATE "C" PRIMARY KEY,
  value text NOT NULL,
  version bigint NOT NULL
);

CREATE TABLE directory (
  kind text COLLATE "C" NOT NULL,
  key text COLLATE "C" NOT NULL,
  owner text NOT NULL,
  PRIMARY KEY (kind, key)
);

-- Row-level security. The adapter sets app.tenant_id for one transaction at a time. NULLIF: once
-- used, the setting reads as '' in later transactions of the same connection, which is no tenant.
-- FORCE: the policies bind the owner of the tables too.
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['kv', 'documents', 'event_streams', 'events', 'jobs', 'vector_collections', 'vectors', 'blobs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      name);
  END LOOP;
  FOREACH name IN ARRAY ARRAY['tenants', 'directory'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY platform_only ON %I USING (current_setting(''app.platform'', true) = ''on'') WITH CHECK (current_setting(''app.platform'', true) = ''on'')', name);
  END LOOP;
END $$;

-- The two reads that cross tenants. The application role has no way around row-level security;
-- these functions run as the owner, and the policies below let the owner through only while one of
-- them is running (a role that is no superuser cannot attach these settings to the function itself,
-- so the body sets and clears them; an error in between undoes the transaction). They return
-- identifiers, never payloads, and refuse to run for a tenant.
CREATE POLICY job_dispatch ON jobs TO CURRENT_USER
  USING (current_setting('app.job_dispatch', true) = 'on') WITH CHECK (current_setting('app.job_dispatch', true) = 'on');
CREATE POLICY change_poll ON event_streams FOR SELECT TO CURRENT_USER
  USING (current_setting('app.change_poll', true) = 'on');

CREATE FUNCTION lease_jobs(p_queues text[], p_tokens text[], p_worker text, p_lease_ms bigint, p_now bigint)
RETURNS TABLE (leased_tenant text, leased_job text, leased_queue text, leased_token text, leased_until bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ameen, pg_temp AS $$
DECLARE
  due record;
  taken integer := 0;
  seen boolean;
BEGIN
  IF current_setting('app.platform', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'lease_jobs is a platform operation' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.job_dispatch', 'on', true);
  WHILE taken < cardinality(p_tokens) LOOP
    seen := false;
    FOR due IN
      SELECT j.tenant_id, j.id, j.queue, j.attempts, j.max_attempts FROM jobs j
      WHERE j.queue = ANY (p_queues) AND j.status IN ('queued', 'leased') AND j.available_at <= p_now
      ORDER BY j.available_at, j.id LIMIT cardinality(p_tokens) - taken FOR UPDATE SKIP LOCKED
    LOOP
      seen := true;
      IF due.attempts >= due.max_attempts THEN
        UPDATE jobs j SET status = 'failed', lease_token = NULL WHERE j.tenant_id = due.tenant_id AND j.id = due.id;
      ELSE
        taken := taken + 1;
        UPDATE jobs j SET status = 'leased', lease_token = p_tokens[taken], leased_by = p_worker, attempts = j.attempts + 1, available_at = p_now + p_lease_ms
        WHERE j.tenant_id = due.tenant_id AND j.id = due.id;
        RETURN QUERY SELECT due.tenant_id, due.id, due.queue, p_tokens[taken], p_now + p_lease_ms;
      END IF;
    END LOOP;
    EXIT WHEN NOT seen;
  END LOOP;
  PERFORM set_config('app.job_dispatch', '', true);
END $$;

CREATE FUNCTION changed_streams(p_since bigint)
RETURNS TABLE (changed_tenant text, changed_stream text, changed_sequence bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ameen, pg_temp AS $$
BEGIN
  IF current_setting('app.platform', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'changed_streams is a platform operation' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.change_poll', 'on', true);
  RETURN QUERY SELECT s.tenant_id, s.stream, s.last_sequence FROM event_streams s WHERE s.appended_at >= p_since;
  PERFORM set_config('app.change_poll', '', true);
END $$;

-- What the application role may do. No TRUNCATE, which would ignore row-level security, and no
-- UPDATE of events, which are append-only.
GRANT USAGE ON SCHEMA ameen TO ameen_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON kv, documents, event_streams, jobs, vector_collections, vectors, blobs, tenants, directory TO ameen_app;
GRANT SELECT, INSERT, DELETE ON events TO ameen_app;
GRANT SELECT ON schema_migrations TO ameen_app;
GRANT EXECUTE ON FUNCTION lease_jobs(text[], text[], text, bigint, bigint), changed_streams(bigint) TO ameen_app;
