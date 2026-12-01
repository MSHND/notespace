"use strict";
// Dormant production-preparation adapter. No writer, routes, credential creation or live binding.
// All policy tables must be owned by a separate trusted role; ordinary runtime SELECT only.
const {approval,hash}=require("../core.js");
const {createPublicKey,verify}=require("node:crypto");
const schema="task_stewardship_02";
const fields=["issuer","subject","client","audience","resourceUrl"];
const fail=()=>{throw Error("TASK_POLICY_UNVERIFIED");};
const isText=x=>typeof x==="string"&&x.length>0&&x.length<=512;
const matches=(a,b,keys)=>keys.every(k=>a[k]===b[k]);
function createProductionPolicy({pool,config}){
 if(!pool||typeof pool.query!=="function"||!config||!fields.filter(k=>k!=="subject"&&k!=="client").every(k=>isText(config[k])))fail();
 const binding=Object.freeze({issuer:config.issuer,audience:config.audience,resourceUrl:config.resourceUrl});
 async function rows(sql,params){return (await pool.query(sql,params)).rows;}
 async function one(sql,params){const r=await rows(sql,params);return r.length===1?r[0]:null;}
 async function resolveIdentity(x){
   if(!x||!fields.every(k=>isText(x[k]))||!matches(x,binding,Object.keys(binding))||x.subject.toLowerCase().endsWith("@clients"))return null;
   const r=await one("SELECT principal,role FROM "+schema+".identity_policy WHERE issuer=$1 AND subject=$2 AND client_id=$3 AND audience=$4 AND resource_url=$5 AND enabled",fields.map(k=>x[k]));
   return r&&["owner","steward","worker"].includes(r.role)?Object.freeze({principal:r.principal,role:r.role}):null;
 }
 async function allowedTasks(a){
   if(!a||!["owner","steward","worker"].includes(a.role)||!isText(a.principal))return [];
   const r=await rows("SELECT task_id FROM "+schema+".brief_policy WHERE approval->>$1=$2 ORDER BY task_id LIMIT 10001",[a.role,a.principal]);
   if(r.length>10000)fail();return r.map(x=>x.task_id);
 }
 async function resolveBrief(task,digest,a){
   if(!a||!["owner","steward","worker"].includes(a.role))return null;
   const r=await one("SELECT brief_ref,brief_digest,approval,scope_hash FROM "+schema+".brief_policy WHERE task_id=$1 AND brief_digest=$2 AND approval->>$3=$4",[task,digest,a.role,a.principal]);
   if(!r)return null;
   const sc=approval(r.approval);if(hash(sc)!==r.scope_hash)fail();
   return {briefRef:r.brief_ref,briefDigest:r.brief_digest,approval:sc};
 }
 // Receipts are inserted ONLY by the separately authenticated owner-confirmation producer.
 // No MCP route, generic document, caller Boolean, or runtime role can insert them.
 async function confirmOwner(x){
   const r=await one("SELECT 1 FROM "+schema+".owner_confirmation c WHERE c.consent_ref=$1 AND c.task_id=$2 AND c.owner=$3 AND c.brief_digest=$4 AND c.scope_hash=$5 AND c.task_revision=$6 AND c.generation=$7 AND c.consent_until=$8::timestamptz AND c.confirm_until>clock_timestamp() AND c.consent_until>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM "+schema+".consent_withdrawal w WHERE w.consent_ref=c.consent_ref)",[x.consent,x.task,x.owner,x.briefDigest,x.scopeHash,x.revision,x.generation,x.deadline]);
   return !!r;
 }
 async function isConsentCurrent(x){
   const r=await one("SELECT 1 FROM "+schema+".owner_confirmation c JOIN "+schema+".brief_policy b ON b.task_id=c.task_id AND b.brief_digest=c.brief_digest AND b.scope_hash=c.scope_hash WHERE c.consent_ref=$1 AND c.task_id=$2 AND c.scope_hash=$3 AND c.brief_digest=$4 AND $5 IN (b.approval->>'owner',b.approval->>'steward',b.approval->>'worker') AND c.consent_until>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM "+schema+".consent_withdrawal w WHERE w.consent_ref=c.consent_ref)",[x.consent,x.task,x.scopeHash,x.briefDigest,x.actor]);
   return !!r;
 }
 // Independent evidence producer must verify real provider state; recording a claim is not evidence.
 // Full typed payload equality, including nulls, prevents cross-task/generation/operation substitution.
 async function verifyEvidence(x){
   const {evidence,...payload}=x;
   const r=await one("SELECT e.envelope,e.signature,k.public_key_pem FROM "+schema+".verified_evidence e JOIN "+schema+".observer_key k ON k.key_id=e.producer AND k.enabled WHERE e.evidence_ref=$1 AND e.payload=$2::jsonb AND e.envelope IS NOT NULL AND e.signature IS NOT NULL AND e.verified_at<=clock_timestamp() AND e.verified_at>clock_timestamp()-interval '10 minutes' AND $3=ANY(k.allowed_types)",[evidence,JSON.stringify(payload),payload.type]);
   if(!r||r.envelope.evidenceRef!==evidence||hash(r.envelope.payload)!==hash(payload))return false;
   try{const key=createPublicKey(r.public_key_pem);return key.asymmetricKeyType==="ed25519"&&verify(null,Buffer.from(hash(r.envelope),"hex"),key,Buffer.from(r.signature,"base64url"));}catch{return false;}
 }
 return Object.freeze({resolveIdentity,allowedTasks,resolveBrief,confirmOwner,isConsentCurrent,verifyEvidence});
}
module.exports=Object.freeze({createProductionPolicy});
