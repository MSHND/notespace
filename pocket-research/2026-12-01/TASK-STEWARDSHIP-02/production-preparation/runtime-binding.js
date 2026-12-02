"use strict";
// Not imported by the normal production entrypoint.
const {createProjectDocumentsApplication}=require("../../../../sync-service/pocket-project-documents-application.js");
const {createProjectDocumentsJwtTokenVerifier,hasScope}=require("../../../../sync-service/pocket-project-documents-auth.js");
const {createProjectDocumentsPostgresStore}=require("../../../../sync-service/pocket-project-documents-postgres-store.js");
const {createTaskSurface}=require("../surface.js");
const {createDedicatedConnection}=require("./dedicated-task-connection.js");
const {makeService}=require("../core.js");
const {createProductionPolicy}=require("./policy.js");
const {createOwnerConfirmation}=require("./owner-confirmation.js");
const {createEvidenceProducer}=require("./evidence.js");
const {boundedPool,transactionContext,checkRole,S,must}=require("./database.js");
async function createTaskRuntime({config,connections,logins,ownerBrowser,dedicatedBinding}){
 must(connections&&logins&&new Set([logins.runtime,logins.owner,logins.observer]).size===3,"SEPARATE_LOGINS");
 const runtime=boundedPool(connections.runtime),owner=boundedPool(connections.owner),observer=boundedPool(connections.observer);
 async function close(){await Promise.allSettled([runtime.end(),owner.end(),observer.end()]);}
 try{
  await checkRole(runtime,"runtime",logins.runtime);await checkRole(owner,"owner",logins.owner);await checkRole(observer,"observer",logins.observer);
  const epoch=(await runtime.query("SELECT mode,epoch FROM "+S+".authority WHERE singleton=true")).rows;must(epoch.length===1&&epoch[0].mode==="TASK","LEGACY_AUTHORITY");
  const cfg=Object.freeze({...config,taskReadScope:"pocket.task-stewardship.read",taskWriteScope:"pocket.task-stewardship.write"});
  must(new Set([cfg.readScope,cfg.writeScope,cfg.taskReadScope,cfg.taskWriteScope]).size===4,"SCOPE_CONFIG");
  const tx=transactionContext(runtime),policy=createProductionPolicy({pool:tx.pool,config:cfg}),claims=new WeakMap(),ownerAuth=new WeakMap();
  const verifier=createProjectDocumentsJwtTokenVerifier(cfg,{requireRs256:true,verifiedSubjectObserver:(a,v)=>claims.set(a,v)});
  async function resolve(a){
   const v=claims.get(a);must(v&&v.issuer===cfg.issuer&&v.audience===cfg.audience&&v.resourceUrl===cfg.resourceUrl&&v.expiresAt>Date.now()/1000&&v.subject&&!v.subject.endsWith("@clients")&&(v.tokenUse===undefined||v.tokenUse==="access"),"AUTH");
   const ids=[v.signedClientId,v.authorizedParty].filter(x=>x!==undefined);must(ids.length>0&&ids.every(x=>typeof x==="string"&&x.length>0&&x===ids[0]),"CLIENT_ID");
   const grants=[v.grantType,v.oauthGrantType].filter(x=>x!==undefined);must(grants.every(x=>["authorization_code","refresh_token"].includes(x)&&x===grants[0]),"GRANT");
   const actor=await policy.resolveIdentity({issuer:v.issuer,subject:v.subject,client:ids[0],audience:v.audience,resourceUrl:v.resourceUrl});
   must(actor&&actor.role!=="owner","MCP_IDENTITY");
   const legacy=hasScope(a,cfg.readScope)||hasScope(a,cfg.writeScope),task=hasScope(a,cfg.taskReadScope)||hasScope(a,cfg.taskWriteScope);
   must(!(actor.role==="worker"&&(legacy||!task)),"WORKER_LEGACY");
   return {...actor,expiresAt:v.expiresAt*1000};
  }
  const tokenVerifier={async verifyAccessToken(token){const a=await verifier.verifyAccessToken(token);await resolve(a);return a;}};
  // Historical combined application is retained for the existing fictional witness.
  // The live operator must pass the reviewed dedicated binding.
  const dedicated=dedicatedBinding?createDedicatedConnection({config:cfg,legacyConfig:dedicatedBinding.legacyConfig,registrations:dedicatedBinding.registrations,policy}):null;
  const authenticate=a=>ownerAuth.has(a)?ownerAuth.get(a):dedicated?dedicated.authenticate(a):resolve(a);
  const service=makeService({pool:tx.pool,authenticate,policy});
  const app=dedicated?dedicated.application(service,authenticate):createProjectDocumentsApplication({config:cfg,store:createProjectDocumentsPostgresStore({pool:runtime}),tokenVerifier,taskSurface:createTaskSurface({service,config:cfg,authenticate})});
  const runOwner=(p,action)=>tx.run(async()=>{
   const a=Object.freeze({});ownerAuth.set(a,{principal:p.owner,role:"owner",expiresAt:p.expiresAt});
   try{return await service.mutate(a,{task:p.task,operation:p.operation,action,revision:p.revision,...(action==="approve"?{scopeHash:p.scopeHash,consent:p.consent}:{})});}
   finally{ownerAuth.delete(a);}
  });
  const ceremony=createOwnerConfirmation({pool:owner,origin:ownerBrowser.origin,rpID:ownerBrowser.rpID,resolveOwnerSession:ownerBrowser.resolveOwnerSession,approveOwner:p=>runOwner(p,"approve"),withdrawOwner:p=>runOwner(p,"revoke")});
  return Object.freeze({matches:app.matches,handle:(req,res)=>tx.run(()=>app.handle(req,res)),metadataPath:app.metadataPath,mcpRoot:app.mcpRoot,ownerCeremony:ceremony,evidenceProducer:createEvidenceProducer({pool:observer}),close});
 }catch(e){await close();throw e;}
}
module.exports={createTaskRuntime};
