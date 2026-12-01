"use strict";
// Isolated candidate. No live MCP registration, migration, provider operation or credential creation.
const {createHash,randomUUID}=require("node:crypto");
const S="task_stewardship_fixture";
const LOCK=1297181511;
function deny(code){const e=new Error(code);e.code=code;throw e;}
function ok(v,code="INVALID"){if(!v)deny(code);}
function canonical(v){
  if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
  if(v&&typeof v==="object")return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
  return JSON.stringify(v);
}
const hash=v=>createHash("sha256").update(canonical(v)).digest("hex");
const id=v=>typeof v==="string"&&/^[a-z][a-z0-9-]{0,63}$/.test(v);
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
  keys(a,["owner","steward","worker","environment","capability","deadline","resources","operations","dependencies","temporaryNamespace","protected"]);
  ok([a.owner,a.steward,a.worker,a.environment,a.capability].every(id)&&new Set([a.owner,a.steward,a.worker]).size===3&&validTime(a.deadline));
  ok(Array.isArray(a.resources)&&a.resources.length>0&&a.resources.length<=32);
  const seen=new Set();
  for(const r of a.resources){keys(r,["resource","mode"]);ok(resource(r.resource)&&["read","write"].includes(r.mode)&&!seen.has(r.resource));seen.add(r.resource);}
  ok(Array.isArray(a.protected)&&a.protected.every(resource)&&Array.isArray(a.operations)&&a.operations.length>0&&a.operations.length<=32);
  for(const o of a.operations){keys(o,["verb","resource"]);ok(id(o.verb)&&o.verb!=="cleanup"&&resource(o.resource)&&a.resources.some(r=>r.mode==="write"&&prefix(r.resource,o.resource))&&!a.protected.some(p=>overlap(p,o.resource)));}
  ok(a.temporaryNamespace===null||(resource(a.temporaryNamespace)&&a.temporaryNamespace.startsWith("provider/")&&a.resources.some(r=>r.mode==="write"&&prefix(r.resource,a.temporaryNamespace))&&!a.protected.some(p=>overlap(p,a.temporaryNamespace))));
  ok(Array.isArray(a.dependencies)&&a.dependencies.length<=32);
  for(const d of a.dependencies){keys(d,["task","revision"]);ok(id(d.task)&&Number.isSafeInteger(d.revision)&&d.revision>0&&a.resources.some(r=>r.resource==="dependency/"+d.task&&r.mode==="read"));}
  return a;
}
function summary(t){return {task:t.id,revision:t.revision,generation:t.generation,state:t.state,claim:t.claim,scopeHash:t.scope_hash,result:t.result};}
function makeService({pool,authenticate}){
  ok(pool&&typeof pool.connect==="function"&&typeof authenticate==="function");
  // authenticate is a trusted server-side dependency. It must verify signed claims,
  // current expiry, audience, role and principal binding; never accept caller role fields.
  async function actor(token){
    let a;try{a=await authenticate(token);}catch{deny("AUTH");}
    ok(a&&id(a.principal)&&["owner","steward","worker"].includes(a.role)&&Number.isFinite(a.expiresAt)&&a.expiresAt>Date.now(),"AUTH");
    return a;
  }
  async function transaction(fn){
    const c=await pool.connect();let discard=false;
    try{
      await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await c.query("SET LOCAL lock_timeout='5s'");
      await c.query("SET LOCAL statement_timeout='10s'");
      // One short transaction lock in this dedicated schema/database. No lock over external work.
      // READ COMMITTED ensures the query AFTER acquiring the lock sees the prior winner.
      await c.query("SELECT pg_advisory_xact_lock($1)",[LOCK]);
      const result=await fn(c);
      await c.query("COMMIT");return result;
    }catch(e){try{await c.query("ROLLBACK");}catch{discard=true;}throw e;}
    finally{c.release(discard);}
  }
  async function get(c,task){
    const r=await c.query("SELECT *, clock_timestamp() AS now FROM "+S+".task WHERE id=$1 FOR UPDATE",[task]);
    ok(r.rowCount===1,"NOT_FOUND");const t=r.rows[0];approval(t.approval);
    ok(hash(t.approval)===t.scope_hash,"SCOPE_DRIFT");return t;
  }
  function auth(t,a,role){
    ok(a.role===role&&a.principal===t.approval[role]&&a.expiresAt>Date.now(),"AUTH");
  }
  function generation(t,x){ok(uuid(x.claim)&&x.claim===t.claim&&x.generation===t.generation,"STALE_CLAIM");}
  async function dependencies(c,t){
    for(const d of t.approval.dependencies){
      const r=await c.query("SELECT revision,state,result,approved FROM "+S+".task WHERE id=$1",[d.task]);
      ok(r.rowCount===1&&r.rows[0].revision===d.revision&&r.rows[0].state==="CLOSED"&&r.rows[0].result==="PASS"&&r.rows[0].approved,"DEPENDENCY");
    }
  }
  async function live(c,t){ok(t.approved&&["CLAIMED","HANDED_OFF","UNDERWAY"].includes(t.state)&&Date.parse(t.approval.deadline)>Date.now(),"NOT_LIVE");await dependencies(c,t);}
  function invocation(t,x){ok(t.delegation&&uuid(x.invocation)&&x.invocation===t.delegation.invocation,"STALE_INVOCATION");}
  async function save(c,t,values){
    Object.assign(t,values);
    const r=await c.query("UPDATE "+S+".task SET revision=revision+1,generation=$2,approved=$3,state=$4,claim=$5,delegation=$6,receipt=$7,checkpoint=$8,result=$9 WHERE id=$1 AND revision=$10 RETURNING revision",[t.id,t.generation,t.approved,t.state,t.claim,t.delegation,t.receipt,t.checkpoint,t.result,t.revision]);
    ok(r.rowCount===1,"REVISION");t.revision=r.rows[0].revision;
  }
  async function mutate(token,x){
    keys(x,["task","operation","action"],["revision","claim","generation","invocation","note","resource","evidence","result","ceased"]);
    ok(id(x.task)&&uuid(x.operation)&&id(x.action));
    const a=await actor(token);
    return transaction(async c=>{
      const t=await get(c,x.task), before=t.revision;
      const role=x.action==="revoke"?"owner":["redeem","return"].includes(x.action)?"worker":"steward";
      auth(t,a,role);
      const prior=await c.query("SELECT actor,action,request_hash,task_id,after_revision FROM "+S+".audit WHERE operation=$1",[x.operation]);
      if(prior.rowCount){const p=prior.rows[0];ok(p.actor===a.principal&&p.task_id===x.task&&p.action===x.action&&p.request_hash===hash(x),"OPERATION_CONFLICT");return {historical:true,task:t.id,revision:p.after_revision};}
      if(x.action==="claim"){
        ok(x.revision===t.revision&&t.state==="READY"&&t.approved,"NOT_READY");
        ok(Date.parse(t.approval.deadline)>Date.now(),"EXPIRED");await dependencies(c,t);
        const active=(await c.query("SELECT task_id,resource,mode FROM "+S+".reservation")).rows;
        // Conservative maximum two active claims, independent of per-task revisions.
        ok(new Set(active.map(r=>r.task_id)).size<2,"CAPACITY");
        ok(!t.approval.resources.some(r=>active.some(q=>collision(r,q))),"RESOURCE_CONFLICT");
        for(const r of t.approval.resources)await c.query("INSERT INTO "+S+".reservation(task_id,resource,mode) VALUES($1,$2,$3)",[t.id,r.resource,r.mode]);
        await save(c,t,{state:"CLAIMED",generation:t.generation+1,claim:randomUUID()});
      }else if(x.action==="revoke"&&t.state==="READY"){
        ok(x.revision===t.revision&&t.approved,"NOT_READY");
        await save(c,t,{approved:false});
      }else{
        generation(t,x);
        switch(x.action){
          case "checkpoint":
            await live(c,t);ok(ref(x.note));await save(c,t,{checkpoint:x.note});break;
          case "delegate":
            await live(c,t);ok(t.state==="CLAIMED"&&!t.delegation,"ALREADY_DELEGATED");
            await save(c,t,{state:"HANDED_OFF",delegation:{invocation:randomUUID(),redeemed:false,cleanup:[]}});break;
          case "redeem":
            await live(c,t);invocation(t,x);ok(t.state==="HANDED_OFF"&&!t.delegation.redeemed,"ALREADY_REDEEMED");
            await save(c,t,{state:"UNDERWAY",delegation:{...t.delegation,redeemed:true}});break;
          case "bind-cleanup":
            await live(c,t);ok(t.state==="UNDERWAY"&&t.delegation.redeemed&&resource(x.resource)&&ref(x.evidence));
            ok(t.approval.temporaryNamespace&&x.resource!==t.approval.temporaryNamespace&&prefix(t.approval.temporaryNamespace,x.resource)&&!t.approval.protected.some(p=>overlap(p,x.resource)),"CLEANUP_SCOPE");
            ok(!t.delegation.cleanup.some(r=>r.resource===x.resource)&&t.delegation.cleanup.length<8,"CLEANUP_DUPLICATE");
            // Steward's independent receipt reference, not worker-supplied authority.
            await save(c,t,{delegation:{...t.delegation,cleanup:[...t.delegation.cleanup,{resource:x.resource,evidence:x.evidence}]}});
            break;
          case "revoke":
            ok(t.state!=="CLOSED","CLOSED");await save(c,t,{approved:false,state:"HOLD"});break;
          case "hold":
            ok(t.state!=="CLOSED","CLOSED");await save(c,t,{state:"HOLD"});break;
          case "return":
            invocation(t,x);ok(t.delegation.redeemed&&["UNDERWAY","HOLD"].includes(t.state)&&!t.receipt&&x.ceased===true&&["PASS","FAIL","STOP"].includes(x.result)&&ref(x.evidence),"BAD_RETURN");
            await save(c,t,{state:"HOLD",receipt:{ceased:true,result:x.result,evidence:x.evidence}});break;
          case "close":
            ok(t.state==="HOLD"&&t.receipt?.ceased===true&&ref(x.evidence)&&x.evidence!==t.receipt.evidence,"RECONCILIATION_REQUIRED");
            // Steward must independently establish external cessation/custody before this call.
            await c.query("DELETE FROM "+S+".reservation WHERE task_id=$1",[t.id]);
            await save(c,t,{state:"CLOSED",result:t.receipt.result,checkpoint:x.evidence});break;
          default:deny("UNKNOWN_ACTION");
        }
      }
      const response=role==="worker"?{task:t.id,state:t.state,revision:t.revision}:summary(t);
      if(x.action==="delegate")response.invocation=t.delegation.invocation;
      await c.query("INSERT INTO "+S+".audit(operation,task_id,actor,action,request_hash,before_revision,after_revision,response) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[x.operation,t.id,a.principal,x.action,hash(x),before,t.revision,response]);
      return response;
    });
  }
  async function check(token,x){
    keys(x,["task","claim","generation","invocation","verb","resource"]);
    ok(id(x.task)&&id(x.verb)&&resource(x.resource));
    const a=await actor(token);
    return transaction(async c=>{
      const t=await get(c,x.task);auth(t,a,"worker");generation(t,x);invocation(t,x);
      ok(t.delegation.redeemed&&!t.receipt&&t.state!=="CLOSED","NOT_LIVE");
      if(x.verb==="cleanup"){
        ok(t.delegation.cleanup.some(r=>r.resource===x.resource)&&!t.approval.protected.some(p=>overlap(p,x.resource)),"CLEANUP_SCOPE");
      }else{
        await live(c,t);ok(t.state==="UNDERWAY"&&t.approval.operations.some(o=>o.verb===x.verb&&o.resource===x.resource),"OPERATION_SCOPE");
      }
      return {task:t.id,generation:t.generation,invocation:t.delegation.invocation,allowed:true,verb:x.verb,resource:x.resource,scopeHash:t.scope_hash,deadline:t.approval.deadline};
    });
  }
  async function view(token){
    const a=await actor(token);ok(a.role!=="worker","AUTH");
    return transaction(async c=>{
      const r=await c.query("SELECT id,revision,generation,state,claim,scope_hash,result FROM "+S+".task WHERE approval->>$1=$2 ORDER BY id",[a.role,a.principal]);
      return r.rows.map(summary);
    });
  }
  async function receipt(token,x){
    keys(x,["task","operation"]);ok(id(x.task)&&uuid(x.operation));const a=await actor(token);
    return transaction(async c=>{
      const t=await get(c,x.task);auth(t,a,"steward");
      const r=await c.query("SELECT after_revision,action,actor FROM "+S+".audit WHERE operation=$1 AND task_id=$2",[x.operation,x.task]);
      ok(r.rowCount===1&&r.rows[0].actor===a.principal,"NOT_FOUND");
      return {historical:true,action:r.rows[0].action,revision:r.rows[0].after_revision,current:summary(t)};
    });
  }
  return Object.freeze({mutate,check,view,receipt});
}
module.exports=Object.freeze({makeService,approval,hash,LOCK,S});
