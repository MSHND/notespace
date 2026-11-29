"use strict";
// Only the exact temporary HTTPS origin; no application session or exported credential.
// Called once by the same independent observer process after the functional witness.
const assert=require("node:assert/strict"),https=require("node:https"),crypto=require("node:crypto");
const {setTimeout:sleep}=require("node:timers/promises");
const origin=process.env.WE01_HOSTED_ORIGIN,sha=process.env.WE01_HOSTED_SHA;
const docPath=process.env.WE01_DOCS_PATH;
const expiry=Date.parse(process.env.WE01_POLICY_EXPIRES_AT);
const gate="/pocket-alpha",api="/pocket-sync/v1/account/passkeys/registration/begin";
function request(path,method="GET",headers={},body){
 assert.ok(/^https:\/\/pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/.test(origin));
 assert.ok(path.startsWith("/")&&!path.startsWith("//"));
 return new Promise((resolve,reject)=>{
  const q=https.request(new URL(path,origin),{method,headers,servername:new URL(origin).hostname,timeout:8000,rejectUnauthorized:true,agent:false},r=>{
   const result={status:r.statusCode,build:r.headers["x-pocket-build"],cookies:r.headers["set-cookie"]||[]};
   r.resume();r.on("end",()=>resolve(result));r.on("error",reject);
  });q.on("timeout",()=>q.destroy(Error("timeout")));q.on("error",reject);q.end(body);
 });
}
async function snapshot(c){
 // Single read-only transaction for coherent counts and digests; do not retain record contents.
 await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
 try{
  const out=[];
  for(const t of ["pocket_sync_heads","pocket_sync_objects","pocket_sync_records"]){
   const {rows:[r]}=await c.query("SELECT count(*)::text AS n, coalesce(md5(string_agg(row_hash,',' ORDER BY row_hash)),'') AS digest FROM (SELECT md5(to_jsonb(x)::text) AS row_hash FROM public."+t+" x) q");
   out.push([t,r.n,r.digest]);
  }
  const {rows}=await c.query("SELECT collection,count(*)::text AS n FROM public.pocket_sync_records GROUP BY collection ORDER BY collection");
  out.push(rows);
  await c.query("COMMIT");return crypto.createHash("sha256").update(JSON.stringify(out)).digest("hex");
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}
}
function validate(){
 // Path comes from authenticated recorded configuration, never a live Project Documents call.
 assert.ok(typeof docPath==="string"&&/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(docPath)&&!docPath.startsWith("/pocket-sync")&&!docPath.startsWith("/pocket-alpha"));
 assert.ok(Number.isFinite(expiry)&&Date.now()<expiry-15000);
}
async function controls(c){
 validate();
 const form=new URLSearchParams({accessCode:process.env.WE01_HOSTED_ALPHA_SECRET}).toString();
 const opened=await request(gate+"/access","POST",{"Origin":origin,"Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(form)},form);
 assert.equal(opened.status,303);assert.equal(opened.build,sha);
 const cookies=opened.cookies.filter(x=>x.startsWith("__Host-pocket-alpha-access="));assert.equal(cookies.length,1);
 const cookie=cookies[0].split(";")[0];
 const beforeControls=await snapshot(c);
 const ok=await request("/", "GET",{Cookie:cookie});assert.equal(ok.status,200);assert.equal(ok.build,sha);
 const doc=await request(docPath,"GET",{Cookie:cookie});assert.equal(doc.status,404);assert.equal(doc.build,sha);
 const post=await request(docPath,"POST",{Cookie:cookie,Origin:origin,"Content-Type":"application/json","Content-Length":2},"{}");assert.equal(post.status,405);assert.equal(post.build,sha);
 console.log("WE01_PROJECT_DOCUMENTS_ABSENT=PASS");
 // Alternate Host is a synthetic invalid name, not a real tenant. TLS and network target
 // stay bound to the temporary origin. No cookie is transmitted on the alternate Host.
 const host=await request(gate,"GET",{Host:"we01-invalid.invalid"});
 assert.ok([400,403,404,421].includes(host.status));
 assert.ok(host.build===undefined);
 console.log("WE01_ALTERNATE_HOST_DENIED=PASS;LAYER=EDGE_OR_APP_UNRESOLVED");
 assert.equal(await snapshot(c),beforeControls);
 // Hold this exact observer socket across expiry. No reconnect or new login.
 // Re-check the actual pre-expiry gate shortly before the fixed deadline.
 const delay=expiry-Date.now()-5000;if(delay>0)await sleep(delay);
 assert.ok(Date.now()<expiry);
 const live=await request("/","GET",{Cookie:cookie});assert.equal(live.status,200);assert.equal(live.build,sha);
 const prior=await snapshot(c);
 assert.equal(prior,beforeControls);
 const {rows:[pre]}=await c.query("SELECT clock_timestamp() < $1::timestamptz AS before",[process.env.WE01_POLICY_EXPIRES_AT]);assert.equal(pre.before,true);
 const wait=expiry-Date.now()+1000;if(wait>0)await sleep(wait);
 const {rows:[after]}=await c.query("SELECT clock_timestamp() >= $1::timestamptz AS after",[process.env.WE01_POLICY_EXPIRES_AT]);assert.equal(after.after,true);
 const expired=await request("/","GET",{Cookie:cookie});assert.equal(expired.status,404);assert.equal(expired.build,undefined);
 const denied=await request(api,"POST",{Cookie:cookie,Origin:origin,"Content-Type":"application/json","Content-Length":2},"{}");assert.equal(denied.status,404);assert.equal(denied.build,undefined);
 assert.equal(await snapshot(c),prior);
 console.log("WE01_REAL_EXPIRY_GATE_AND_API_DENIAL_UNCHANGED_DB=PASS");
 console.log("WE01_WRONG_ACCOUNT=UNPROVED;WE01_WITHDRAWAL=UNPROVED;G25_OUTCOME=PARTIAL");
}
module.exports={validate,controls};
