"use strict";
// Only fictional migration fixture. No production migration installer or live database connection.
const {createHash}=require("node:crypto");
const {S,LOCK,hash}=require("./core.js");
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
function assert(v,code){if(!v)throw Error(code);}
function dryRun(snapshot,manifest){
 assert(snapshot&&typeof snapshot.content==="string"&&Number.isSafeInteger(snapshot.revision)&&snapshot.revision>0,"SNAPSHOT");
 assert(manifest&&manifest.sourceRevision===snapshot.revision&&manifest.sourceSha===sha(Buffer.from(snapshot.content,"utf8")),"SOURCE_DRIFT");
 assert(Array.isArray(manifest.inventory)&&Array.isArray(manifest.mapping)&&manifest.inventory.length===manifest.mapping.length,"INVENTORY");
 const ids=new Set(manifest.inventory);assert(ids.size===manifest.inventory.length&&manifest.inventory.every(x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(x)),"DUPLICATE");
 for(const m of manifest.mapping){
   assert(m&&ids.delete(m.task)&&typeof m.evidence==="string"&&m.evidence.length>0&&["HELD","TERMINAL","AMBIGUOUS","ELIGIBLE"].includes(m.oldState),"MAPPING");
   // Explicit owner-reviewed inventory; no latest-marker regex, no claim migration by inference.
   assert(m.quiescent===true,"NOT_QUIESCENT");
 }
 assert(ids.size===0,"MISSING");
 return {sourceRevision:snapshot.revision,sourceSha:manifest.sourceSha,sourceBytes:Buffer.byteLength(snapshot.content),mappingHash:hash(manifest.mapping),mapping:manifest.mapping.map(m=>({task:m.task,oldState:m.oldState,state:"HOLD",evidence:m.evidence}))};
}
async function cutoverFixture({pool,manifest,confirm}){
 assert(typeof confirm==="function","CONFIRM_REQUIRED");const c=await pool.connect();let discard=false;
 try{
  await c.query("BEGIN");await c.query("SELECT pg_advisory_xact_lock($1)",[LOCK]);
  const a=await c.query("SELECT mode,epoch FROM "+S+".authority WHERE singleton=true FOR UPDATE");
  assert(a.rowCount===1&&a.rows[0].mode==="LEGACY","ALREADY_SWITCHED");
  const q=await c.query("SELECT content,revision,updated_at FROM public.pocket_project_documents WHERE name='shared.active-work' FOR UPDATE");
  assert(q.rowCount===1,"LEGACY_MISSING");
  const snapshot={...q.rows[0],revision:Number(q.rows[0].revision)},d=dryRun(snapshot,manifest);
  assert(await confirm({sourceRevision:d.sourceRevision,sourceSha:d.sourceSha,mappingHash:d.mappingHash,epoch:Number(a.rows[0].epoch)})===true,"CUTOVER_UNVERIFIED");
  assert((await c.query("SELECT count(*)::int n FROM "+S+".reservation")).rows[0].n===0,"RESERVATIONS");
  await c.query("INSERT INTO "+S+".legacy_archive(source_revision,content,source_sha,updated_at,mapping_hash,mapping) VALUES($1,$2,$3,$4,$5,$6)",[snapshot.revision,snapshot.content,d.sourceSha,snapshot.updated_at,d.mappingHash,JSON.stringify(d.mapping)]);
  await c.query("UPDATE "+S+".authority SET mode='TASK',epoch=epoch+1 WHERE singleton=true");
  await c.query("COMMIT");return {epoch:Number(a.rows[0].epoch)+1,...d};
 }catch(e){try{await c.query("ROLLBACK");}catch{discard=true;}throw e;}finally{c.release(discard);}
}
module.exports=Object.freeze({dryRun,cutoverFixture,sha});
