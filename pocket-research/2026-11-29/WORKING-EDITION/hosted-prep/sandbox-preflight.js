"use strict";
const assert=require("node:assert/strict"),{chromium}=require("playwright-core"),fs=require("node:fs");
async function main(){
 assert.ok(typeof process.getuid==="function"&&process.getuid()>0);
 assert.ok(!process.env.POCKET_SYNC_DATABASE_URL&&!process.env.RENDER_API_KEY);
 const status=fs.readFileSync("/proc/self/status","utf8");
 assert.match(status,/^Seccomp:\s+2$/m);
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,chromiumSandbox:true,args:["--disable-dev-shm-usage"]});
 try{
  const p=await b.newPage();
  await p.goto("chrome://sandbox",{timeout:10000});
  const report=(await p.locator("body").innerText()).replace(/\s+/g," ");
  // Strict positive native sandbox evidence, no inference from a successful launch.
  assert.match(report,/Namespace Sandbox\s+Yes/i);
  assert.match(report,/PID namespaces\s+Yes/i);
  assert.match(report,/Seccomp-BPF sandbox\s+Yes/i);
  const version=await b.newPage();
  await version.goto("chrome://version",{timeout:10000});
  const cmd=await version.locator("#command_line").innerText();
  assert.doesNotMatch(cmd,/(?:^|\s)--(?:no-sandbox|disable-seccomp-filter-sandbox|disable-namespace-sandbox|disable-gpu-sandbox)(?:\s|$|=)/);
  assert.match(b.version(),/^140\.0\.7339\.16$/);
  console.log("WE01_NATIVE_CHROMIUM_SANDBOX=PASS");
 }finally{await b.close();}
}
main().catch(()=>{console.error("WE01_NATIVE_CHROMIUM_SANDBOX=STOP");process.exitCode=1;});
