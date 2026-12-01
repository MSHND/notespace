-- FICTIONAL ISOLATED PREPARATION ONLY. Do not apply to a live database.
CREATE SCHEMA task_stewardship_02;
CREATE ROLE task_stewardship_02_runtime NOLOGIN;
CREATE TABLE task_stewardship_02.authority(singleton boolean PRIMARY KEY CHECK(singleton), mode text NOT NULL CHECK(mode IN ('LEGACY','TASK')), epoch bigint NOT NULL CHECK(epoch>0));
INSERT INTO task_stewardship_02.authority VALUES(true,'LEGACY',1);
CREATE TABLE task_stewardship_02.task (
 id text PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 160),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 9007199254740991),
 generation bigint NOT NULL DEFAULT 0 CHECK(generation BETWEEN 0 AND 9007199254740991),
 brief_ref text NOT NULL, brief_digest text NOT NULL CHECK(brief_digest ~ '^[0-9a-f]{64}$'),
 approval jsonb NOT NULL, scope_hash text NOT NULL CHECK(scope_hash ~ '^[0-9a-f]{64}$'),
 approved boolean NOT NULL DEFAULT false, consent_ref text,
 state text NOT NULL CHECK(state IN ('PREPARED','READY','CLAIMED','HANDED_OFF','REDEEMED','UNDERWAY','HOLD','CLOSED')),
 claim uuid UNIQUE, delegation jsonb, receipt jsonb, checkpoint text,
 result text CHECK(result IN ('PASS','FAIL','STOP')),
 CHECK(state NOT IN ('PREPARED','READY') OR claim IS NULL),
 CHECK(state NOT IN ('CLAIMED','HANDED_OFF','REDEEMED','UNDERWAY','CLOSED') OR claim IS NOT NULL),
 CHECK(NOT approved OR consent_ref IS NOT NULL),
 CHECK((state='CLOSED')=(result IS NOT NULL))
);
CREATE TABLE task_stewardship_02.reservation(task_id text REFERENCES task_stewardship_02.task(id),resource text NOT NULL,mode text NOT NULL CHECK(mode IN ('read','write')),PRIMARY KEY(task_id,resource));
CREATE TABLE task_stewardship_02.consent(task_id text REFERENCES task_stewardship_02.task(id),consent_ref text NOT NULL UNIQUE,owner text NOT NULL,scope_hash text NOT NULL,brief_digest text NOT NULL,task_revision bigint NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(task_id,consent_ref));
CREATE TABLE task_stewardship_02.audit(operation uuid PRIMARY KEY,task_id text NOT NULL REFERENCES task_stewardship_02.task(id),actor text NOT NULL,role text NOT NULL,action text NOT NULL,request_hash text NOT NULL,before_revision bigint NOT NULL,after_revision bigint NOT NULL,response jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp());
-- The ordinary service role owns no tables, functions or schema. No audit/consent UPDATE, DELETE, TRUNCATE.
REVOKE ALL ON SCHEMA task_stewardship_02 FROM PUBLIC;
GRANT USAGE ON SCHEMA task_stewardship_02 TO task_stewardship_02_runtime;
GRANT SELECT ON task_stewardship_02.authority TO task_stewardship_02_runtime;
GRANT SELECT,INSERT ON task_stewardship_02.task TO task_stewardship_02_runtime;
GRANT UPDATE(revision,generation,approved,state,claim,delegation,receipt,checkpoint,result,consent_ref) ON task_stewardship_02.task TO task_stewardship_02_runtime;
GRANT SELECT,INSERT,DELETE ON task_stewardship_02.reservation TO task_stewardship_02_runtime;
GRANT SELECT,INSERT ON task_stewardship_02.audit,task_stewardship_02.consent TO task_stewardship_02_runtime;
