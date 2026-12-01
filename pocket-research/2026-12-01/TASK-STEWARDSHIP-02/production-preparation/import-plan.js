"use strict";
// Pure preparation only: no SQL, file I/O, actual register read, or authority switch.
const {sha,dryRun}=require("../migration.js");
const {approval,hash}=require("../core.js");
const assert=(v,code)=>{if(!v)throw Error(code);};
function prepareImport(snapshot,manifest,reviewedBriefs){
 const d=dryRun(snapshot,manifest);
 assert(Array.isArray(reviewedBriefs),"BRIEFS");
 const candidates=new Map();
 for(const b of reviewedBriefs){
   assert(b&&typeof b.task==="string"&&!candidates.has(b.task)&&typeof b.briefRef==="string"&&b.briefRef.length>0&&/^[0-9a-f]{64}$/.test(b.briefDigest),"BRIEF");
   const sc=approval(b.approval);
   assert(hash(sc)===b.scopeHash,"SCOPE");
   candidates.set(b.task,b);
 }
 // Each independent reviewed stable ID keeps original disposition and evidence.
 // Do not synthesize old terminal claims, approval receipts or result truth.
 // No automatic import of ambiguous or held work as executable.
 const history=[],prepared=[],blockers=[];
 for(const m of d.mapping){
   const original=manifest.mapping.find(x=>x.task===m.task);
   assert(original&&typeof original.sourceExcerptSha==="string"&&/^[0-9a-f]{64}$/.test(original.sourceExcerptSha)&&Number.isSafeInteger(original.sourceByteStart)&&Number.isSafeInteger(original.sourceByteEnd)&&original.sourceByteStart>=0&&original.sourceByteEnd>original.sourceByteStart&&original.sourceByteEnd<=d.sourceBytes,"PROVENANCE");
   const excerpt=Buffer.from(snapshot.content,"utf8").subarray(original.sourceByteStart,original.sourceByteEnd);
   assert(sha(excerpt)===original.sourceExcerptSha,"EXCERPT_DRIFT");
   history.push({task:m.task,oldState:m.oldState,evidence:m.evidence,sourceByteStart:original.sourceByteStart,sourceByteEnd:original.sourceByteEnd,sourceExcerptSha:original.sourceExcerptSha});
   const b=candidates.get(m.task);
   if(m.oldState==="HELD"||m.oldState==="AMBIGUOUS"){
     blockers.push({task:m.task,reason:"legacy-hold-needs-reviewed-resolution"});
     assert(!b,"HOLD_CANNOT_BECOME_PREPARED");
   }else if(m.oldState==="ELIGIBLE"){
     if(!b)blockers.push({task:m.task,reason:"reviewed-brief-missing"});
     else {
       const sc=approval(b.approval);
       prepared.push({id:m.task,revision:1,generation:0,brief_ref:b.briefRef,brief_digest:b.briefDigest,approval:sc,scope_hash:b.scopeHash,approved:false,state:"PREPARED"});
       candidates.delete(m.task);
     }
   }else assert(!b,"HISTORY_CANNOT_BECOME_PREPARED");
 }
 assert(candidates.size===0,"UNMAPPED_BRIEF");
 // Every record needs independent inventory completeness review and private archive readback.
 // A zero-blocker dry run is NOT cutover authority. Nothing here may activate task mode.
 return {sourceRevision:d.sourceRevision,sourceSha:d.sourceSha,sourceBytes:d.sourceBytes,
    mappingHash:d.mappingHash,history,prepared,blockers,projectionHash:hash({history,prepared,blockers}),activationReady:false};
}
module.exports=Object.freeze({prepareImport});
