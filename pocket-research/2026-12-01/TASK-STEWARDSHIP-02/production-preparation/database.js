"use strict";
const {AsyncLocalStorage}=require("node:async_hooks");
const {Pool}=require("pg");
const {LOCK}=require("../core.js");
const S="task_stewardship_02",must=(x,c)=>{if(!x)throw Error(c);};
function boundedPool(connectionString){
 must(typeof connectionString==="string"&&connectionString.length>0,"DB_CONFIG");
 return new Pool({connectionString,max:4,connectionTimeoutMillis:5000,statement_timeout:10000,idle_in_transaction_session_timeout:15000});
}
// Policy queries within core transactions share the checked-out connection.
function transactionContext(pool){
 const storage=new AsyncLocalStorage();
 return {run:fn=>storage.run({client:null},fn),pool:{
  async connect(){const s=storage.getStore();must(s&&!s.client,"TX_CONTEXT");const c=await pool.connect();s.client=c;
   return {query:(...a)=>c.query(...a),release(d){s.client=null;c.release(d);}};},
  query(...a){return (storage.getStore()?.client||pool).query(...a);}
 }};
}
async function locked(pool,fn){
 const c=await pool.connect();let discard=false;
 try{await c.query("BEGIN");await c.query("SET LOCAL lock_timeout='5s'");await c.query("SET LOCAL statement_timeout='10s'");
  await c.query("SELECT pg_advisory_xact_lock($1)",[LOCK]);const v=await fn(c);await c.query("COMMIT");return v;
 }catch(e){try{await c.query("ROLLBACK");}catch{discard=true;}throw e;}finally{c.release(discard);}
}
async function checkRole(pool,kind,login){
 const r=(await pool.query("SELECT current_user AS login,session_user AS session,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
 must(r&&r.login===login&&r.session===login&&![r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolreplication,r.rolbypassrls].some(Boolean),"DB_ROLE");
 const tables=["authority","task","reservation","consent","audit","legacy_archive","identity_policy","brief_policy","owner_confirmation","consent_withdrawal","verified_evidence","owner_credential","owner_challenge","observer_key","historical_task","cutover_receipt"];
 const owners=(await pool.query("SELECT c.relname,pg_has_role(current_user,c.relowner,'MEMBER') AS owns FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE (n.nspname=$1 AND c.relname=ANY($2)) OR (n.nspname='public' AND c.relname='pocket_project_documents')",[S,tables])).rows;
 must(owners.length===tables.length+1&&owners.every(x=>!x.owns),"DB_OWNERSHIP");
 const own=kind==="runtime"?["task","reservation","consent","audit"]:kind==="owner"?["owner_credential","owner_challenge","owner_confirmation","consent_withdrawal"]:kind==="observer"?["verified_evidence"]:[];
 must(own.length>0,"ROLE_KIND");
 const priv=async(t,v,f="has_table_privilege")=>(await pool.query("SELECT "+f+"(current_user,$1,$2) AS yes",[S+"."+t,v])).rows[0].yes;
 for(const t of tables){
  must(!await priv(t,"TRUNCATE"),"TRUNCATE");
  if(!own.includes(t))must(!await priv(t,"INSERT","has_any_column_privilege")&&!await priv(t,"UPDATE","has_any_column_privilege")&&!await priv(t,"DELETE"),"ROLE_SCOPE");
  if(t!=="reservation")must(!await priv(t,"DELETE"),"DELETE");
 }
 for(const t of ["audit","consent","owner_confirmation","consent_withdrawal","verified_evidence"])must(!await priv(t,"UPDATE","has_any_column_privilege"),"RECEIPT_MUTABLE");
 if(kind!=="runtime"){const x=(await pool.query("SELECT has_any_column_privilege(current_user,\'public.pocket_project_documents\',\'INSERT\') OR has_any_column_privilege(current_user,\'public.pocket_project_documents\',\'UPDATE\') OR has_table_privilege(current_user,\'public.pocket_project_documents\',\'DELETE\') OR has_table_privilege(current_user,\'public.pocket_project_documents\',\'TRUNCATE\') AS yes")).rows[0];must(!x.yes,"PRODUCER_LEGACY");}
 const triggers=(await pool.query("SELECT tgname,tgenabled FROM pg_trigger WHERE tgrelid='public.pocket_project_documents'::regclass AND NOT tgisinternal")).rows;
 for(const name of ["lock_legacy","guard_legacy","reject_legacy_truncate"])must(triggers.some(t=>t.tgname===name&&["O","A"].includes(t.tgenabled)),"LEGACY_FENCE");
 return true;
}
module.exports={boundedPool,transactionContext,locked,checkRole,S,must};
