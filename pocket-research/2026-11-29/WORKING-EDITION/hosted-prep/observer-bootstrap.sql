-- INERT. Run only after dedicated private PG18 is independently identified,
-- migrated and empty, with a separate authorised privileged bootstrap principal.
-- No password supplied or stored here. Never run against the production database.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'pocket_we01_hosted'
 OR current_setting('server_version_num')::int NOT BETWEEN 180000 AND 189999
 OR current_user <> 'pocket_we01_hosted_user'
 OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pocket_we01_witness')
 THEN RAISE EXCEPTION 'WE01 bootstrap identity or freshness refused'; END IF;
 IF EXISTS (SELECT 1 FROM public.pocket_sync_records)
 OR EXISTS (SELECT 1 FROM public.pocket_sync_heads)
 OR EXISTS (SELECT 1 FROM public.pocket_sync_objects)
 THEN RAISE EXCEPTION 'WE01 database not empty'; END IF;
END $guard$;
CREATE ROLE pocket_we01_witness NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE CONNECT, TEMPORARY, CREATE ON DATABASE pocket_we01_hosted FROM PUBLIC;
GRANT CONNECT ON DATABASE pocket_we01_hosted TO pocket_we01_hosted_user, pocket_we01_witness;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO pocket_we01_witness;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM PUBLIC;
GRANT SELECT ON public.pocket_sync_records, public.pocket_sync_heads, public.pocket_sync_objects TO pocket_we01_witness;
COMMIT;
-- Trusted controller alone enables LOGIN with a fresh short-lived SCRAM credential
-- and VALID UNTIL <= approved expiry. No secret in SQL file, argv or logs.
-- If role creation/ACL ownership or protected secret injection is unavailable STOP.
