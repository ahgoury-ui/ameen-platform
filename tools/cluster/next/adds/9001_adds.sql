-- phase: expand
-- On a table that every message writes to, while the release before knows nothing of it.
ALTER TABLE documents ADD COLUMN of_the_next_release text;
