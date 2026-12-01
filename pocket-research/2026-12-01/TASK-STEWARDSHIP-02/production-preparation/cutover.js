"use strict";
// Explicit offline operation; never invoked by ordinary runtime.
const {locked,S,must}=require("./database.js");
const {prepareImport}=require("./import-plan.js");
const {hash}=require("../core.js");
const {createPublicKey,verify}=require("node:crypto");
const {sha}=require("../migration.js");
async function cutover({pool,manifest,reviewedBriefs,archiveProofRef,reviewEvidenceRef,expectedEpoch,expectedProjectionHash}){
 must(Number.isSafeInteger(expectedEpoch)&&expectedEpoch>0&&typeof archiveProofRef==="string"&&archiveProofRef.length>0&&typeof reviewEvidenceRef==="string"&&reviewEvidenceRef.length>0,"CUTOVER_INPUT");
 return locked(pool,async c=>{
  const auth=await c.query("SELECT mode,epoch FROM "+S+".authority WHERE singleton=true FOR UPDATE");
  must(auth.rowCount===1&&auth.rows[0].mode==="LEGACY"&&Number(auth.rows[0].epoch)===expectedEpoch,"AUTHORITY_DRIFT");
  const legacy=await c.query("SELECT content,revision,updated_at FROM public.pocket_project_documents WHERE name='shared.active-work' FOR UPDATE");
  must(legacy.rowCount===1,"LEGACY_MISSING");const snapshot={...legacy.rows[0],revision:Number(legacy.rows[0].revision)};
  const p=prepareImport(snapshot,manifest,reviewedBriefs);
  must(p.blockers.length===0&&p.projectionHash===expectedProjectionHash&&p.history.length===manifest.inventory.length&&p.history.length>0,"IMPORT_BLOCKED");
  const evidence={type:"cutover-review",sourceRevision:p.sourceRevision,sourceSha:p.sourceSha,mappingHash:p.mappingHash,projectionHash:p.projectionHash,epoch:expectedEpoch,archiveProofRef,inventoryCount:p.history.length};
  const r=await c.query("SELECT e.envelope,e.signature,k.public_key_pem FROM "+S+".verified_evidence e JOIN "+S+".observer_key k ON k.key_id=e.producer AND k.enabled WHERE e.evidence_ref=$1 AND e.payload=$2::jsonb AND e.verified_at>clock_timestamp()-interval '10 minutes' AND 'cutover-review'=ANY(k.allowed_types)",[reviewEvidenceRef,JSON.stringify(evidence)]);
  must(r.rowCount===1,"CUTOVER_REVIEW_UNVERIFIED");
  const signed=r.rows[0],key=createPublicKey(signed.public_key_pem);
  must(signed.envelope.evidenceRef===reviewEvidenceRef&&hash(signed.envelope.payload)===hash(evidence)&&key.asymmetricKeyType==="ed25519"&&verify(null,Buffer.from(hash(signed.envelope),"hex"),key,Buffer.from(signed.signature,"base64url")),"CUTOVER_REVIEW_SIGNATURE");
  for(const table of ["task","reservation","audit","consent","legacy_archive","historical_task","cutover_receipt","brief_policy"])must((await c.query("SELECT count(*)::int AS n FROM "+S+"."+table)).rows[0].n===0,"DESTINATION_NOT_EMPTY");
  await c.query("INSERT INTO "+S+".legacy_archive(source_revision,content,source_sha,updated_at,mapping_hash,mapping) VALUES($1,$2,$3,$4,$5,$6)",[p.sourceRevision,snapshot.content,p.sourceSha,snapshot.updated_at,p.mappingHash,JSON.stringify(manifest.mapping)]);
  for(const h of p.history)await c.query("INSERT INTO "+S+".historical_task(task_id,source_revision,original_disposition,provenance) VALUES($1,$2,$3,$4)",[h.task,p.sourceRevision,h.oldState,JSON.stringify(h)]);
  for(const t of p.prepared){
   await c.query("INSERT INTO "+S+".brief_policy(task_id,brief_ref,brief_digest,scope_hash,approval) VALUES($1,$2,$3,$4,$5)",[t.id,t.brief_ref,t.brief_digest,t.scope_hash,t.approval]);
   await c.query("INSERT INTO "+S+".task(id,brief_ref,brief_digest,approval,scope_hash,approved,state) VALUES($1,$2,$3,$4,$5,false,'PREPARED')",[t.id,t.brief_ref,t.brief_digest,t.approval,t.scope_hash]);
  }
  const stored=(await c.query("SELECT content,source_sha FROM "+S+".legacy_archive WHERE source_revision=$1",[p.sourceRevision])).rows[0];
  must(stored&&stored.content===snapshot.content&&sha(Buffer.from(stored.content,"utf8"))===p.sourceSha&&stored.source_sha===p.sourceSha,"ARCHIVE_DRIFT");
  const h=(await c.query("SELECT provenance FROM "+S+".historical_task")).rows.map(x=>x.provenance);
  const t=(await c.query("SELECT id,revision,generation,brief_ref,brief_digest,approval,scope_hash,approved,state FROM "+S+".task")).rows.map(x=>({...x,revision:Number(x.revision),generation:Number(x.generation)}));
  const cmp=(a,b)=>a<b?-1:a>b?1:0;h.sort((a,b)=>cmp(a.task,b.task));t.sort((a,b)=>cmp(a.id,b.id));
  must(hash(h)===hash(p.history.slice().sort((a,b)=>cmp(a.task,b.task)))&&hash(t)===hash(p.prepared.slice().sort((a,b)=>cmp(a.id,b.id))),"IMPORT_PROJECTION");
  const next=expectedEpoch+1;
  await c.query("INSERT INTO "+S+".cutover_receipt(source_revision,projection_hash,epoch,receipt_ref,history_count,prepared_count) VALUES($1,$2,$3,$4,$5,$6)",[p.sourceRevision,p.projectionHash,next,reviewEvidenceRef,h.length,t.length]);
  const changed=await c.query("UPDATE "+S+".authority SET mode='TASK',epoch=$1 WHERE singleton=true AND mode='LEGACY' AND epoch=$2",[next,expectedEpoch]);must(changed.rowCount===1,"CUTOVER_RACE");
  return {sourceRevision:p.sourceRevision,epoch:next,projectionHash:p.projectionHash,historyCount:h.length,preparedCount:t.length};
 });
}
module.exports={cutover};
