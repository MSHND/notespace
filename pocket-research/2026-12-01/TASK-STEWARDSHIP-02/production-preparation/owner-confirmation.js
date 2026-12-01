"use strict";
// Server-only ceremony. Never expose via MCP. Separate authenticated browser UI required.
const {randomUUID,randomBytes,createHash}=require("node:crypto");
const {generateAuthenticationOptions,verifyAuthenticationResponse}=require("@simplewebauthn/server");
const {locked,S,must}=require("./database.js");
const {hash}=require("../core.js");
const sha=x=>createHash("sha256").update(x).digest("hex");
async function one(c,q,args){const r=await c.query(q,args);must(r.rowCount===1,"OWNER_STATE");return r.rows[0];}
function createOwnerConfirmation({pool,origin,rpID,resolveOwnerSession,approveOwner,withdrawOwner}){
 const u=new URL(origin);must(u.protocol==="https:"&&u.origin===origin&&(u.hostname===rpID||u.hostname.endsWith("."+rpID))&&[resolveOwnerSession,approveOwner,withdrawOwner].every(f=>typeof f==="function"),"OWNER_CONFIG");
 async function begin(session,task,action="approve"){
  must(["approve","withdraw"].includes(action),"OWNER_ACTION");
  const owner=await resolveOwnerSession(session);must(typeof owner==="string"&&owner.length>0,"OWNER_SESSION");
  return locked(pool,async c=>{
   const t=await one(c,"SELECT t.*,b.approval AS reviewed FROM "+S+".task t JOIN "+S+".brief_policy b ON b.task_id=t.id AND b.brief_digest=t.brief_digest AND b.scope_hash=t.scope_hash WHERE t.id=$1 AND t.approval->>'owner'=$2",[task,owner]);
   must(hash(t.reviewed)===t.scope_hash&&hash(t.approval)===t.scope_hash,"OWNER_SCOPE");
   must(action==="approve"?t.state==="PREPARED"&&!t.approved&&Date.parse(t.approval.deadline)>Date.now():t.approved&&t.state!=="CLOSED"&&t.consent_ref,"OWNER_STATE");
   const cred=await one(c,"SELECT credential_id FROM "+S+".owner_credential WHERE owner=$1 AND enabled",[owner]);
   const id=randomUUID(),operation=randomUUID(),consent=action==="approve"?randomUUID():t.consent_ref;
   const intent={action,task,owner,revision:Number(t.revision),generation:Number(t.generation),briefRef:t.brief_ref,briefDigest:t.brief_digest,scopeHash:t.scope_hash,deadline:t.approval.deadline,approval:t.approval,consent,operation};
   const challenge=Buffer.from(sha(JSON.stringify({id,intent,nonce:randomBytes(32).toString("hex")})),"hex");
   const options=await generateAuthenticationOptions({rpID,challenge,userVerification:"required",allowCredentials:[{id:cred.credential_id}],timeout:60000});
   await c.query("INSERT INTO "+S+".owner_challenge(id,owner,task_id,intent,challenge,expires_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '60 seconds')",[id,owner,task,intent,options.challenge]);
   return {id,intent,options}; // Trusted UI must display exact brief and scope before deliberate confirmation.
  });
 }
 async function finish(session,id,response){
  const owner=await resolveOwnerSession(session);must(typeof owner==="string"&&owner.length>0,"OWNER_SESSION");
  const proof=await locked(pool,async c=>{
   const ch=await one(c,"SELECT * FROM "+S+".owner_challenge WHERE id=$1 AND owner=$2 AND used_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE",[id,owner]);
   const i=ch.intent,t=await one(c,"SELECT * FROM "+S+".task WHERE id=$1 AND approval->>'owner'=$2",[i.task,owner]);
   must(i.owner===owner&&i.revision===Number(t.revision)&&i.generation===Number(t.generation)&&i.briefDigest===t.brief_digest&&i.scopeHash===t.scope_hash&&hash(t.approval)===i.scopeHash&&hash(i.approval)===i.scopeHash,"OWNER_DRIFT");
   must(i.action==="approve"?t.state==="PREPARED"&&!t.approved&&Date.parse(i.deadline)>Date.now():i.action==="withdraw"&&t.approved&&t.state!=="CLOSED"&&t.consent_ref===i.consent,"OWNER_STATE");
   const cred=await one(c,"SELECT * FROM "+S+".owner_credential WHERE owner=$1 AND enabled FOR UPDATE",[owner]);
   const v=await verifyAuthenticationResponse({response,expectedChallenge:ch.challenge,expectedOrigin:origin,expectedRPID:rpID,credential:{id:cred.credential_id,publicKey:new Uint8Array(cred.public_key),counter:Number(cred.sign_count)},requireUserVerification:true});
   must(v.verified&&v.authenticationInfo.userVerified&&Date.parse(ch.expires_at)>Date.now(),"OWNER_PASSKEY");
   const now=Date.now(),until=Math.min(now+60000,Date.parse(i.deadline));must(i.action==="withdraw"||until>now,"OWNER_EXPIRED");
   await c.query("UPDATE "+S+".owner_credential SET sign_count=$2 WHERE owner=$1",[owner,v.authenticationInfo.newCounter]);
   await c.query("UPDATE "+S+".owner_challenge SET used_at=clock_timestamp() WHERE id=$1",[id]);
   const proofRef="passkey/"+id;
   if(i.action==="approve")await c.query("INSERT INTO "+S+".owner_confirmation(consent_ref,task_id,owner,brief_digest,scope_hash,task_revision,generation,challenge_digest,proof_ref,confirmed_at,confirm_until,consent_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",[i.consent,i.task,owner,i.briefDigest,i.scopeHash,i.revision,i.generation,sha(ch.challenge),proofRef,new Date(now),new Date(until),i.deadline]);
   else await c.query("INSERT INTO "+S+".consent_withdrawal(consent_ref,proof_ref) VALUES($1,$2)",[i.consent,proofRef]);
   return Object.freeze({...i,proofRef,expiresAt:now+60000});
  });
  return proof.action==="approve"?approveOwner(proof):withdrawOwner(proof); // No automatic retry.
 }
 return Object.freeze({begin,finish});
}
module.exports={createOwnerConfirmation};
