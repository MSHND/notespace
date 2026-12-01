-- DORMANT PRODUCTION PREPARATION; NOT AN APPLY SCRIPT. Review actual roles and schema first.
-- Existing task_stewardship_02 core tables and role are assumed only for this candidate.
-- The runtime must not own this schema, be a member of its owner role, or write these tables.
-- Separate authenticated producers are NOT provisioned here.
CREATE TABLE task_stewardship_02.identity_policy (
 issuer text NOT NULL, subject text NOT NULL, client_id text NOT NULL,
 audience text NOT NULL, resource_url text NOT NULL,
 principal text NOT NULL UNIQUE CHECK(principal ~ '^[a-z][a-z0-9-]{0,63}$'),
 role text NOT NULL CHECK(role IN ('owner','steward','worker')), enabled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(issuer,subject,client_id,audience,resource_url)
);
CREATE TABLE task_stewardship_02.brief_policy (
 task_id text PRIMARY KEY, brief_ref text NOT NULL,
 brief_digest text NOT NULL CHECK(brief_digest ~ '^[0-9a-f]{64}$'),
 scope_hash text NOT NULL CHECK(scope_hash ~ '^[0-9a-f]{64}$'),
 approval jsonb NOT NULL
);
CREATE TABLE task_stewardship_02.owner_confirmation (
 consent_ref text PRIMARY KEY, task_id text NOT NULL,
 owner text NOT NULL, brief_digest text NOT NULL, scope_hash text NOT NULL,
 task_revision bigint NOT NULL, generation bigint NOT NULL,
 challenge_digest text NOT NULL UNIQUE CHECK(challenge_digest ~ '^[0-9a-f]{64}$'),
 proof_ref text NOT NULL UNIQUE, confirmed_at timestamptz NOT NULL,
 confirm_until timestamptz NOT NULL, consent_until timestamptz NOT NULL,
 CHECK(confirmed_at<confirm_until AND confirm_until<=consent_until)
);
CREATE TABLE task_stewardship_02.consent_withdrawal (
 consent_ref text PRIMARY KEY REFERENCES task_stewardship_02.owner_confirmation(consent_ref),
 proof_ref text NOT NULL UNIQUE, withdrawn_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE task_stewardship_02.verified_evidence (
 evidence_ref text PRIMARY KEY, payload jsonb NOT NULL, producer text NOT NULL,
 proof_ref text NOT NULL UNIQUE, verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- All authenticated producer writes/revocations/identity disablement must share core LOCK
-- before row changes; runtime callbacks read committed state from a separate pool connection.
-- Real roles, audit privileges, producer authentication and lock ordering require separate proof.
REVOKE ALL ON task_stewardship_02.identity_policy,task_stewardship_02.brief_policy,
 task_stewardship_02.owner_confirmation,task_stewardship_02.consent_withdrawal,
 task_stewardship_02.verified_evidence FROM PUBLIC,task_stewardship_02_runtime;
GRANT SELECT ON task_stewardship_02.identity_policy,task_stewardship_02.brief_policy,
 task_stewardship_02.owner_confirmation,task_stewardship_02.consent_withdrawal,
 task_stewardship_02.verified_evidence TO task_stewardship_02_runtime;
