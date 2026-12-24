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
-- For the sweep, which looks across tenants.
CREATE INDEX kv_expiring ON kv (expires_at, tenant_id) WHERE expires_at IS NOT NULL;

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
  -- The transaction of the last append.
  position xid8 NOT NULL,
  PRIMARY KEY (tenant_id, stream)
);
-- For the search for changes, which looks across tenants.
CREATE INDEX event_streams_changed ON event_streams (position, stream, tenant_id);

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
ALTER TABLE kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE kv FORCE ROW LEVEL SECURITY;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
ALTER TABLE event_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_streams FORCE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE events FORCE ROW LEVEL SECURITY;
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE vector_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE vector_collections FORCE ROW LEVEL SECURITY;
ALTER TABLE vectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE vectors FORCE ROW LEVEL SECURITY;
ALTER TABLE blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE blobs FORCE ROW LEVEL SECURITY;
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE directory ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory FORCE ROW LEVEL SECURITY;

-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON kv USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON documents USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON event_streams USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON events USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON jobs USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON vector_collections USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON vectors USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table; shows and accepts only rows of the tenant that the adapter set for the transaction
CREATE POLICY tenant_isolation ON blobs USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table without tenant data; reachable only in the platform scope
CREATE POLICY platform_only ON tenants USING (current_setting('app.platform', true) = 'on') WITH CHECK (current_setting('app.platform', true) = 'on');
-- accept: a new table without tenant data; reachable only in the platform scope
CREATE POLICY platform_only ON directory USING (current_setting('app.platform', true) = 'on') WITH CHECK (current_setting('app.platform', true) = 'on');

-- The operations that cross tenants. The application role has no way around row-level security;
-- these functions run as the owner, and the policies below let the owner through only while one of
-- them is running (a role that is no superuser cannot attach these settings to the function itself,
-- so the body sets and clears them; an error in between undoes the transaction). They return
-- identifiers, never payloads, and refuse to run for a tenant.
-- accept: lets the owner, not the application role, past tenant isolation while lease_jobs runs
CREATE POLICY job_dispatch ON jobs TO CURRENT_USER
  USING (current_setting('app.job_dispatch', true) = 'on') WITH CHECK (current_setting('app.job_dispatch', true) = 'on');
-- accept: lets the owner, not the application role, read stream heads while a function below runs
CREATE POLICY change_poll ON event_streams FOR SELECT TO CURRENT_USER
  USING (current_setting('app.change_poll', true) = 'on');
-- accept: lets the owner, not the application role, see entries with an expiry while sweep_expired runs
CREATE POLICY kv_sweep ON kv TO CURRENT_USER
  USING (current_setting('app.kv_sweep', true) = 'on' AND expires_at IS NOT NULL) WITH CHECK (false);

-- PostgreSQL lets everyone execute a new function. Not here, now or in later migrations. The rule
-- is for all schemas, because PostgreSQL ignores one for a single schema that takes away a default.
-- accept: affects only functions created from here on, none of which a running release uses
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- accept: crosses tenants to lease due jobs, returns identifiers only, refuses outside the platform scope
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

-- One page of what was committed between two snapshots (docs/decisions/0008): rows of transactions
-- that began after the first, and of those that were still running then, as far as the second can
-- see them. Rows restored from another server, whose transaction numbers are ahead, are not among
-- them. The page is cut before the names are compared, so that a call reads about p_limit rows
-- however few match. The last row of a full page is returned in any case, to go on from.
-- That needs the index in its order. The planner cannot judge the row-level security condition,
-- expects fewer rows than the page has room for, and would rather read and sort everything that
-- changed: so other ways are switched off here. They then look so expensive that it would compile
-- each query to machine code, which takes longer than running it: hence jit.
-- accept: crosses tenants to find streams that grew, returns identifiers only, refuses outside the platform scope
CREATE FUNCTION changed_streams(p_since pg_snapshot, p_through pg_snapshot, p_from text[], p_until text[], p_limit integer, p_position xid8, p_stream text, p_tenant text)
RETURNS TABLE (changed_tenant text, changed_stream text, changed_sequence bigint, changed_position xid8, changed_wanted boolean, changed_place bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ameen, pg_temp
  SET enable_seqscan = off SET enable_bitmapscan = off SET enable_sort = off SET jit = off AS $$
DECLARE
  began_after xid8 := pg_snapshot_xmax(p_since);
  latest xid8 := pg_snapshot_xmax(p_through);
  unfinished xid8[] := ARRAY(SELECT pg_snapshot_xip(p_since));
BEGIN
  IF current_setting('app.platform', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'changed_streams is a platform operation' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.change_poll', 'on', true);
  RETURN QUERY
    WITH candidates AS (
      (SELECT s.* FROM event_streams s
        WHERE s.position = ANY (unfinished) AND pg_visible_in_snapshot(s.position, p_through) AND (s.position, s.stream, s.tenant_id) > (p_position, p_stream, p_tenant)
        ORDER BY s.position, s.stream, s.tenant_id LIMIT p_limit)
      UNION ALL
      (SELECT s.* FROM event_streams s
        WHERE s.position >= began_after AND s.position < latest AND pg_visible_in_snapshot(s.position, p_through) AND (s.position, s.stream, s.tenant_id) > (p_position, p_stream, p_tenant)
        ORDER BY s.position, s.stream, s.tenant_id LIMIT p_limit)
    ), page AS (
      SELECT c.*, row_number() OVER (ORDER BY c.position, c.stream, c.tenant_id) AS place,
        EXISTS (SELECT 1 FROM unnest(p_from, p_until) AS range (lower, upper) WHERE c.stream >= range.lower AND c.stream < range.upper) AS wanted
      FROM candidates c ORDER BY place LIMIT p_limit
    )
    SELECT p.tenant_id, p.stream, p.last_sequence, p.position, p.wanted, p.place FROM page p WHERE p.wanted OR p.place = p_limit ORDER BY p.place;
  PERFORM set_config('app.change_poll', '', true);
END $$;

-- The same for exactly the streams asked for: one key lookup each, whatever other tenants do. Without
-- a snapshot, all of them.
-- accept: crosses tenants to serve all subscriptions of a node in one query, returns only what was asked for
CREATE FUNCTION stream_heads(p_since pg_snapshot, p_tenants text[], p_streams text[])
RETURNS TABLE (changed_tenant text, changed_stream text, changed_sequence bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ameen, pg_temp AS $$
BEGIN
  IF current_setting('app.platform', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'stream_heads is a platform operation' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.change_poll', 'on', true);
  RETURN QUERY SELECT s.tenant_id, s.stream, s.last_sequence FROM unnest(p_tenants, p_streams) AS asked (tenant, name)
    JOIN event_streams s ON s.tenant_id = asked.tenant AND s.stream = asked.name
    WHERE p_since IS NULL OR NOT pg_visible_in_snapshot(s.position, p_since);
  PERFORM set_config('app.change_poll', '', true);
END $$;

-- The timeline of the server, which changes when a replica takes over and may then count transactions
-- from an earlier number again. NULL where that cannot be found out: on a replica, and with
-- providers that do not allow these functions.
-- accept: reads one number about the server, no table, and runs with the rights of the caller
CREATE FUNCTION server_timeline()
RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN left(pg_walfile_name(pg_current_wal_insert_lsn()), 8);
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END $$;

-- accept: crosses tenants to delete expired entries, returns only their number, refuses outside the platform scope
CREATE FUNCTION sweep_expired(p_now bigint, p_limit integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ameen, pg_temp AS $$
DECLARE removed integer;
BEGIN
  IF current_setting('app.platform', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'sweep_expired is a platform operation' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.kv_sweep', 'on', true);
  DELETE FROM kv USING (
    SELECT k.tenant_id, k.namespace, k.key FROM kv k WHERE k.expires_at <= p_now ORDER BY k.expires_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ) AS expired
  WHERE kv.tenant_id = expired.tenant_id AND kv.namespace = expired.namespace AND kv.key = expired.key;
  GET DIAGNOSTICS removed = ROW_COUNT;
  PERFORM set_config('app.kv_sweep', '', true);
  RETURN removed;
END $$;

-- accept: nothing before this file could rely on the functions it creates
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ameen FROM PUBLIC;

-- What the application role may do. No TRUNCATE, which would ignore row-level security, and no
-- UPDATE of events, which are append-only.
-- accept: the application role needs the schema to reach its tables
GRANT USAGE ON SCHEMA ameen TO ameen_app;
-- accept: new tables, all under forced row-level security
GRANT SELECT, INSERT, UPDATE, DELETE ON kv, documents, event_streams, jobs, vector_collections, vectors, blobs, tenants, directory TO ameen_app;
-- accept: a new table under forced row-level security; events are never updated
GRANT SELECT, INSERT, DELETE ON events TO ameen_app;
-- accept: read only, for the health check; the table holds versions and checksums
GRANT SELECT ON schema_migrations TO ameen_app;
-- accept: the functions above; those that cross tenants check the platform scope and return no payloads
GRANT EXECUTE ON FUNCTION lease_jobs(text[], text[], text, bigint, bigint), changed_streams(pg_snapshot, pg_snapshot, text[], text[], integer, xid8, text, text),
  stream_heads(pg_snapshot, text[], text[]), server_timeline(), sweep_expired(bigint, integer) TO ameen_app;
