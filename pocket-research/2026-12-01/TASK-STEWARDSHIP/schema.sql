-- Isolated research schema ONLY; never apply to a production database.
CREATE SCHEMA task_stewardship_fixture;
CREATE TABLE task_stewardship_fixture.task (
  id text PRIMARY KEY,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  approval jsonb NOT NULL,
  scope_hash text NOT NULL,
  approved boolean NOT NULL,
  state text NOT NULL DEFAULT 'READY' CHECK (state IN ('READY','CLAIMED','HANDED_OFF','UNDERWAY','HOLD','CLOSED')),
  claim uuid UNIQUE,
  delegation jsonb,
  receipt jsonb,
  checkpoint text,
  result text CHECK (result IN ('PASS','FAIL','STOP')),
  CHECK ((state='READY')=(claim IS NULL)),
  CHECK ((state='CLOSED')=(result IS NOT NULL))
);
CREATE TABLE task_stewardship_fixture.reservation (
  task_id text NOT NULL REFERENCES task_stewardship_fixture.task(id),
  resource text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('read','write')),
  PRIMARY KEY(task_id,resource)
);
CREATE TABLE task_stewardship_fixture.audit (
  operation uuid PRIMARY KEY,
  task_id text NOT NULL REFERENCES task_stewardship_fixture.task(id),
  actor text NOT NULL,
  action text NOT NULL,
  request_hash text NOT NULL,
  before_revision integer NOT NULL,
  after_revision integer NOT NULL,
  response jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Application audit path only inserts; production privilege enforcement is a later gate.
