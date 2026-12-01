"use strict";
// Dormant same-origin browser routes; no MCP approval or enrollment by chat.
const {must}=require("./database.js");
const {hash}=require("../core.js");
const ROOT="/task-owner";
const paths=new Set([ROOT,ROOT+"/ui.js",ROOT+"/begin",ROOT+"/finish"]);
const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Task confirmation</title><main><h1>Task confirmation</h1><label>Task <input id="task" maxlength="160"></label><label>Action <select id="action"><option value="approve">Approve</option><option value="withdraw">Withdraw</option></select></label><button id="review">Review exact scope</button><pre id="scope"></pre><button id="confirm" disabled>Confirm with passkey</button><button id="cancel">Cancel</button><p id="status" role="status"></p></main><script src="/task-owner/ui.js"></script></html>';
const script='(()=>{"use strict";const q=id=>document.getElementById(id);let pending=null,busy=false;const status=s=>q("status").textContent=s;const reset=()=>{pending=null;q("confirm").disabled=true;q("scope").textContent="";};async function post(path,body){const r=await fetch("/task-owner/"+path,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),cache:"no-store",redirect:"error"});if(!r.ok)throw Error("Refused");return r.json();}q("review").onclick=async()=>{if(busy)return;busy=true;reset();try{const c=await post("begin",{task:q("task").value,action:q("action").value});pending=c;q("scope").textContent=JSON.stringify({brief:c.brief,scope:c.intent},null,2);q("confirm").disabled=false;status("Review the exact scope before confirming.");}catch{status("Review unavailable.");}finally{busy=false;}};q("cancel").onclick=()=>{if(!busy){reset();status("Cancelled. No confirmation submitted.");}};for(const id of ["task","action"])q(id).onchange=()=>{if(!busy)reset();};q("confirm").onclick=async()=>{if(busy||!pending)return;busy=true;q("confirm").disabled=true;const c=pending;pending=null;try{const publicKey=PublicKeyCredential.parseRequestOptionsFromJSON(c.options);const proof=await navigator.credentials.get({publicKey});if(!proof){status("Cancelled.");return;}const r=await post("finish",{id:c.id,response:proof.toJSON()});status(r.result==="ACCEPTED"?"Confirmation accepted.":"Not confirmed. Reconcile before trying again.");}catch{status("Not confirmed. Reconcile before trying again.");}finally{reset();busy=false;}};})();';
function one(req,name){
 const values=[];const h=req.rawHeaders;
 if(!Array.isArray(h)||h.length%2)return null;
 for(let i=0;i<h.length;i+=2)if(String(h[i]).toLowerCase()===name)values.push(h[i+1]);
 return values.length===1&&typeof values[0]==="string"?values[0]:null;
}
function sessionCookie(req){
 const raw=one(req,"cookie");if(!raw||raw.length>4096)return null;
 const values=raw.split(";").map(x=>x.trim()).filter(x=>x.startsWith("__Host-pocket-sync-session=")).map(x=>x.slice("__Host-pocket-sync-session=".length));
 return values.length===1&&/^[A-Za-z0-9_-]{43}$/.test(values[0])?values[0]:null;
}
function createOwnerSessionResolver({syncApplication,ownerAccountId,ownerPrincipal}){
 must(typeof syncApplication?.resolveTaskOwnerSession==="function"&&/^[A-Za-z0-9_-]{43}$/.test(ownerAccountId)&&/^[a-z][a-z0-9-]{0,63}$/.test(ownerPrincipal),"OWNER_BINDING");
 return async req=>{const id=sessionCookie(req);if(!id)return null;try{return await syncApplication.resolveTaskOwnerSession(id)===ownerAccountId?ownerPrincipal:null;}catch{return null;}};
}
async function body(req){
 must(one(req,"content-type")==="application/json","BODY_TYPE");
 const n=one(req,"content-length");must(n&&/^[1-9][0-9]{0,5}$/.test(n)&&Number(n)<=32768&&!one(req,"transfer-encoding"),"BODY_LENGTH");
 let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;must(size<=Number(n),"BODY_SIZE");chunks.push(chunk);}
 must(size===Number(n),"BODY_SIZE");return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
}
function send(res,status,value,type="application/json; charset=utf-8"){
 res.statusCode=status;res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Content-Type",type);res.end(typeof value==="string"?value:JSON.stringify(value));
}
function exact(x,keys){return x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===keys.slice().sort().join(",");}
function createOwnerHttp({origin,resolveOwnerSession,ceremony,resolveReviewedBrief}){
 must(new URL(origin).origin===origin&&origin.startsWith("https://")&&typeof resolveOwnerSession==="function"&&ceremony&&typeof resolveReviewedBrief==="function","OWNER_HTTP");
 function matches(req){return paths.has(req.url);}
 async function handle(req,res){
  if(!matches(req))return false;
  try{
   if(!await resolveOwnerSession(req)||one(req,"authorization")!==null)return send(res,403,{result:"DENY"});
   if(req.method==="GET"&&req.url===ROOT)return send(res,200,html,"text/html; charset=utf-8");
   if(req.method==="GET"&&req.url===ROOT+"/ui.js")return send(res,200,script,"application/javascript; charset=utf-8");
   if(req.method!=="POST"||one(req,"origin")!==origin||one(req,"sec-fetch-site")!=="same-origin")return send(res,403,{result:"DENY"});
   const x=await body(req);
   if(req.url===ROOT+"/begin"){
    must(exact(x,["task","action"])&&typeof x.task==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(x.task)&&["approve","withdraw"].includes(x.action),"OWNER_INPUT");
    const c=await ceremony.begin(req,x.task,x.action);
    // The reviewed immutable brief is retrieved server-side, never supplied by the browser.
    const brief=await resolveReviewedBrief(c.intent.briefRef,c.intent.briefDigest);
    must(brief&&typeof brief==="object"&&!Array.isArray(brief)&&Buffer.byteLength(JSON.stringify(brief),"utf8")<=65536&&hash(brief)===c.intent.briefDigest,"BRIEF_DIGEST");
    return send(res,200,{...c,brief});
   }
   if(req.url===ROOT+"/finish"){
    must(exact(x,["id","response"])&&typeof x.id==="string"&&/^[0-9a-f-]{36}$/.test(x.id)&&x.response&&typeof x.response==="object","OWNER_INPUT");
    const outcome=await ceremony.finish(req,x.id,x.response);
    must(outcome&&["READY","HOLD","CLOSED"].includes(outcome.state),"OWNER_OUTCOME");
    return send(res,200,{result:"ACCEPTED"});
   }
   return send(res,405,{result:"DENY"});
  }catch{return send(res,409,{result:"UNVERIFIED"});}
 }
 return Object.freeze({matches,handle});
}
module.exports={createOwnerSessionResolver,createOwnerHttp,sessionCookie};
