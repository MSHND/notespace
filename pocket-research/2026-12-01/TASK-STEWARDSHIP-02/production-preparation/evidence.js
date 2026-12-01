"use strict";
const {createPublicKey,verify}=require("node:crypto");
const {locked,S,must}=require("./database.js");
const {hash}=require("../core.js");
const types=new Set(["checkpoint","actual-start","unredeemed-cessation","independent-temporary-resource","worker-cessation","steward-cessation","independent-worker-cessation","independent-reconciliation","cutover-review"]);
const exact=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join(",")===keys.slice().sort().join(",");
function createEvidenceProducer({pool}){
 async function record(envelope,signature){
  must(exact(envelope,["keyId","evidenceRef","proofRef","observedAt","payload"])&&typeof signature==="string"&&signature.length<=256,"EVIDENCE_SHAPE");
  const e=structuredClone(envelope);
  must([e.keyId,e.evidenceRef,e.proofRef].every(s=>typeof s==="string"&&/^[A-Za-z0-9._:/-]{1,240}$/.test(s))&&Number.isSafeInteger(e.observedAt)&&e.observedAt<=Date.now()&&Date.now()-e.observedAt<=60000,"EVIDENCE_TIME");
  must(e.payload&&types.has(e.payload.type)&&JSON.stringify(e.payload).length<=8192,"EVIDENCE_TYPE");
  must(exact(e.payload,e.payload.type==="cutover-review"?["type","sourceRevision","sourceSha","mappingHash","projectionHash","epoch","archiveProofRef","inventoryCount"]:["type","task","generation","claim","invocation","scopeHash","resource","actor","result"]),"EVIDENCE_BINDING");
  return locked(pool,async c=>{
   const q=await c.query("SELECT public_key_pem,allowed_types FROM "+S+".observer_key WHERE key_id=$1 AND enabled",[e.keyId]);
   must(q.rowCount===1&&q.rows[0].allowed_types.includes(e.payload.type),"OBSERVER_UNTRUSTED");
   const key=createPublicKey(q.rows[0].public_key_pem);
   must(key.asymmetricKeyType==="ed25519"&&verify(null,Buffer.from(hash(e),"hex"),key,Buffer.from(signature,"base64url")),"OBSERVER_SIGNATURE");
   must(Date.now()-e.observedAt<=60000,"EVIDENCE_EXPIRED");
   await c.query("INSERT INTO "+S+".verified_evidence(evidence_ref,payload,producer,proof_ref,verified_at,envelope,signature) VALUES($1,$2,$3,$4,$5,$6,$7)",[e.evidenceRef,e.payload,e.keyId,e.proofRef,new Date(e.observedAt),e,signature]);
   return {evidenceRef:e.evidenceRef};
  });
 }
 return Object.freeze({record});
}
module.exports={createEvidenceProducer};
