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
  // Read actual table rows, not substring matches across unrelated rows.
  // Older upstream UI uses Namespace Sandbox/Yes; the layer-1 type UI uses
  // Layer 1 Sandbox/Namespace. Require a unique affirmative row in each category.
  const rows=await p.locator("tr").evaluateAll(rs=>rs.map(r=>Array.from(r.cells,c=>c.innerText.trim())));
  const positive=(labels,values)=>{
   const found=rows.filter(r=>r.length===2&&labels.includes(r[0]));
   return found.length===1&&values.includes(found[0][1]);
  };
  assert.ok(positive(["Layer 1 Sandbox"],["Namespace"])||positive(["Namespace Sandbox"],["Yes"]));
  assert.ok(positive(["PID namespaces"],["Yes"]));
  assert.ok(positive(["Seccomp-BPF sandbox","Seccomp-BPF Enabled (Chrome)"],["Yes"]));
  const version=await b.newPage();
  await version.goto("chrome://version",{timeout:10000});
  const cmd=await version.locator("#command_line").innerText();
  assert.doesNotMatch(cmd,/(?:^|\s)--(?:no-sandbox|disable-seccomp-filter-sandbox|disable-namespace-sandbox|disable-gpu-sandbox)(?:\s|$|=)/);
  assert.match(b.version(),/^140\.0\.7339\.16$/);
  console.log("WE01_NATIVE_CHROMIUM_SANDBOX=PASS");
 }finally{await b.close();}
}
main().catch(()=>{console.error("WE01_NATIVE_CHROMIUM_SANDBOX=STOP");process.exitCode=1;});
