"use strict";
// Separately operated read-only provider observations. Provider facts are deliberately not
// equivalent to independent whole-worker cessation, independent reconciliation or cutover.
const {randomUUID,createPrivateKey,sign}=require("node:crypto");
const {hash}=require("../core.js");
const {must}=require("./database.js");
async function read(url,token,extra={}){
 const r=await fetch(url,{method:"GET",redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:"Bearer "+token,Accept:"application/json",...extra}});
 must(r.ok,"PROVIDER_READ");const reader=r.body.getReader();let size=0;const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;must(size<=524288,"PROVIDER_SIZE");chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
const result=x=>Object.freeze(x);
function createGitHubTerminalObserver({binding,readToken}){
 const b=structuredClone(binding);
 must(typeof readToken==="string"&&readToken.length>0&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(b.repo)&&Number.isSafeInteger(b.run)&&b.run>0&&Number.isSafeInteger(b.attempt)&&b.attempt>0&&/^[a-f0-9]{40}$/.test(b.head)&&typeof b.actor==="string"&&Array.isArray(b.jobs)&&b.jobs.length>0&&b.jobs.length<=100&&new Set(b.jobs.map(j=>j.id)).size===b.jobs.length&&b.jobs.every(j=>Number.isSafeInteger(j.id)&&j.id>0&&typeof j.name==="string"&&Array.isArray(j.cleanupSteps)&&j.cleanupSteps.every(s=>typeof s==="string")),"TERMINAL_BINDING");
 const base="https://api.github.com/repos/"+b.repo+"/actions/";
 const get=p=>read(base+p,readToken,{Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"Pocket-independent-observer"});
 const correct=r=>r.id===b.run&&r.run_attempt===b.attempt&&r.head_sha===b.head&&r.repository?.full_name===b.repo&&r.actor?.login===b.actor&&r.triggering_actor?.login===b.actor&&r.status==="completed"&&typeof r.conclusion==="string";
 return Object.freeze({async observe(){
  try{
   const before=await get("runs/"+b.run);must(correct(before),"RUN_NOT_TERMINAL");
   const list=await get("runs/"+b.run+"/attempts/"+b.attempt+"/jobs?per_page=100");
   must(list.total_count===b.jobs.length&&Array.isArray(list.jobs)&&list.jobs.length===b.jobs.length,"JOB_SET");
   for(const expected of b.jobs){
    const found=list.jobs.filter(j=>j.id===expected.id);must(found.length===1,"JOB_SET");const j=found[0];
    must(j.run_id===b.run&&j.run_attempt===b.attempt&&j.head_sha===b.head&&j.name===expected.name&&j.status==="completed"&&typeof j.conclusion==="string"&&Number.isFinite(Date.parse(j.completed_at))&&Date.parse(j.completed_at)<=Date.now(),"JOB_NOT_TERMINAL");
    for(const n of expected.cleanupSteps){const s=(j.steps||[]).filter(x=>x.name===n);must(s.length===1&&s[0].status==="completed"&&s[0].conclusion==="success","CLEANUP_STEP");}
   }
   const after=await get("runs/"+b.run);must(correct(after)&&after.conclusion===before.conclusion&&after.updated_at===before.updated_at,"RUN_DRIFT");
   return result({result:"TERMINAL_JOB_SET",wholeWorker:"UNVERIFIED",externalCleanup:"UNVERIFIED"});
  }catch{return result({result:"UNVERIFIED",wholeWorker:"UNVERIFIED",externalCleanup:"UNVERIFIED"});}
 }});
}
function createRenderServiceObserver({binding,readToken,privateKey,keyId,producer}){
 const b=Object.freeze({...binding}),key=createPrivateKey(privateKey);
 must(key.asymmetricKeyType==="ed25519"&&typeof keyId==="string"&&producer?.record&&typeof readToken==="string"&&readToken.length>0,"RENDER_OBSERVER");
 must(/^tea-[a-z0-9]+$/.test(b.ownerId)&&/^srv-[a-z0-9]+$/.test(b.serviceId)&&/^srv-[a-z0-9]+$/.test(b.anchorServiceId)&&b.serviceId!==b.anchorServiceId&&typeof b.name==="string"&&typeof b.repo==="string"&&b.resource==="render/"+b.ownerId+"/service/"+b.serviceId&&typeof b.task==="string"&&Number.isSafeInteger(b.generation)&&b.generation>0&&typeof b.claim==="string"&&typeof b.invocation==="string"&&typeof b.actor==="string"&&/^[a-f0-9]{64}$/.test(b.scopeHash),"RENDER_BINDING");
 const base="https://api.render.com/v1/";
 const get=p=>read(base+p,readToken);
 let observed=false;
 return Object.freeze({
  async bindPresent(){
   const s=await get("services/"+b.serviceId);
   must(s.id===b.serviceId&&s.ownerId===b.ownerId&&s.name===b.name&&s.repo===b.repo,"RENDER_RESOURCE");
   const a=await get("services/"+b.anchorServiceId);must(a.id===b.anchorServiceId&&a.ownerId===b.ownerId,"RENDER_ACCESS");
   const e={keyId,evidenceRef:"render/"+randomUUID(),proofRef:"render/"+b.ownerId+"/"+b.serviceId+"/"+b.claim+"/present",observedAt:Date.now(),payload:{type:"independent-temporary-resource",task:b.task,generation:b.generation,claim:b.claim,invocation:b.invocation,scopeHash:b.scopeHash,resource:b.resource,actor:b.actor,result:null}};
   const receipt=await producer.record(e,sign(null,Buffer.from(hash(e),"hex"),key).toString("base64url"));observed=true;return receipt;
  },
  async observeAbsence(){
   // Only report visible inventory absence. 404 alone, filtered or incomplete inventory,
   // changing access, and successful worker cleanup steps are not proof of whole cleanup.
   try{
    must(observed,"RENDER_PRIOR_PRESENCE");
    const a=await get("services/"+b.anchorServiceId);must(a.id===b.anchorServiceId&&a.ownerId===b.ownerId,"RENDER_ACCESS");
    const rows=await get("services?ownerId="+encodeURIComponent(b.ownerId)+"&includePreviews=true&limit=100");
    must(Array.isArray(rows)&&rows.length>0&&rows.length<100&&rows.every(x=>x.service?.ownerId===b.ownerId)&&rows.some(x=>x.service.id===b.anchorServiceId),"RENDER_INVENTORY");
    // A short page is not proof of unfiltered workspace permissions. Never mint closure from it.
    return result({result:rows.some(x=>x.service.id===b.serviceId)?"PRESENT":"ABSENT_FROM_VISIBLE_INVENTORY",externalCleanup:"UNVERIFIED",wholeWorker:"UNVERIFIED"});
   }catch{return result({result:"UNVERIFIED",externalCleanup:"UNVERIFIED",wholeWorker:"UNVERIFIED"});}
  }
 });
}
module.exports={createGitHubTerminalObserver,createRenderServiceObserver};
