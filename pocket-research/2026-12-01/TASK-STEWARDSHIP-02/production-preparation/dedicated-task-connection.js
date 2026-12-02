"use strict";
// Dormant dedicated resource boundary. Reuses verified JOSE, MCP and task policy.
// No registration, credential loading, network listener or automatic activation.
const {createProjectDocumentsJwtTokenVerifier}=require("../../../../sync-service/pocket-project-documents-auth.js");
const {createProjectDocumentsApplication}=require("../../../../sync-service/pocket-project-documents-application.js");
const {createTaskSurface}=require("../surface.js");
const {must}=require("./database.js");
const READ="pocket.task-stewardship.read",WRITE="pocket.task-stewardship.write";
const ROOT="/task-stewardship/mcp",LEGACY_ROOT="/project-docs/mcp";
const allowedScopes=new Set([READ,WRITE,"openid","profile","email"]);
const text=x=>typeof x==="string"&&x.length>0&&x.length<=512&&x===x.trim();
function exactResource(cfg,root){
 const u=new URL(cfg.resourceUrl);
 must(u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname===root&&u.href===cfg.resourceUrl&&cfg.mcpRoot===root,"RESOURCE");
 must(cfg.audience===cfg.resourceUrl&&cfg.resourceMetadataUrl===u.origin+"/.well-known/oauth-protected-resource"+root,"AUDIENCE");
 return u;
}
function validateBinding(config,legacyConfig,registrations){
 const task=exactResource(config,ROOT),legacy=exactResource(legacyConfig,LEGACY_ROOT);
 must(task.origin===legacy.origin&&config.audience!==legacyConfig.audience&&config.issuer===legacyConfig.issuer&&config.jwksUrl===legacyConfig.jwksUrl,"DISTINCT_RESOURCE");
 must(legacyConfig.readScope==="pocket.project-documents.read"&&legacyConfig.writeScope==="pocket.project-documents.write"&&config.readScope===legacyConfig.readScope&&config.writeScope===legacyConfig.writeScope,"LEGACY_SCOPE");
 const issuer=new URL(config.issuer),jwks=new URL(config.jwksUrl);
 must(issuer.protocol==="https:"&&issuer.pathname==="/"&&issuer.href===config.issuer&&!issuer.username&&!issuer.password&&!issuer.search&&!issuer.hash&&jwks.protocol==="https:"&&jwks.origin===issuer.origin&&!jwks.username&&!jwks.password&&!jwks.search&&!jwks.hash,"ISSUER");
 must(Array.isArray(registrations)&&registrations.length===2&&new Set(registrations.map(x=>x.role)).size===2&&new Set(registrations.map(x=>x.clientId)).size===2&&new Set(registrations.map(x=>x.principal)).size===2&&registrations.every(r=>r&&["steward","worker"].includes(r.role)&&text(r.subject)&&!r.subject.toLowerCase().endsWith("@clients")&&text(r.clientId)&&text(r.principal)&&r.delegatedOnly===true&&r.machineDisabled===true),"CLIENT_MANIFEST");
 return Object.freeze(registrations.map(r=>Object.freeze({role:r.role,clientId:r.clientId,subject:r.subject,principal:r.principal})));
}
function createDedicatedConnection({config,legacyConfig,registrations,policy}){
 const expected=validateBinding(config,legacyConfig,registrations);
 must(policy&&typeof policy.resolveIdentity==="function","POLICY");
 const cfg=Object.freeze({...config,taskReadScope:READ,taskWriteScope:WRITE});
 const claims=new WeakMap();
 const verifier=createProjectDocumentsJwtTokenVerifier(cfg,{requireRs256:true,verifiedSubjectObserver:(a,v)=>claims.set(a,v)});
 async function authenticate(a){
  const v=claims.get(a);
  must(v&&v.issuer===cfg.issuer&&v.audience===cfg.audience&&v.resourceUrl===cfg.resourceUrl&&v.expiresAt>Date.now()/1000&&text(v.subject)&&!v.subject.toLowerCase().endsWith("@clients")&&(v.tokenUse===undefined||v.tokenUse==="access"),"AUTH");
  const ids=[v.signedClientId,v.authorizedParty].filter(x=>x!==undefined);
  must(ids.length>0&&ids.every(x=>text(x)&&x===ids[0]),"CLIENT");
  const grants=[v.grantType,v.oauthGrantType].filter(x=>x!==undefined);
  must(grants.every(x=>["authorization_code","refresh_token"].includes(x)&&x===grants[0]),"GRANT");
  must(Array.isArray(a.scopes)&&a.scopes.every(x=>allowedScopes.has(x))&&(a.scopes.includes(READ)||a.scopes.includes(WRITE)),"TASK_SCOPE");
  const r=expected.find(x=>x.clientId===ids[0]&&x.subject===v.subject);
  must(r,"REGISTRATION");
  const actor=await policy.resolveIdentity({issuer:v.issuer,subject:v.subject,client:ids[0],audience:v.audience,resourceUrl:v.resourceUrl});
  must(actor&&actor.role===r.role&&actor.principal===r.principal,"POLICY_IDENTITY");
  return {...actor,expiresAt:v.expiresAt*1000};
 }
 const tokenVerifier=Object.freeze({async verifyAccessToken(token){const a=await verifier.verifyAccessToken(token);await authenticate(a);return a;}});
 // Existing transport requires a store interface. This is a deny-only adapter;
 // no legacy store, DB credential or generic document capability is attached.
 const deny=()=>{throw Error("LEGACY_DENIED");};
 const store=Object.freeze({list:deny,read:deny,create:deny,update:deny});
 function application(service,authenticateService=authenticate){
  const surface=createTaskSurface({service,config:cfg,authenticate:authenticateService});
  // Transport advertises readScope/writeScope itself. No duplicate scopes.
  // Never expose legacy definitions, regardless of token, role or future scope.
  const taskSurface=Object.freeze({...surface,scopes:Object.freeze([]),legacyAllowed:()=>false});
  const transportConfig=Object.freeze({...cfg,readScope:READ,writeScope:WRITE});
  return createProjectDocumentsApplication({config:transportConfig,store,tokenVerifier,taskSurface});
 }
 async function check(token){
  try{const a=await tokenVerifier.verifyAccessToken(token);must(a.scopes.includes(READ)&&a.scopes.includes(WRITE),"TASK_SCOPE");return Object.freeze({result:"PASS"});}
  catch{return Object.freeze({result:"DENY"});}
 }
 return Object.freeze({authenticate,tokenVerifier,application,check});
}
function createStrictLegacyVerifier(config){
 // Opt-in only for dedicated composition; the existing production runtime default is unchanged.
 exactResource(config,LEGACY_ROOT);
 const claims=new WeakMap();
 const verifier=createProjectDocumentsJwtTokenVerifier(config,{requireRs256:true,verifiedSubjectObserver:(a,v)=>claims.set(a,v)});
 return Object.freeze({async verifyAccessToken(token){
  const a=await verifier.verifyAccessToken(token),v=claims.get(a);
  must(v&&v.audience===config.audience&&v.issuer===config.issuer&&v.resourceUrl===config.resourceUrl&&!a.scopes.includes(READ)&&!a.scopes.includes(WRITE),"LEGACY_BOUNDARY");
  return a;
 }});
}
module.exports=Object.freeze({createDedicatedConnection,createStrictLegacyVerifier,validateBinding,READ,WRITE,ROOT});
