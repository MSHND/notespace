"use strict";
// Inert preflight for the independent observer's actual connection; no writes.
const {Client}=require("pg");
const assert=require("node:assert/strict");
const tables=["pocket_sync_heads","pocket_sync_objects","pocket_sync_records"];
async function main(){
 const u=new URL(process.env.WE01_HOSTED_READONLY_DB);
 assert.ok(["postgres:","postgresql:"].includes(u.protocol)&&/^dpg-[a-z0-9]+-a$/.test(u.hostname)&&u.hostname!=="dpg-da4nb8jtqb8s738ckppg-a"&&u.hostname===process.env.WE01_HOSTED_DB_HOST&&u.pathname==="/pocket_we01_hosted"&&u.username==="pocket_we01_witness"&&u.password&&!u.search&&!u.hash);
 const c=new Client({connectionString:u.href,connectionTimeoutMillis:5000,statement_timeout:5000});
 try{
  await c.connect();
  const {rows:[r]}=await c.query(`SELECT current_database()='pocket_we01_hosted' AS db_ok, current_user='pocket_we01_witness' AND session_user=current_user AS role_ok, current_setting('server_version_num')::int BETWEEN 180000 AND 189999 AS version_ok,
  rolcanlogin AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AND rolvaliduntil > now() AND rolvaliduntil <= now()+interval '2 hours' AS flags_ok,
  NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid) AS membership_ok,
  has_database_privilege(current_user,current_database(),'CONNECT') AND NOT has_database_privilege(current_user,current_database(),'CREATE,TEMPORARY') AS db_acl_ok,
  NOT EXISTS (SELECT 1 FROM pg_database WHERE datdba=pg_roles.oid) AS no_db_owner,
  NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner=pg_roles.oid OR has_schema_privilege(current_user,oid,'CREATE')) AS no_schema_create
  FROM pg_roles WHERE rolname=current_user`);
  assert.ok(r&&Object.values(r).every(v=>v===true));
  const {rows:rels}=await c.query(`SELECT n.nspname,c.relname,c.relkind,pg_get_userbyid(c.relowner)=current_user AS owned,
   CASE WHEN c.relkind='S' THEN has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE')
        ELSE has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES') END AS excessive,
   CASE WHEN c.relkind='S' THEN false ELSE has_table_privilege(current_user,c.oid,'SELECT') OR has_any_column_privilege(current_user,c.oid,'SELECT') END AS readable
   FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r','p','v','m','f','S')`);
  assert.ok(rels.every(x=>!x.owned&&!x.excessive));
  assert.deepEqual(rels.filter(x=>x.readable).map(x=>x.nspname+"."+x.relname).sort(),tables.map(t=>"public."+t).sort());
  for(const t of tables) {
   const {rows:[p]}=await c.query("SELECT has_table_privilege(current_user,$1,'SELECT') AND NOT has_table_privilege(current_user,$1,'SELECT WITH GRANT OPTION') AS ok",["public."+t]);
   assert.equal(p.ok,true);
   assert.equal((await c.query("SELECT count(*)::int AS n FROM public."+t)).rows[0].n,0);
  }
  const {rows:[f]}=await c.query(`SELECT NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND (p.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) OR has_function_privilege(current_user,p.oid,'EXECUTE'))) AS ok`);
  assert.equal(f.ok,true);
  console.log("WE01_OBSERVER_EFFECTIVE_ACL_EMPTY=PASS");
 } finally {await c.end();}
}
main().catch(()=>{console.error("WE01_OBSERVER_PREFLIGHT=STOP");process.exitCode=1;});
