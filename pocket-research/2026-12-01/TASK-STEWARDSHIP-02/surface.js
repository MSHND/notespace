"use strict";
// Dormant opt-in integration. Only server composition may supply policy and verified claims.
const {createProjectDocumentsJwtTokenVerifier,hasScope}=require("../../../sync-service/pocket-project-documents-auth.js");
const {createProjectDocumentsApplication}=require("../../../sync-service/pocket-project-documents-application.js");
const {makeService,shapes}=require("./core.js");
const {z}=require("zod/v4");
const task=z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),uuid=z.string().uuid(),
 rev=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),gen=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
 digest=z.string().regex(/^[0-9a-f]{64}$/),r=z.string().min(1).max(300);
const field={briefDigest:digest,scopeHash:digest,revision:rev,generation:gen,claim:uuid,invocation:uuid,consent:r,evidence:r,resource:r,result:z.enum(["PASS","FAIL","STOP"])};
const schemas={
 task_read:z.object({task}).strict(),
 task_view:z.object({limit:z.number().int().min(1).max(50),after:task.optional()}).strict(),
 task_transition:z.discriminatedUnion("action",Object.entries(shapes).filter(([a])=>!["redeem","start","return"].includes(a)).map(([action,fields])=>z.object({task,operation:uuid,action:z.literal(action),...Object.fromEntries(fields.map(k=>[k,field[k]]))}).strict())),
 worker_transition:z.discriminatedUnion("action",["redeem","start","return"].map(action=>z.object({task,operation:uuid,action:z.literal(action),...Object.fromEntries(shapes[action].map(k=>[k,field[k]]))}).strict())),
 task_check:z.object({task,claim:uuid,generation:gen,verb:r,resource:r}).strict(),
 worker_check:z.object({task,claim:uuid,generation:gen,invocation:uuid,verb:r,resource:r}).strict(),
 task_receipt:z.object({task,operation:uuid}).strict()
};
const names=Object.keys(schemas);
function createTaskSurface({service,config,authenticate}){
 const readOnly=new Set(["task_read","task_view","task_check","worker_check","task_receipt"]);
 const isTask=a=>hasScope(a,config.taskReadScope)||hasScope(a,config.taskWriteScope);
 const roleNames={owner:new Set(["task_read","task_view","task_transition","task_receipt"]),steward:new Set(["task_read","task_view","task_transition","task_check","worker_check","task_receipt"]),worker:new Set(["worker_transition","worker_check","task_receipt"])};
 return Object.freeze({
   legacyAllowed(authInfo){return !isTask(authInfo);},
   scopes:[config.taskReadScope,config.taskWriteScope],
   async definitions(authInfo){
     if(!isTask(authInfo))return [];
     let actor;try{actor=await authenticate(authInfo);}catch{return [];}
     return names.filter(name=>roleNames[actor.role]?.has(name)&&hasScope(authInfo,readOnly.has(name)?config.taskReadScope:config.taskWriteScope)).map(name=>({
       name,description:"Scoped task operation; server enforces authenticated role, exact consent and current authority.",
       inputSchema:{...z.toJSONSchema(schemas[name]),type:"object"},annotations:{readOnlyHint:readOnly.has(name),destructiveHint:!readOnly.has(name),idempotentHint:readOnly.has(name),openWorldHint:false},
       securitySchemes:[{type:"oauth2",scopes:[readOnly.has(name)?config.taskReadScope:config.taskWriteScope]}]
     }));
   },
   has(name){return names.includes(name);},
   async call(authInfo,name,args){
     const scope=readOnly.has(name)?config.taskReadScope:config.taskWriteScope;
     if(!names.includes(name)||!hasScope(authInfo,scope))throw Error("AUTH");
     const actor=await authenticate(authInfo);if(!roleNames[actor.role]?.has(name))throw Error("AUTH");
     const value=schemas[name].parse(args);
     switch(name){
       case "task_read":return service.read(authInfo,value);
       case "task_view":return service.view(authInfo,value);
       case "task_transition":case "worker_transition":return service.mutate(authInfo,value);
       case "task_check":return service.stewardCheck(authInfo,value);
       case "worker_check":return service.check(authInfo,value);
       case "task_receipt":return service.receipt(authInfo,value);
       default:throw Error("UNKNOWN_ACTION");
     }
   }
 });
}
function createIsolatedTaskApplication({config,store,pool,policy,enabled=false}){
 // Do not enable in production until actual distinct authenticated clients, owner confirmation,
 // resource policy, privileges, migration and connector discovery are independently verified.
 if(enabled!==true)return createProjectDocumentsApplication({config,store,tokenVerifier:createProjectDocumentsJwtTokenVerifier(config)});
 if(!policy||typeof policy.resolveIdentity!=="function"||[config.readScope,config.writeScope,config.taskReadScope,config.taskWriteScope].some(s=>typeof s!=="string"||!s)||new Set([config.readScope,config.writeScope,config.taskReadScope,config.taskWriteScope]).size!==4)throw Error("TASK_POLICY_REQUIRED");
 const claims=new WeakMap();
 const tokenVerifier=createProjectDocumentsJwtTokenVerifier(config,{requireRs256:true,verifiedSubjectObserver:(a,v)=>claims.set(a,v)});
 const authenticate=async a=>{
   const v=claims.get(a);
   if(!v||v.issuer!==config.issuer||v.audience!==config.audience||v.resourceUrl!==config.resourceUrl||
      typeof v.subject!=="string"||!v.subject||typeof v.signedClientId!=="string"&&typeof v.authorizedParty!=="string"||
      (v.signedClientId&&v.authorizedParty&&v.signedClientId!==v.authorizedParty)||v.expiresAt<=Date.now()/1000)throw Error("AUTH");
   // No subject fallback or caller supplied role. The trusted policy maps exact signed identity and client.
   const result=await policy.resolveIdentity({issuer:v.issuer,subject:v.subject,client:v.signedClientId??v.authorizedParty,audience:v.audience,resourceUrl:v.resourceUrl});
   if(!result)throw Error("AUTH");
   return {principal:result.principal,role:result.role,expiresAt:v.expiresAt*1000};
 };
 const service=makeService({pool,authenticate,policy});
 return createProjectDocumentsApplication({config,store,tokenVerifier,taskSurface:createTaskSurface({service,config,authenticate})});
}
module.exports=Object.freeze({createIsolatedTaskApplication,createTaskSurface,schemas});
