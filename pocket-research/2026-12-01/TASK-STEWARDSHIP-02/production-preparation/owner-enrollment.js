"use strict";
// Separate, explicitly enabled, short-lived enrollment operator. No MCP route, auto-enrollment,
// ordinary Sync credential reuse, replacement, reset, or automatic retry.
const {randomUUID,randomBytes,createHash}=require("node:crypto");
const {generateRegistrationOptions,verifyRegistrationResponse}=require("@simplewebauthn/server");
const {locked,S,must}=require("./database.js");
const {sessionCookie}=require("./owner-http.js");
const digest=x=>createHash("sha256").update(x).digest("hex");
function exact(x,keys){return x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===keys.slice().sort().join(",");}
function one(req,key){const a=[];if(!Array.isArray(req.rawHeaders)||req.rawHeaders.length%2)return null;for(let i=0;i<req.rawHeaders.length;i+=2)if(String(req.rawHeaders[i]).toLowerCase()===key)a.push(req.rawHeaders[i+1]);return a.length===1&&typeof a[0]==="string"?a[0]:null;}
function noAuthorization(req){return Array.isArray(req.rawHeaders)&&!req.rawHeaders.some((x,i)=>i%2===0&&String(x).toLowerCase()==="authorization");}
async function body(req){
 const n=one(req,"content-length");
 must(one(req,"content-type")==="application/json"&&n&&/^[1-9][0-9]{0,4}$/.test(n)&&Number(n)<=32768&&!req.rawHeaders.some((x,i)=>i%2===0&&String(x).toLowerCase()==="transfer-encoding"),"ENROLL_BODY");
 const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;must(size<=Number(n),"ENROLL_BODY");chunks.push(chunk);}
 must(size===Number(n),"ENROLL_BODY");return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
}
function send(res,status,value,type="application/json; charset=utf-8"){res.statusCode=status;res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Content-Type",type);res.end(typeof value==="string"?value:JSON.stringify(value));}
function createOwnerEnrollment({pool,login,permit,origin,rpID,resolveOwnerSession,ownerAccountId}){
 const p=Object.freeze({...permit}),u=new URL(origin);must(/^[A-Za-z0-9_-]{43}$/.test(ownerAccountId),"ENROLL_ACCOUNT");const accountDigest=digest(ownerAccountId);
 must(u.protocol==="https:"&&u.origin===origin&&u.hostname===rpID&&typeof resolveOwnerSession==="function"&&typeof login==="string"&&login.length>0,"ENROLL_CONFIG");
 must(p.approved===true&&/^[a-z][a-z0-9-]{0,63}$/.test(p.owner)&&/^[0-9a-f-]{36}$/.test(p.id)&&Number.isSafeInteger(p.expiresAt)&&p.expiresAt>Date.now()&&p.expiresAt-Date.now()<=300000,"ENROLL_PERMIT");
 let state=null,busy=false,consumed=false;
 async function identity(req){const sid=sessionCookie(req);must(!consumed&&Date.now()<p.expiresAt&&sid&&noAuthorization(req)&&await resolveOwnerSession(req)===p.owner,"ENROLL_SESSION");return digest(sid);}
 async function checkLogin(c){
  const r=(await c.query("SELECT current_user AS login,session_user AS session,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
  must(r&&r.login===login&&r.session===login&&![r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolreplication,r.rolbypassrls].some(Boolean),"ENROLL_ROLE");
  const q=(await c.query("SELECT pg_has_role(current_user,c.relowner,'MEMBER') AS owns,has_table_privilege(current_user,c.oid,'INSERT') AS can_insert,has_any_column_privilege(current_user,c.oid,'UPDATE') AS can_update,has_table_privilege(current_user,c.oid,'DELETE') AS can_delete,has_table_privilege(current_user,c.oid,'TRUNCATE') AS can_truncate FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname='owner_credential'",[S])).rows[0];
  must(q&&!q.owns&&q.can_insert&&!q.can_update&&!q.can_delete&&!q.can_truncate,"ENROLL_ROLE");
  const permit=(await c.query("SELECT has_table_privilege(current_user,$1,'INSERT') AS can_insert,has_table_privilege(current_user,$1,'DELETE') AS can_delete,has_table_privilege(current_user,$1,'TRUNCATE') AS can_truncate,has_column_privilege(current_user,$1,'used_at','UPDATE') AS can_use,has_column_privilege(current_user,$1,'owner','UPDATE') AS can_owner,has_column_privilege(current_user,$1,'expires_at','UPDATE') AS can_expiry,has_column_privilege(current_user,$1,'account_digest','UPDATE') AS can_account,has_column_privilege(current_user,$1,'id','UPDATE') AS can_id",[S+".owner_enrollment_permit"])).rows[0];
  must(permit&&!permit.can_insert&&!permit.can_delete&&!permit.can_truncate&&permit.can_use&&!permit.can_owner&&!permit.can_expiry&&!permit.can_account&&!permit.can_id,"ENROLL_PERMIT_ROLE");
 }
 async function begin(req){
  must(!busy&&!state&&!consumed,"ENROLL_BUSY");busy=true;
  try{
   const session=await identity(req);
   await locked(pool,async c=>{
    await checkLogin(c);must((await c.query("SELECT 1 FROM "+S+".owner_credential WHERE owner=$1",[p.owner])).rowCount===0,"ENROLL_EXISTS");
    // Consume the durable permit before issuing the challenge. A restart, cancellation or
    // failed verification cannot revive it. Admin must independently authorise any new permit.
    const r=await c.query("UPDATE "+S+".owner_enrollment_permit SET used_at=clock_timestamp() WHERE id=$1 AND owner=$2 AND account_digest=$3 AND expires_at=$4 AND expires_at>clock_timestamp() AND used_at IS NULL RETURNING id",[p.id,p.owner,accountDigest,new Date(p.expiresAt)]);
    must(r.rowCount===1,"ENROLL_PERMIT_CONSUMED");
   });
   const options=await generateRegistrationOptions({rpName:"Pocket Task Stewardship",rpID,userName:p.owner,userID:randomBytes(32),attestationType:"none",authenticatorSelection:{userVerification:"required",residentKey:"preferred"},supportedAlgorithmIDs:[-7],timeout:60000});
   must(Date.now()<p.expiresAt&&await identity(req)===session,"ENROLL_SESSION");
   state=Object.freeze({id:randomUUID(),session,challenge:options.challenge,expiresAt:Math.min(Date.now()+60000,p.expiresAt)});
   return {id:state.id,options};
  }finally{busy=false;}
 }
 async function finish(req,id,response){
  must(!busy&&state&&!consumed&&id===state.id,"ENROLL_CHALLENGE");busy=true;
  const s=state;
  try{
   must(Date.now()<s.expiresAt&&await identity(req)===s.session,"ENROLL_SESSION");
   // The durable permit was already consumed before issuing the challenge; now consume the in-memory challenge before verification or persistence.
   consumed=true;state=null;
   const v=await verifyRegistrationResponse({response,expectedChallenge:s.challenge,expectedOrigin:origin,expectedRPID:rpID,requireUserVerification:true,supportedAlgorithmIDs:[-7]});
   const cred=v.registrationInfo?.credential;
   must(v.verified&&v.registrationInfo.userVerified===true&&cred&&typeof cred.id==="string"&&cred.id===response.id&&cred.publicKey?.byteLength>0&&cred.publicKey.byteLength<=4096&&Number.isSafeInteger(cred.counter)&&cred.counter>=0&&cred.counter<=4294967295&&Date.now()<s.expiresAt,"ENROLL_PROOF");
   // Session still resolves after verification. No acceptance inferred from the browser alone.
   must(sessionCookie(req)&&digest(sessionCookie(req))===s.session&&await resolveOwnerSession(req)===p.owner,"ENROLL_SESSION");
   await locked(pool,async c=>{
    await checkLogin(c);must(Date.now()<s.expiresAt&&await resolveOwnerSession(req)===p.owner,"ENROLL_EXPIRED");
    const r=await c.query("INSERT INTO "+S+".owner_credential(owner,credential_id,public_key,sign_count,enabled) VALUES($1,$2,$3,$4,true) ON CONFLICT DO NOTHING RETURNING owner",[p.owner,cred.id,Buffer.from(cred.publicKey),cred.counter]);
    must(r.rowCount===1&&r.rows[0].owner===p.owner,"ENROLL_EXISTS");
   });
   return Object.freeze({result:"ENROLLED"});
  }finally{busy=false;}
 }
 const root="/task-owner-enrollment",paths=new Set([root,root+"/ui.js",root+"/begin",root+"/finish",root+"/cancel"]);
 const html='<!doctype html><html lang="en"><meta charset="utf-8"><title>Task owner enrolment</title><main><h1>Register a Task Stewardship passkey</h1><p>This is a separate owner credential, not approval of any task.</p><button id="register">Register passkey</button><button id="cancel">Cancel</button><p id="status" role="status"></p></main><script src="/task-owner-enrollment/ui.js"></script></html>';
 const script='(()=>{"use strict";const q=id=>document.getElementById(id);let busy=false;const status=s=>q("status").textContent=s;async function post(p,x){const r=await fetch("/task-owner-enrollment/"+p,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(x),cache:"no-store",redirect:"error"});if(!r.ok)throw Error("Refused");return r.json();}q("register").onclick=async()=>{if(busy)return;busy=true;q("register").disabled=true;try{const c=await post("begin",{});const publicKey=PublicKeyCredential.parseCreationOptionsFromJSON(c.options);const proof=await navigator.credentials.create({publicKey});if(!proof)throw Error("Cancelled");const r=await post("finish",{id:c.id,response:proof.toJSON()});status(r.result==="ENROLLED"?"Owner credential enrolled.":"Not confirmed.");}catch{status("Not confirmed. Reconcile with the operator before trying again.");}finally{busy=false;}};q("cancel").onclick=async()=>{if(busy)return;try{await post("cancel",{});q("register").disabled=true;status("Cancelled.");}catch{status("Cancellation not confirmed.");}};})();';
 async function handle(req,res){
  try{
   await identity(req);
   if(req.method==="GET"&&req.url===root)return send(res,200,html,"text/html; charset=utf-8");
   if(req.method==="GET"&&req.url===root+"/ui.js")return send(res,200,script,"application/javascript; charset=utf-8");
   must(req.method==="POST"&&one(req,"origin")===origin&&one(req,"sec-fetch-site")==="same-origin","ENROLL_ORIGIN");
   const x=await body(req);
   if(req.url===root+"/begin"){must(exact(x,[]),"ENROLL_INPUT");return send(res,200,await begin(req));}
   if(req.url===root+"/finish"){must(exact(x,["id","response"]),"ENROLL_INPUT");return send(res,200,await finish(req,x.id,x.response));}
   if(req.url===root+"/cancel"){must(exact(x,[])&&!busy,"ENROLL_INPUT");state=null;consumed=true;return send(res,200,{result:"CANCELLED"});}
   return send(res,405,{result:"DENY"});
  }catch{return send(res,409,{result:"UNVERIFIED"});}
 }
 return Object.freeze({begin,finish,matches:req=>paths.has(req.url),handle,close(){state=null;consumed=true;}});
}
module.exports={createOwnerEnrollment};
