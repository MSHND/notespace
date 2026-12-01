-- FICTIONAL ONLY: use the original project document migration first in a disposable database.
-- The statement lock precedes any row lock; unrelated document writes retain semantics.
CREATE TABLE task_stewardship_02.legacy_archive(source_revision bigint PRIMARY KEY,content text NOT NULL,source_sha text NOT NULL,updated_at timestamptz NOT NULL,mapping_hash text NOT NULL,mapping jsonb NOT NULL);
CREATE FUNCTION task_stewardship_02.lock_legacy() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN PERFORM pg_advisory_xact_lock(1297181512); RETURN NULL; END $$;
CREATE FUNCTION task_stewardship_02.guard_legacy() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE affected boolean:=false;
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN affected:=OLD.name='shared.active-work'; END IF;
 IF TG_OP IN ('UPDATE','INSERT') THEN affected:=affected OR NEW.name='shared.active-work'; END IF;
 IF affected AND NOT EXISTS(SELECT 1 FROM task_stewardship_02.authority WHERE singleton=true AND mode='LEGACY') THEN RAISE EXCEPTION 'LEGACY_FROZEN'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE FUNCTION task_stewardship_02.reject_truncate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'LEGACY_ARCHIVE_PROTECTED'; END $$;
CREATE TRIGGER lock_legacy BEFORE INSERT OR UPDATE OR DELETE ON public.pocket_project_documents FOR EACH STATEMENT EXECUTE FUNCTION task_stewardship_02.lock_legacy();
CREATE TRIGGER guard_legacy BEFORE INSERT OR UPDATE OR DELETE ON public.pocket_project_documents FOR EACH ROW EXECUTE FUNCTION task_stewardship_02.guard_legacy();
CREATE TRIGGER reject_legacy_truncate BEFORE TRUNCATE ON public.pocket_project_documents FOR EACH STATEMENT EXECUTE FUNCTION task_stewardship_02.reject_truncate();
GRANT SELECT,INSERT,UPDATE,DELETE ON public.pocket_project_documents TO task_stewardship_02_runtime;
