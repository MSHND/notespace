-- DORMANT; reviewed core, policy-schema and tested legacy fence prerequisites.
-- Do NOT copy the fictional broad document grants. Separate restricted logins required.
CREATE ROLE task_stewardship_owner_producer NOLOGIN;
CREATE ROLE task_stewardship_evidence_producer NOLOGIN;
CREATE TABLE task_stewardship_02.owner_credential(owner text PRIMARY KEY, credential_id text UNIQUE NOT NULL,public_key bytea NOT NULL,sign_count bigint NOT NULL CHECK(sign_count BETWEEN 0 AND 4294967295),enabled boolean NOT NULL DEFAULT false);
CREATE TABLE task_stewardship_02.owner_challenge(id uuid PRIMARY KEY,owner text NOT NULL REFERENCES task_stewardship_02.owner_credential(owner),task_id text NOT NULL,intent jsonb NOT NULL,challenge text UNIQUE NOT NULL,expires_at timestamptz NOT NULL,used_at timestamptz);
CREATE TABLE task_stewardship_02.observer_key(key_id text PRIMARY KEY,public_key_pem text NOT NULL,allowed_types text[] NOT NULL,enabled boolean NOT NULL DEFAULT false);
CREATE TABLE task_stewardship_02.historical_task(task_id text PRIMARY KEY,source_revision bigint NOT NULL REFERENCES task_stewardship_02.legacy_archive(source_revision),original_disposition text NOT NULL,provenance jsonb NOT NULL);
ALTER TABLE task_stewardship_02.verified_evidence ADD COLUMN envelope jsonb NOT NULL, ADD COLUMN signature text NOT NULL;
CREATE TABLE task_stewardship_02.cutover_receipt(source_revision bigint PRIMARY KEY REFERENCES task_stewardship_02.legacy_archive(source_revision),projection_hash text NOT NULL,epoch bigint UNIQUE NOT NULL,receipt_ref text NOT NULL UNIQUE,history_count integer NOT NULL,prepared_count integer NOT NULL);
DO $body$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['identity_policy','brief_policy','owner_confirmation','consent_withdrawal','verified_evidence','owner_credential','owner_challenge','observer_key'] LOOP
  EXECUTE format('CREATE TRIGGER policy_serial BEFORE INSERT OR UPDATE OR DELETE ON task_stewardship_02.%I FOR EACH STATEMENT EXECUTE FUNCTION task_stewardship_02.lock_legacy()',t);
  EXECUTE format('CREATE TRIGGER policy_no_truncate BEFORE TRUNCATE ON task_stewardship_02.%I FOR EACH STATEMENT EXECUTE FUNCTION task_stewardship_02.reject_truncate()',t);
 END LOOP;
END $body$;
REVOKE ALL ON ALL TABLES IN SCHEMA task_stewardship_02 FROM PUBLIC;
GRANT USAGE ON SCHEMA task_stewardship_02 TO task_stewardship_owner_producer,task_stewardship_evidence_producer;
GRANT SELECT ON task_stewardship_02.task,task_stewardship_02.brief_policy,task_stewardship_02.owner_credential,task_stewardship_02.owner_challenge,task_stewardship_02.owner_confirmation,task_stewardship_02.consent_withdrawal TO task_stewardship_owner_producer;
GRANT INSERT ON task_stewardship_02.owner_challenge,task_stewardship_02.owner_confirmation,task_stewardship_02.consent_withdrawal TO task_stewardship_owner_producer;
GRANT UPDATE(used_at) ON task_stewardship_02.owner_challenge TO task_stewardship_owner_producer;
GRANT UPDATE(sign_count) ON task_stewardship_02.owner_credential TO task_stewardship_owner_producer;
GRANT SELECT ON task_stewardship_02.observer_key TO task_stewardship_evidence_producer,task_stewardship_02_runtime;
GRANT INSERT ON task_stewardship_02.verified_evidence TO task_stewardship_evidence_producer;
