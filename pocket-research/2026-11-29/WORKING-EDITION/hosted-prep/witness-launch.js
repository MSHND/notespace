"use strict";
const {spawnSync}=require("node:child_process"),path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const {Client}=require("pg");
const here=__dirname,root=path.resolve(here,"../../../..");
const names=["WE01_HOSTED_ORIGIN","WE01_HOSTED_SHA","WE01_HOSTED_POLICY_ID","WE01_HOSTED_ALPHA_SECRET","WE01_HOSTED_READONLY_DB","WE01_HOSTED_DB_HOST"];
const e={PATH:"/usr/local/bin:/usr/bin:/bin",HOME:process.env.WE01_RUN_TMP,TMPDIR:process.env.WE01_RUN_TMP,
 NODE_PATH:path.join(here,"browser/node_modules"),PLAYWRIGHT_BROWSERS_PATH:path.join(here,"browser/cache"),
 CHROME_BIN:path.join(here,"browser/cache/chromium-1187/chrome-linux/chrome"),POCKET_WE01_HOSTED_WITNESS:"1"};
for(const k of names){assert.ok(process.env[k]);e[k]=process.env[k];}
const tmp=process.env.WE01_RUN_TMP;
function run(label,seconds,args,check){
 const log=path.join(tmp,label+".log"),fd=fs.openSync(log,"wx",0o600);
 let r;
 try{r=spawnSync("/usr/bin/timeout",["--signal=TERM","--kill-after=10s",seconds+"s",process.execPath,...args],{cwd:root,env:e,stdio:["ignore",fd,fd],timeout:(seconds+15)*1000});}
 finally{fs.closeSync(fd);}
 assert.equal(r.status,0);
 const s=fs.readFileSync(log,"utf8");
 check(s);
 fs.unlinkSync(log);
 console.log("WE01_"+label+"=PASS");
}
async function main(){
 assert.ok(process.getuid()>0&&/^we01-hosted-[a-f0-9-]{36}$/.test(e.WE01_HOSTED_POLICY_ID)&&e.WE01_HOSTED_ALPHA_SECRET.length>=32);
 const negatives=require("./hosted-negatives.js");
 negatives.validate();
 run("SANDBOX",40,[path.join(here,"sandbox-preflight.js")],s=>assert.match(s,/^WE01_NATIVE_CHROMIUM_SANDBOX=PASS$/m));
 run("ACL",30,[path.join(here,"observer-preflight.js")],s=>assert.match(s,/^WE01_OBSERVER_EFFECTIVE_ACL_EMPTY=PASS$/m));
 const c=new Client({connectionString:e.WE01_HOSTED_READONLY_DB,connectionTimeoutMillis:5000,statement_timeout:5000});
 try{
  await c.connect();
  const {rows:[r]}=await c.query("SELECT rolvaliduntil=$1::timestamptz AND rolvaliduntil>now()+interval '7 minutes' AS ok FROM pg_roles WHERE rolname=current_user",[process.env.WE01_POLICY_EXPIRES_AT]);
  assert.equal(r.ok,true);
  assert.ok(Date.parse(process.env.WE01_POLICY_EXPIRES_AT)-Date.now()>=420000);
 // At most one invocation. No retries or baseline regressions.
 run("FUNCTIONAL",330,["--test","--test-reporter=tap","--test-name-pattern=^WE01 hosted fictional:",path.join(here,"../we01-browser-postgres.test.js")],s=>{
  assert.equal((s.match(/^ok \d+ - WE01 hosted fictional: actual gated HTTPS writing and independent persistent continuity$/gm)||[]).length,1);
  for(const [k,n] of Object.entries({tests:1,pass:1,fail:0,cancelled:0,skipped:0,todo:0})){
   assert.deepEqual([...s.matchAll(new RegExp("^# "+k+" (\\d+)$","gm"))].map(m=>Number(m[1])),[n]);
  }
 });
  console.log("WE01_FUNCTIONAL_SELECTED=1");
  // Keep the already-authenticated observer connection across the real expiry.
  // No reconnect, exported account session or second functional invocation.
  await negatives.controls(c);
 }finally{await c.end();}
}
main().catch(()=>{console.error("WE01_WITNESS=STOP");process.exitCode=1;});
