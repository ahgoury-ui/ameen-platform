-- phase: expand
-- Tenants whose data is being erased, or was, until one is made again under the same id. No tenant
-- data: the id and a mark that names the erasure.
CREATE TABLE erasures (
  id text COLLATE "C" PRIMARY KEY,
  mark text NOT NULL
);

ALTER TABLE erasures ENABLE ROW LEVEL SECURITY;
ALTER TABLE erasures FORCE ROW LEVEL SECURITY;
-- accept: a new table without tenant data; written only in the platform scope
CREATE POLICY platform_only ON erasures USING (current_setting('app.platform', true) = 'on') WITH CHECK (current_setting('app.platform', true) = 'on');
-- accept: a new table; a tenant sees whether it is being erased, and nothing of another
CREATE POLICY own_erasure ON erasures FOR SELECT USING (id = NULLIF(current_setting('app.tenant_id', true), ''));
-- accept: a new table under forced row-level security
GRANT SELECT, INSERT, UPDATE, DELETE ON erasures TO ameen_app;

-- Whether a transaction may write rows of a tenant. Those that write hold a lock together; an erasure
-- takes it alone, so it waits for the ones that began before it and is seen by all that begin after.
-- The question is a statement of its own after the lock, because a statement sees what was committed
-- when it began, which may be before the lock was given. Runs with the rights of the caller.
-- accept: a new function; reads one row that the caller may see, and takes a lock until the transaction ends
CREATE FUNCTION enter_tenant(p_tenant text, p_mark text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = ameen, pg_temp AS $$
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant, true);
  IF p_mark IS NULL THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('ameen.tenant:' || p_tenant, 0));
    RETURN NOT EXISTS (SELECT 1 FROM erasures e WHERE e.id = p_tenant);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ameen.tenant:' || p_tenant, 0));
  RETURN EXISTS (SELECT 1 FROM erasures e WHERE e.id = p_tenant AND e.mark = p_mark);
END $$;
-- accept: the function above, for the application role
GRANT EXECUTE ON FUNCTION enter_tenant(text, text) TO ameen_app;
