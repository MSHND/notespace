"use strict";
// Independent process only. No public route or caller-provided signing payload.
// Trusted operator supplies an independently reviewed exact job binding, not worker input.
const {createPrivateKey,sign,randomUUID}=require("node:crypto");
const {hash}=require("../core.js");
const {must}=require("./database.js");
const types=new Set(["actual-start","checkpoint"]);
function createGitHubObserver({binding,readToken,privateKey,keyId,producer}){
 const b=Object.freeze({...binding});const key=createPrivateKey(privateKey);
 must(key.asymmetricKeyType==="ed25519"&&typeof readToken==="string"&&readToken.length>0&&typeof keyId==="string"&&producer?.record,"OBSERVER_CONFIG");
 must(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(b.repo)&&Number.isSafeInteger(b.run)&&b.run>0&&Number.isSafeInteger(b.job)&&b.job>0&&Number.isSafeInteger(b.attempt)&&b.attempt>0&&/^[a-f0-9]{40}$/.test(b.head)&&typeof b.providerActor==="string"&&typeof b.jobName==="string"&&types.has(b.type),"OBSERVATION_BINDING");
 must(typeof b.task==="string"&&Number.isSafeInteger(b.generation)&&b.generation>0&&typeof b.claim==="string"&&typeof b.actor==="string"&&/^[a-f0-9]{64}$/.test(b.scopeHash)&&((b.type==="actual-start"&&typeof b.invocation==="string")||b.type==="checkpoint"),"TASK_BINDING");
 const base="https://api.github.com/repos/"+b.repo+"/actions/";
 async function get(path){
  const r=await fetch(base+path,{method:"GET",redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:"Bearer "+readToken,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"Pocket-independent-observer"}});
  must(r.ok,"PROVIDER_READ");const reader=r.body.getReader();let size=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;must(size<=262144,"PROVIDER_SIZE");chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
 }
 return Object.freeze({async observe(){
  const run=await get("runs/"+b.run),job=await get("jobs/"+b.job);
  must(run.id===b.run&&run.run_attempt===b.attempt&&run.head_sha===b.head&&run.repository?.full_name===b.repo&&run.actor?.login===b.providerActor&&run.triggering_actor?.login===b.providerActor,"PROVIDER_RUN");
  must(job.id===b.job&&job.run_id===b.run&&job.run_attempt===b.attempt&&job.head_sha===b.head&&job.name===b.jobName,"PROVIDER_JOB");
  must(["in_progress","completed"].includes(job.status)&&Number.isFinite(Date.parse(job.started_at))&&Date.parse(job.started_at)<=Date.now(),"PROVIDER_START");
  // A job's state does NOT prove whole-worker cessation, resource absence or cutover.
  const envelope={keyId,evidenceRef:"github/"+randomUUID(),proofRef:"github/"+b.run+"/"+b.job+"/"+b.attempt+"/"+b.type,observedAt:Date.now(),payload:{type:b.type,task:b.task,generation:b.generation,claim:b.claim,invocation:b.invocation??null,scopeHash:b.scopeHash,resource:null,actor:b.actor,result:null}};
  return producer.record(envelope,sign(null,Buffer.from(hash(envelope),"hex"),key).toString("base64url"));
 }});
}
module.exports={createGitHubObserver};
