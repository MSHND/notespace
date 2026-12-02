"use strict";
// Explicit dormant entrypoint factory. Normal production CLI remains unchanged.
// No environment auto-enable, DB migration, role grant, secret loading or cutover.
const {createTaskRuntime}=require("./runtime-binding.js");
const {createOwnerSessionResolver,createOwnerHttp}=require("./owner-http.js");
const {createPrivateAlphaGate}=require("../../../../sync-service/pocket-sync-private-alpha-gate.js");
const {createProductionServer}=require("../../../../sync-service/pocket-sync-production-server.js");
const {must,boundedPool}=require("./database.js");
const {checkDatabase,checkAuthority}=require("./activation-check.js");
async function prepareTaskServer({productionInput,taskConfig,connections,logins,ownerBinding,activationManifest,resolveReviewedBrief,legacyRuntime,legacyConfig}){
 must(activationManifest&&activationManifest.mode==="TASK"&&activationManifest.authority&&typeof resolveReviewedBrief==="function","ACTIVATION_REQUIRED");
 async function assertCurrent(){
  const pools={};
  try{
   for(const k of ["runtime","owner","observer"])pools[k]=boundedPool(connections[k]);
   must((await checkDatabase({pools,logins,expectedFenceDigest:activationManifest.expectedFenceDigest})).result==="PASS","DB_PREFLIGHT");
   must((await checkAuthority(pools.runtime,activationManifest.authority)).result==="PASS","AUTHORITY_PREFLIGHT");
   return true;
  }finally{await Promise.allSettled(Object.values(pools).map(p=>p.end()));}
 }
 await assertCurrent();
 must(!productionInput.hostedFictional&&!productionInput.projectDocuments&&legacyRuntime&&legacyConfig&&["matches","handle","preflight","close"].every(k=>typeof legacyRuntime[k]==="function"),"COMPOSITION");
 must(legacyRuntime.mcpRoot===legacyConfig.mcpRoot&&legacyRuntime.metadataPath===new URL(legacyConfig.resourceMetadataUrl).pathname&&productionInput.serviceRoot!==taskConfig.mcpRoot&&productionInput.serviceRoot!==legacyConfig.mcpRoot,"ROUTE_BINDING");
 const resolveOwnerSession=createOwnerSessionResolver({syncApplication:productionInput.application,ownerAccountId:ownerBinding.accountId,ownerPrincipal:ownerBinding.principal});
 must(ownerBinding.origin===productionInput.privateAlpha.trustedOrigin,"OWNER_ORIGIN");
 const rt=await createTaskRuntime({config:taskConfig,connections,logins,ownerBrowser:{origin:ownerBinding.origin,rpID:ownerBinding.rpID,resolveOwnerSession},dedicatedBinding:{legacyConfig,registrations:activationManifest.registrations}});
 try{
  const owner=createOwnerHttp({origin:ownerBinding.origin,resolveOwnerSession,ceremony:rt.ownerCeremony,resolveReviewedBrief});
  const gate=createPrivateAlphaGate({...productionInput.privateAlpha,serviceRoot:"/task-owner",handler:owner.handle});
  const projectDocuments=Object.freeze({
   matches:req=>owner.matches(req)||rt.matches(req)||legacyRuntime.matches(req),
   handle:(req,res)=>owner.matches(req)?gate(req,res):rt.matches(req)?rt.handle(req,res):legacyRuntime.handle(req,res),
   async preflight(){await assertCurrent();return legacyRuntime.preflight();},
   async close(){try{await rt.close();}finally{await legacyRuntime.close();}}
  });
  return createProductionServer({...productionInput,projectDocuments});
 }catch(e){await rt.close();throw e;}
}
module.exports={prepareTaskServer};
