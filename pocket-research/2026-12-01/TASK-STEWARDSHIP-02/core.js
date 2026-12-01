"use strict";
// Isolated candidate. No live MCP registration, migration, provider operation or credential creation.
const {createHash,randomUUID}=require("node:crypto");
const S="task_stewardship_02";
const LOCK=1297181512;
function deny(code){const e=new Error(code);e.code=code;throw e;}
function ok(v,code="INVALID"){if(!v)deny(code);}
function canonical(v){
  if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
  if(v&&typeof v==="object")return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
  return JSON.stringify(v);
}
const hash=v=>createHash("sha256").update(canonical(v)).digest("hex");
const id=v=>typeof v==="string"&&/^[a-z][a-z0-9-]{0,63}$/.test(v);
const taskId=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(v);
const depResource=v=>"dependency/"+hash(v);
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const ref=v=>typeof v==="string"&&/^[a-z0-9][a-z0-9._-]{0,127}$/.test(v)&&v!=="."&&v!=="..";
const resource=v=>typeof v==="string"&&v.length<=300&&/^(repo|provider|ci|credential|data|dependency)\//.test(v)&&v.split("/").every(ref)&&v.split("/").length>=2;
const prefix=(a,b)=>a===b||b.startsWith(a+"/");
const overlap=(a,b)=>prefix(a,b)||prefix(b,a);
const collision=(a,b)=>overlap(a.resource,b.resource)&&(a.mode==="write"||b.mode==="write");
function keys(o,required,optional=[]){
  ok(o&&typeof o==="object"&&!Array.isArray(o)&&required.every(k=>Object.hasOwn(o,k))&&Object.keys(o).every(k=>required.includes(k)||optional.includes(k)));
}
const validTime=v=>typeof v==="string"&&Number.isFinite(Date.parse(v));
function approval(a){
  keys(a,["owner","steward","worker","environment","capability","deadline","resources","operations","dependencies","temporaryNamespace","protected","execution"]);
  ok([a.owner,a.steward,a.environment,a.capability].every(id)&&a.owner!==a.steward&&validTime(a.deadline)&&["steward","worker"].includes(a.execution)&&(a.execution==="worker"?id(a.worker)&&a.worker!==a.owner&&a.worker!==a.steward:a.worker===null));
  ok(Array.isArray(a.resources)&&a.resources.length>0&&a.resources.length<=32);
  const seen=new Set();
  for(const r of a.resources){keys(r,["resource","mode"]);ok(resource(r.resource)&&["read","write"].includes(r.mode)&&!seen.has(r.resource));seen.add(r.resource);}
  ok(Array.isArray(a.protected)&&a.protected.every(resource)&&Array.isArray(a.operations)&&a.operations.length>0&&a.operations.length<=32);
  for(const o of a.operations){keys(o,["verb","resource"]);ok(id(o.verb)&&o.verb!=="cleanup"&&resource(o.resource)&&a.resources.some(r=>r.mode==="write"&&prefix(r.resource,o.resource))&&!a.protected.some(p=>overlap(p,o.resource)));}
  ok(a.temporaryNamespace===null||(a.execution==="worker"&&resource(a.temporaryNamespace)&&a.temporaryNamespace.startsWith("provider/")&&a.resources.some(r=>r.mode==="write"&&prefix(r.resource,a.temporaryNamespace))&&!a.protected.some(p=>overlap(p,a.temporaryNamespace))));
  ok(Array.isArray(a.dependencies)&&a.dependencies.length<=32);
  for(const d of a.dependencies){keys(d,["task","revision"]);ok(taskId(d.task)&&Number.isSafeInteger(d.revision)&&d.revision>0&&a.resources.some(r=>r.resource===depResource(d.task)&&r.mode==="read"));}
  return a;
}

const hex=v=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v);
const number=v=>Number.isSafeInteger(v)&&v>=0;
const n=v=>{const x=Number(v);ok(number(x),"UNSAFE_REVISION");return x;};
const textRef=v=>typeof v==="string"&&v.length>0&&v.length<=240&&/^[A-Za-z0-9._:/-]+$/.test(v);
const activeStates=["CLAIMED","HANDED_OFF","REDEEMED","UNDERWAY","HOLD"];
const summary=t=>({task:t.id,revision:n(t.revision),generation:n(t.generation),state:t.state,result:t.result??null});
const full=t=>({...summary(t),claim:t.claim??null,briefRef:t.brief_ref,briefDigest:t.brief_digest,scopeHash:t.scope_hash});
const workerView=t=>({...summary(t),invocation:t.delegation?.invocation??null});
const shapes={
 prepare:["briefDigest"],approve:["revision","scopeHash","consent"],claim:["revision"],revoke:["revision"],
 checkpoint:["revision","claim","generation","evidence"],delegate:["revision","claim","generation"],
 redeem:["revision","claim","generation","invocation"],start:["revision","claim","generation","invocation","evidence"],
 hold:["revision","claim","generation"],"cancel-unredeemed":["revision","claim","generation","evidence"],
 "bind-cleanup":["revision","claim","generation","resource","evidence"],
 return:["revision","claim","generation","invocation","evidence","result"],
 "steward-return":["revision","claim","generation","evidence","result"],"recover-return":["revision","claim","generation","evidence"],
 close:["revision","claim","generation","evidence"]
};
const workerActions=new Set(["redeem","start","return"]);
const ownerActions=new Set(["approve","revoke"]);
function makeService({pool,authenticate,policy}){
 ok(pool&&typeof pool.connect==="function"&&typeof authenticate==="function"&&policy&&
 ["resolveBrief","confirmOwner","isConsentCurrent","allowedTasks","verifyEvidence"].every(k=>typeof policy[k]==="function"));
 async function actor(auth){
   let a;try{a=await authenticate(auth);}catch{deny("AUTH");}
   ok(a&&id(a.principal)&&["owner","steward","worker"].includes(a.role)&&Number.isFinite(a.expiresAt)&&a.expiresAt>Date.now(),"AUTH");
   return a;
 }
 async function tx(auth,fn){
   const initial=await actor(auth),c=await pool.connect();let discard=false;
   try{
     await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
     await c.query("SET LOCAL lock_timeout='5s'");await c.query("SET LOCAL statement_timeout='10s'");
     await c.query("SELECT pg_advisory_xact_lock($1)",[LOCK]);
     const a=await actor(auth);ok(a.principal===initial.principal&&a.role===initial.role,"AUTH_CHANGED");
     const epoch=await c.query("SELECT mode FROM "+S+".authority WHERE singleton=true");
     ok(epoch.rowCount===1&&epoch.rows[0].mode==="TASK","LEGACY_AUTHORITY");
     const value=await fn(c,a);
     const finalActor=await actor(auth);ok(finalActor.principal===a.principal&&finalActor.role===a.role&&a.expiresAt>Date.now(),"AUTH_CHANGED");
     await c.query("COMMIT");return value;
   }catch(e){try{await c.query("ROLLBACK");}catch{discard=true;}throw e;}finally{c.release(discard);}
 }
 async function allowed(a,task){const ids=await policy.allowedTasks(a);ok(Array.isArray(ids)&&ids.length<=10000&&ids.every(taskId),"AUTH");if(task!==undefined)ok(ids.includes(task),"AUTH");return ids;}
 async function get(c,task){
   const r=await c.query("SELECT * FROM "+S+".task WHERE id=$1 FOR UPDATE",[task]);ok(r.rowCount===1,"NOT_FOUND");
   const t=r.rows[0];approval(t.approval);ok(hash(t.approval)===t.scope_hash,"SCOPE_DRIFT");return t;
 }
 function authFor(t,a,role){ok(a.role===role&&t.approval[role]===a.principal&&a.expiresAt>Date.now(),"AUTH");}
 async function brief(t,actor){
   const b=await policy.resolveBrief(t.id,t.brief_digest,actor);
   ok(b&&b.briefRef===t.brief_ref&&b.briefDigest===t.brief_digest&&hash(approval(b.approval))===t.scope_hash,"POLICY_DRIFT");
 }
 async function dependencies(c,t){
   for(const d of t.approval.dependencies){
     const r=await c.query("SELECT revision,state,result,approved FROM "+S+".task WHERE id=$1",[d.task]);
     ok(r.rowCount===1&&n(r.rows[0].revision)===d.revision&&r.rows[0].state==="CLOSED"&&r.rows[0].result==="PASS"&&r.rows[0].approved,"DEPENDENCY");
   }
 }
 async function consentCurrent(t,a){ok(await policy.isConsentCurrent({task:t.id,consent:t.consent_ref,scopeHash:t.scope_hash,briefDigest:t.brief_digest,actor:a.principal})===true,"CONSENT_WITHDRAWN");}
 async function live(c,t,a){
   ok(t.approved&&t.consent_ref&&Date.parse(t.approval.deadline)>Date.now()&&activeStates.includes(t.state)&&t.state!=="HOLD","NOT_LIVE");
   await brief(t,a);await consentCurrent(t,a);await dependencies(c,t);
   const r=await c.query("SELECT 1 FROM "+S+".consent WHERE task_id=$1 AND consent_ref=$2 AND scope_hash=$3",[t.id,t.consent_ref,t.scope_hash]);
   ok(r.rowCount===1,"NO_CONSENT");
 }
 function generation(t,x){ok(uuid(x.claim)&&x.claim===t.claim&&x.generation===n(t.generation),"STALE_CLAIM");}
 function invocation(t,x){ok(t.delegation&&uuid(x.invocation)&&x.invocation===t.delegation.invocation,"STALE_INVOCATION");}
 async function evidence(t,a,type,x){
   ok(textRef(x.evidence),"EVIDENCE");
   ok(await policy.verifyEvidence({type,task:t.id,generation:n(t.generation),claim:t.claim,invocation:t.delegation?.invocation??null,scopeHash:t.scope_hash,resource:x.resource??null,evidence:x.evidence,actor:a.principal,result:x.result??null})===true,"EVIDENCE_UNVERIFIED");
 }
 async function save(c,t,changes){
   Object.assign(t,changes);
   const r=await c.query("UPDATE "+S+".task SET revision=revision+1,generation=$2,approved=$3,state=$4,claim=$5,delegation=$6,receipt=$7,checkpoint=$8,result=$9,consent_ref=$10 WHERE id=$1 AND revision=$11 RETURNING revision",[t.id,t.generation,t.approved,t.state,t.claim,t.delegation,t.receipt,t.checkpoint,t.result,t.consent_ref,t.revision]);
   ok(r.rowCount===1,"REVISION");t.revision=r.rows[0].revision;
 }
 async function audit(c,t,a,x,before,response){
   await c.query("INSERT INTO "+S+".audit(operation,task_id,actor,role,action,request_hash,before_revision,after_revision,response) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",[x.operation,t.id,a.principal,a.role,x.action,hash(x),before,t.revision,response]);
 }
 async function mutate(auth,x){
   ok(x&&typeof x.action==="string"&&Object.hasOwn(shapes,x.action),"UNKNOWN_ACTION");
   keys(x,["task","operation","action",...shapes[x.action]]);
   ok(taskId(x.task)&&uuid(x.operation)&&(!Object.hasOwn(x,"revision")||number(x.revision)&&x.revision>0));
   return tx(auth,async(c,a)=>{
     const role=ownerActions.has(x.action)?"owner":workerActions.has(x.action)?"worker":"steward";
     ok(a.role===role,"AUTH");await allowed(a,x.task);
     const prior=await c.query("SELECT * FROM "+S+".audit WHERE operation=$1",[x.operation]);
     if(prior.rowCount){
       const p=prior.rows[0];ok(p.actor===a.principal&&p.role===a.role&&p.task_id===x.task&&p.action===x.action&&p.request_hash===hash(x),"OPERATION_CONFLICT");
       const t=await get(c,x.task);authFor(t,a,role);
       return {historical:true,original:p.response,current:summary(t)};
     }
     if(x.action==="prepare"){
       ok(hex(x.briefDigest));
       const b=await policy.resolveBrief(x.task,x.briefDigest,a);
       ok(b&&b.briefDigest===x.briefDigest&&textRef(b.briefRef),"BRIEF_UNVERIFIED");
       const sc=approval(b.approval);ok(sc.steward===a.principal,"AUTH");ok(!sc.dependencies.some(d=>d.task===x.task)&&!sc.resources.some(r=>r.resource===depResource(x.task)),"SELF_DEPENDENCY");
       // Scope, resource aliases and protected areas originate in reviewed server policy, never request fields.
       const r=await c.query("INSERT INTO "+S+".task(id,brief_ref,brief_digest,approval,scope_hash,approved,state) VALUES($1,$2,$3,$4,$5,false,'PREPARED') RETURNING *",[x.task,b.briefRef,b.briefDigest,sc,hash(sc)]);
       const t=r.rows[0],response=full(t);await audit(c,t,a,x,0,response);return response;
     }
     const t=await get(c,x.task),before=n(t.revision);authFor(t,a,role);
     ok(x.revision===before,"REVISION");
     if(x.action==="approve"){
       ok(t.state==="PREPARED"&&!t.approved&&x.scopeHash===t.scope_hash&&textRef(x.consent)&&Date.parse(t.approval.deadline)>Date.now(),"NOT_PREPARED");
       await brief(t,a);
       ok(await policy.confirmOwner({task:t.id,briefDigest:t.brief_digest,scopeHash:t.scope_hash,revision:before,generation:n(t.generation),consent:x.consent,owner:a.principal,deadline:t.approval.deadline})===true,"CONSENT_UNVERIFIED");
       await c.query("INSERT INTO "+S+".consent(task_id,consent_ref,owner,scope_hash,brief_digest,task_revision) VALUES($1,$2,$3,$4,$5,$6)",[t.id,x.consent,a.principal,t.scope_hash,t.brief_digest,before]);
       await save(c,t,{state:"READY",approved:true,consent_ref:x.consent});
     }else if(x.action==="claim"){
       ok(t.state==="READY"&&t.approved&&t.consent_ref&&Date.parse(t.approval.deadline)>Date.now(),"NOT_READY");
       await brief(t,a);await consentCurrent(t,a);await dependencies(c,t);
       const active=(await c.query("SELECT task_id,resource,mode FROM "+S+".reservation")).rows;
       ok(new Set(active.map(r=>r.task_id)).size<2,"CAPACITY");
       const requested=[...t.approval.resources,{resource:depResource(t.id),mode:"write"}];
       ok(!requested.some(r=>active.some(q=>collision(r,q))),"RESOURCE_CONFLICT");
       for(const r of requested)await c.query("INSERT INTO "+S+".reservation(task_id,resource,mode) VALUES($1,$2,$3)",[t.id,r.resource,r.mode]);
       await save(c,t,{state:"CLAIMED",generation:n(t.generation)+1,claim:randomUUID()});
     }else if(x.action==="revoke"){
       ok(t.state!=="CLOSED"&&t.approved,"NOT_LIVE");
       // Revocation of a dependency must invalidate new operations; active dependents retain their reservations.
       await save(c,t,{approved:false,state:"HOLD"});
     }else{
       generation(t,x);
       switch(x.action){
         case "checkpoint":
           await live(c,t,a);await evidence(t,a,"checkpoint",x);await save(c,t,{checkpoint:x.evidence});break;
         case "delegate":
           await live(c,t,a);ok(t.approval.execution==="worker"&&t.state==="CLAIMED"&&!t.delegation,"NOT_DELEGATABLE");
           await save(c,t,{state:"HANDED_OFF",delegation:{invocation:randomUUID(),redeemed:false,started:false,cancelled:false,cleanup:[]}});break;
         case "redeem":
           await live(c,t,a);invocation(t,x);ok(t.state==="HANDED_OFF"&&!t.delegation.redeemed&&!t.delegation.cancelled,"ALREADY_REDEEMED");
           await save(c,t,{state:"REDEEMED",delegation:{...t.delegation,redeemed:true}});break;
         case "start":
           await live(c,t,a);invocation(t,x);ok(t.state==="REDEEMED"&&t.delegation.redeemed&&!t.delegation.started,"NOT_REDEEMED");
           await evidence(t,a,"actual-start",x);await save(c,t,{state:"UNDERWAY",delegation:{...t.delegation,started:true,startEvidence:x.evidence}});break;
         case "hold":
           ok(activeStates.includes(t.state)&&t.state!=="HOLD","NOT_LIVE");await save(c,t,{state:"HOLD"});break;
         case "cancel-unredeemed":
           ok(["HANDED_OFF","HOLD"].includes(t.state)&&t.delegation&&!t.delegation.redeemed&&!t.delegation.cancelled&&!t.receipt,"CANNOT_CANCEL");
           await evidence(t,a,"unredeemed-cessation",x);
           await save(c,t,{state:"HOLD",approved:false,delegation:{...t.delegation,cancelled:true},receipt:{result:"STOP",evidence:x.evidence,ceased:true}});break;
         case "bind-cleanup":
           ok(["REDEEMED","UNDERWAY","HOLD"].includes(t.state)&&t.delegation?.redeemed&&resource(x.resource),"CLEANUP_SCOPE");
           ok(t.approval.temporaryNamespace&&x.resource!==t.approval.temporaryNamespace&&prefix(t.approval.temporaryNamespace,x.resource)&&!t.approval.protected.some(p=>overlap(p,x.resource)),"CLEANUP_SCOPE");
           ok(!t.delegation.cleanup.some(r=>r.resource===x.resource)&&t.delegation.cleanup.length<8,"CLEANUP_DUPLICATE");
           await evidence(t,a,"independent-temporary-resource",x);
           await save(c,t,{delegation:{...t.delegation,cleanup:[...t.delegation.cleanup,{resource:x.resource,evidence:x.evidence}]}});break;
         case "return":
           invocation(t,x);ok(t.delegation.redeemed&&["REDEEMED","UNDERWAY","HOLD"].includes(t.state)&&!t.receipt&&["PASS","FAIL","STOP"].includes(x.result)&&!(x.result==="PASS"&&!t.delegation.started),"BAD_RETURN");
           await evidence(t,a,"worker-cessation",x);
           await save(c,t,{state:"HOLD",receipt:{ceased:true,result:x.result,evidence:x.evidence}});break;
         case "steward-return":
           ok(t.approval.execution==="steward"&&!t.delegation&&["CLAIMED","HOLD"].includes(t.state)&&!t.receipt&&["PASS","FAIL","STOP"].includes(x.result),"BAD_RETURN");
           await evidence(t,a,"steward-cessation",x);await save(c,t,{state:"HOLD",receipt:{ceased:true,result:x.result,evidence:x.evidence}});break;
         case "recover-return":
           ok(t.state==="HOLD"&&t.delegation?.redeemed&&!t.receipt,"RECOVERY_HOLD_REQUIRED");await evidence(t,a,"independent-worker-cessation",x);
           await save(c,t,{state:"HOLD",receipt:{ceased:true,result:"STOP",evidence:x.evidence}});break;
         case "close":
           ok(t.state==="HOLD"&&t.receipt?.ceased===true&&x.evidence!==t.receipt.evidence,"RECONCILIATION_REQUIRED");
           await evidence(t,a,"independent-reconciliation",x);
           await c.query("DELETE FROM "+S+".reservation WHERE task_id=$1",[t.id]);
           await save(c,t,{state:"CLOSED",result:t.receipt.result,checkpoint:x.evidence});break;
         default:deny("UNKNOWN_ACTION");
       }
     }
     const response=role==="worker"?workerView(t):full(t);
     if(x.action==="delegate")response.invocation=t.delegation.invocation;
     if(x.action==="redeem")Object.assign(response,{scopeHash:t.scope_hash,deadline:t.approval.deadline,environment:t.approval.environment,capability:t.approval.capability,operations:t.approval.operations});
     await audit(c,t,a,x,before,response);return response;
   });
 }
 async function check(auth,x){
   keys(x,["task","claim","generation","invocation","verb","resource"]);ok(taskId(x.task)&&id(x.verb)&&resource(x.resource));
   return tx(auth,async(c,a)=>{
     await allowed(a,x.task);const t=await get(c,x.task);generation(t,x);invocation(t,x);ok(t.state!=="CLOSED","NOT_LIVE");
     if(x.verb==="cleanup"){
       ok(a.role==="steward"||a.role==="worker","AUTH");authFor(t,a,a.role);
       if(a.role==="worker")ok(!t.receipt&&t.delegation.redeemed,"NOT_LIVE");
       ok(t.delegation.cleanup.some(r=>r.resource===x.resource)&&!t.approval.protected.some(p=>overlap(p,x.resource)),"CLEANUP_SCOPE");
     }else{
       authFor(t,a,"worker");await live(c,t,a);ok(t.state==="UNDERWAY"&&t.delegation.started&&!t.receipt&&t.approval.operations.some(o=>o.verb===x.verb&&o.resource===x.resource),"OPERATION_SCOPE");
     }
     return {task:t.id,generation:n(t.generation),invocation:x.invocation,allowed:true,verb:x.verb,resource:x.resource,deadline:t.approval.deadline};
   });
 }
 async function stewardCheck(auth,x){
   keys(x,["task","claim","generation","verb","resource"]);ok(taskId(x.task)&&id(x.verb)&&resource(x.resource));
   return tx(auth,async(c,a)=>{await allowed(a,x.task);const t=await get(c,x.task);authFor(t,a,"steward");generation(t,x);await live(c,t,a);ok(t.approval.execution==="steward"&&t.state==="CLAIMED"&&!t.delegation&&t.approval.operations.some(o=>o.verb===x.verb&&o.resource===x.resource),"OPERATION_SCOPE");return {task:t.id,generation:n(t.generation),allowed:true,verb:x.verb,resource:x.resource,deadline:t.approval.deadline};});
 }
 async function read(auth,x){
   keys(x,["task"]);ok(taskId(x.task));
   return tx(auth,async(c,a)=>{ok(a.role!=="worker","AUTH");await allowed(a,x.task);const t=await get(c,x.task);authFor(t,a,a.role);return full(t);});
 }
 async function view(auth,x){
   keys(x,["limit"],["after"]);ok(Number.isInteger(x.limit)&&x.limit>=1&&x.limit<=50&&(!x.after||taskId(x.after)));
   return tx(auth,async(c,a)=>{
     ok(a.role!=="worker","AUTH");
     const visible=await allowed(a);const r=await c.query("SELECT id,revision,generation,state,result FROM "+S+".task WHERE approval->>$1=$2 AND id=ANY($3::text[]) AND id COLLATE \"C\">$4 ORDER BY id COLLATE \"C\" LIMIT $5",[a.role,a.principal,visible,x.after??"",x.limit+1]);
     const rows=r.rows.slice(0,x.limit);return {tasks:rows.map(summary),next:r.rows.length>x.limit?rows.at(-1).id:null,asOf:new Date().toISOString(),snapshot:false};
   });
 }
 async function receipt(auth,x){
   keys(x,["task","operation"]);ok(taskId(x.task)&&uuid(x.operation));
   return tx(auth,async(c,a)=>{
     await allowed(a,x.task);const t=await get(c,x.task);authFor(t,a,a.role);
     const r=await c.query("SELECT response,action,actor,role,after_revision FROM "+S+".audit WHERE operation=$1 AND task_id=$2",[x.operation,x.task]);
     ok(r.rowCount===1&&r.rows[0].actor===a.principal&&r.rows[0].role===a.role,"NOT_FOUND");
     return {historical:true,action:r.rows[0].action,original:r.rows[0].response,current:summary(t)};
   });
 }
 return Object.freeze({mutate,check,stewardCheck,read,view,receipt});
}
module.exports=Object.freeze({makeService,approval,hash,LOCK,S,shapes,depResource});
