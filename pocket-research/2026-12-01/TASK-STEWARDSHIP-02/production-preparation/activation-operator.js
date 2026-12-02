"use strict";
// Explicit operator entrypoint, no auto-start or environment-controlled authority switch.
// Normal production CLI unchanged. Diagnostics never expose a network/MCP route.
const path=require("node:path");
const {createProductionServerConfig}=require("../../../../sync-service/pocket-sync-server-config.js");
const {createProjectDocumentsConfig}=require("../../../../sync-service/pocket-project-documents-config.js");
const {createProjectDocumentsRuntime}=require("../../../../sync-service/pocket-project-documents-runtime.js");
const {createStrictLegacyVerifier}=require("./dedicated-task-connection.js");
const {createSyncServerApplication}=require("../../../../sync-service/pocket-sync-server-runtime.js");
const {createProductionServer,createProductionProjectDocuments}=require("../../../../sync-service/pocket-sync-production-server.js");
const {createPrivateAlphaGate}=require("../../../../sync-service/pocket-sync-private-alpha-gate.js");
const {boundedPool,must,S}=require("./database.js");
const {checkDatabase,createClientCheck}=require("./activation-check.js");
const {prepareTaskServer}=require("./live-entrypoint.js");
const {createOwnerSessionResolver}=require("./owner-http.js");
const {createOwnerEnrollment}=require("./owner-enrollment.js");
const {createReviewedBriefResolver}=require("./reviewed-brief.js");
async function legacyDiagnostic({connections,logins,expectedFenceDigest}){
 const pools={};
 try{
  for(const k of ["runtime","owner","observer"])pools[k]=boundedPool(connections[k]);
  const check=await checkDatabase({pools,logins,expectedFenceDigest});
  must(check.result==="PASS","DB_PREFLIGHT");
  const c=await pools.runtime.connect();let discard=false;
  try{
   await c.query("BEGIN READ ONLY");
   await c.query("SET LOCAL lock_timeout='5s'");
   await c.query("SELECT pg_advisory_xact_lock($1)",[require("../core.js").LOCK]);
   const r=(await c.query("SELECT mode,epoch FROM "+S+".authority WHERE singleton=true")).rows;
   const receipt=(await c.query("SELECT count(*)::int AS n FROM "+S+".cutover_receipt")).rows;
   must(r.length===1&&r[0].mode==="LEGACY"&&Number(r[0].epoch)===1&&receipt.length===1&&receipt[0].n===0,"LEGACY_DRIFT");
   await c.query("COMMIT");return Object.freeze({result:"PASS",mode:"LEGACY",taskAuthority:"INACTIVE"});
  }catch(e){try{await c.query("ROLLBACK");}catch{discard=true;}throw e;}finally{c.release(discard);}
 }catch{return Object.freeze({result:"UNVERIFIED"});}
 finally{await Promise.allSettled(Object.values(pools).map(p=>p.end()));}
}
async function prepareActivationOperator({mode="LEGACY",environment,taskConfig,connections,logins,ownerBinding,activationManifest,reviewedBriefs,enrollment}){
 must(["LEGACY","TASK"].includes(mode)&&environment&&typeof environment==="object","OPERATOR_MODE");
 const cfg=createProductionServerConfig({environment});
 must(!cfg.hostedFictional,"OPERATOR_HOST");
 const application=createSyncServerApplication(cfg.runtime);
 const productionInput={application,browserRoot:path.resolve(__dirname,"../../../.."),serviceRoot:cfg.runtime.serviceRoot,listen:cfg.listen,privateAlpha:{accessSecret:cfg.productionShell.alphaAccessSecret,trustedOrigin:cfg.runtime.trustedOrigin}};
 let docs=null,enrollPool=null,enroll=null;
 try{
  if(mode==="TASK"){
   must(!enrollment&&activationManifest?.mode==="TASK","ACTIVATION_REQUIRED");
   const legacyConfig=createProjectDocumentsConfig({environment});
   must(legacyConfig,"LEGACY_CONFIG_REQUIRED");
   docs=createProductionProjectDocuments({enabled:true,environment,postgres:cfg.runtime.postgres,serviceRoot:cfg.runtime.serviceRoot},{createRuntime:input=>createProjectDocumentsRuntime(input,{tokenVerifier:createStrictLegacyVerifier(input.config)})});
   return await prepareTaskServer({productionInput,taskConfig,connections,logins,ownerBinding,activationManifest,resolveReviewedBrief:createReviewedBriefResolver(reviewedBriefs),legacyRuntime:docs,legacyConfig});
  }
  // The existing Project Documents runtime remains authoritative in LEGACY.
  must(!activationManifest,"LEGACY_MANIFEST");
  docs=createProductionProjectDocuments({enabled:true,environment,postgres:cfg.runtime.postgres,serviceRoot:cfg.runtime.serviceRoot});
  if(!enrollment)return createProductionServer({...productionInput,projectDocuments:docs});
  must(enrollment.permit?.approved===true&&ownerBinding.origin===cfg.runtime.trustedOrigin&&enrollment.permit.owner===ownerBinding.principal&&typeof enrollment.connection==="string"&&typeof enrollment.login==="string"&&!Object.values(logins||{}).includes(enrollment.login),"ENROLL_OPERATOR");
  const resolveOwnerSession=createOwnerSessionResolver({syncApplication:application,ownerAccountId:ownerBinding.accountId,ownerPrincipal:ownerBinding.principal});
  enrollPool=boundedPool(enrollment.connection);
  enroll=createOwnerEnrollment({pool:enrollPool,login:enrollment.login,permit:enrollment.permit,origin:ownerBinding.origin,rpID:ownerBinding.rpID,resolveOwnerSession,ownerAccountId:ownerBinding.accountId});
  const gate=createPrivateAlphaGate({...productionInput.privateAlpha,serviceRoot:"/task-owner-enrollment",handler:enroll.handle});
  const combined=Object.freeze({matches:req=>enroll.matches(req)||docs.matches(req),handle:(req,res)=>enroll.matches(req)?gate(req,res):docs.handle(req,res),preflight:()=>docs.preflight(),async close(){enroll.close();try{await docs.close();}finally{await enrollPool.end();}}});
  return createProductionServer({...productionInput,projectDocuments:combined});
 }catch(e){enroll?.close();await Promise.allSettled([application.close(),docs?.close(),enrollPool?.end()]);throw e;}
}
module.exports={legacyDiagnostic,prepareActivationOperator,createClientCheck};
