"use strict";
const {checkRole,must}=require("./database.js");
const {hash}=require("../core.js");
const {createProjectDocumentsJwtTokenVerifier,hasScope}=require("../../../../sync-service/pocket-project-documents-auth.js");
// Result-only internal preflight. Expected digests are separately reviewed and pinned.
async function checkDatabase({pools,logins,expectedFenceDigest}){
 try{
  must(/^[a-f0-9]{64}$/.test(expectedFenceDigest)&&new Set(Object.values(logins)).size===3,"MANIFEST");
  for(const kind of ["runtime","owner","observer"]){
   const pool=pools[kind];await checkRole(pool,kind,logins[kind]);
   const r=(await pool.query("SELECT has_schema_privilege(current_user,'task_stewardship_02','CREATE') AS create, has_schema_privilege(current_user,'public','CREATE') AS public_create")).rows[0];
   must(!r.create&&!r.public_create,"SCHEMA_CREATE");
  }
  const rows=(await pools.runtime.query("SELECT t.tgname,pg_get_triggerdef(t.oid) AS trigger,pg_get_functiondef(t.tgfoid) AS body,pg_get_userbyid(p.proowner) AS owner,t.tgenabled FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND (t.tgrelid='public.pocket_project_documents'::regclass OR t.tgrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='task_stewardship_02')) ORDER BY t.tgrelid::regclass::text,t.tgname")).rows;
  must(rows.length>0&&hash(rows)===expectedFenceDigest,"FENCE_DIGEST");
  return Object.freeze({result:"PASS"});
 }catch{return Object.freeze({result:"UNVERIFIED"});}
}
function createClientCheck({config,registrations}){
 const expected=registrations.map(r=>Object.freeze({...r}));const provenance=new WeakMap();
 must(expected.length===2&&new Set(expected.map(r=>r.clientId)).size===2&&new Set(expected.map(r=>r.role)).size===2&&expected.every(r=>["steward","worker"].includes(r.role)&&r.delegatedOnly===true&&r.machineDisabled===true&&typeof r.subject==="string"&&typeof r.clientId==="string"),"CLIENT_MANIFEST");
 const cfg=Object.freeze({...config});
 const verifier=createProjectDocumentsJwtTokenVerifier(cfg,{requireRs256:true,verifiedSubjectObserver:(a,v)=>provenance.set(a,v)});
 return async token=>{
  try{
   const a=await verifier.verifyAccessToken(token),v=provenance.get(a);
   must(v&&v.issuer===cfg.issuer&&v.audience===cfg.audience&&v.resourceUrl===cfg.resourceUrl&&v.subject&&!v.subject.toLowerCase().endsWith("@clients")&&(v.tokenUse===undefined||v.tokenUse==="access"),"CLIENT");
   const ids=[v.signedClientId,v.authorizedParty].filter(x=>x!==undefined);
   must(ids.length&&ids.every(x=>x===ids[0]),"CLIENT");
   const r=expected.find(x=>x.clientId===ids[0]&&x.subject===v.subject);
   must(r,"CLIENT");
   const grants=[v.grantType,v.oauthGrantType].filter(x=>x!==undefined);
   must(grants.every(x=>["authorization_code","refresh_token"].includes(x)&&x===grants[0]),"GRANT");
   must(hasScope(a,"pocket.task-stewardship.read")&&hasScope(a,"pocket.task-stewardship.write"),"TASK_SCOPE");
   if(r.role==="worker")must(!hasScope(a,cfg.readScope)&&!hasScope(a,cfg.writeScope),"WORKER_LEGACY");
   return Object.freeze({result:"PASS"});
  }catch{return Object.freeze({result:"DENY"});}
 };
}
// Exact separately reviewed cutover receipt, read from the actual authority tables.
// No activation or mutation here; login must have restricted SELECT on both rows.
async function checkAuthority(pool,expected){
 try{
  must(expected&&Number.isSafeInteger(expected.epoch)&&expected.epoch>1&&Number.isSafeInteger(expected.sourceRevision)&&expected.sourceRevision>0&&/^[a-f0-9]{64}$/.test(expected.projectionHash)&&typeof expected.receiptRef==="string"&&expected.receiptRef.length>0,"AUTHORITY_MANIFEST");
  const r=(await pool.query("SELECT a.mode,a.epoch,c.source_revision,c.projection_hash,c.receipt_ref FROM task_stewardship_02.authority a JOIN task_stewardship_02.cutover_receipt c ON c.epoch=a.epoch WHERE a.singleton=true")).rows;
  must(r.length===1&&r[0].mode==="TASK"&&Number(r[0].epoch)===expected.epoch&&Number(r[0].source_revision)===expected.sourceRevision&&r[0].projection_hash===expected.projectionHash&&r[0].receipt_ref===expected.receiptRef,"AUTHORITY_DRIFT");
  return Object.freeze({result:"PASS"});
 }catch{return Object.freeze({result:"UNVERIFIED"});}
}
module.exports={checkDatabase,createClientCheck,checkAuthority};
