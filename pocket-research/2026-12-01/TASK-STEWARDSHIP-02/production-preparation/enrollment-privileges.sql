-- DORMANT PROPOSAL ONLY. Separate short-lived restricted enrolment login, never task runtime,
-- owner confirmation producer or observer login. Apply only under later explicit approval.
CREATE ROLE task_stewardship_enrollment_producer NOLOGIN;
-- Permit is provisioned by an independently authorised admin, never by the runtime/producer.
CREATE TABLE task_stewardship_02.owner_enrollment_permit(
 id uuid PRIMARY KEY, owner text NOT NULL, account_digest text NOT NULL CHECK(account_digest ~ '^[0-9a-f]{64}
GRANT USAGE ON SCHEMA task_stewardship_02 TO task_stewardship_enrollment_producer;
GRANT SELECT,INSERT ON task_stewardship_02.owner_credential TO task_stewardship_enrollment_producer;
-- No UPDATE/DELETE/TRUNCATE or other table privileges. Existing policy_serial trigger retained.
-- Independently review actual effective grants, membership and login; revoke enrollment login
-- access after the one ceremony and independently verify durable readback. No replacement path.
),
 expires_at timestamptz NOT NULL, used_at timestamptz,
 CHECK(used_at IS NULL OR used_at<=expires_at)
);
CREATE TRIGGER policy_serial BEFORE INSERT OR UPDATE OR DELETE ON task_stewardship_02.owner_enrollment_permit FOR EACH STATEMENT EXECUTE FUNCTION task_stewardship_02.lock_legacy();
CREATE TRIGGER policy_no_truncate BEFORE TRUNCATE ON task_stewardship_02.owner_enrollment_permit FOR EACH STATEMENT EXECUTE FUNCTION task_stewardship_02.reject_truncate();
REVOKE ALL ON task_stewardship_02.owner_enrollment_permit FROM PUBLIC,task_stewardship_02_runtime,task_stewardship_owner_producer,task_stewardship_evidence_producer;
GRANT SELECT ON task_stewardship_02.owner_enrollment_permit TO task_stewardship_enrollment_producer;
GRANT UPDATE(used_at) ON task_stewardship_02.owner_enrollment_permit TO task_stewardship_enrollment_producer;
GRANT USAGE ON SCHEMA task_stewardship_02 TO task_stewardship_enrollment_producer;
GRANT SELECT,INSERT ON task_stewardship_02.owner_credential TO task_stewardship_enrollment_producer;
-- No UPDATE/DELETE/TRUNCATE or other table privileges. Existing policy_serial trigger retained.
-- Independently review actual effective grants, membership and login; revoke enrollment login
-- access after the one ceremony and independently verify durable readback. No replacement path.
