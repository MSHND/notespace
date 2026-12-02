"use strict";
// Prepared changed-boundary fictional witness; no live provider or database.
const assert=require("node:assert/strict"),http=require("node:http");
const {createDedicatedConnection,createStrictLegacyVerifier,READ,WRITE,ROOT}=require("./dedicated-task-connection.js");
const {createProjectDocumentsApplication}=require("../../../../sync-service/pocket-project-documents-application.js");
(async()=>{
 const jose=await import("jose"),{publicKey,privateKey}=await jose.generateKeyPair("RS256",{extractable:true});
 const jwk=await jose.exportJWK(publicKey);Object.assign(jwk,{kid:"fictional-g27",alg:"RS256",use:"sig"});
 const issuer="https://fictional.invalid/",legacyResource=issuer+"project-docs/mcp",taskResource=issuer+"task-stewardship/mcp";
 const legacy={issuer,audience:legacyResource,resourceUrl:legacyResource,mcpRoot:"/project-docs/mcp",resourceMetadataUrl:issuer+".well-known/oauth-protected-resource/project-docs/mcp",readScope:"pocket.project-documents.read",writeScope:"pocket.project-documents.write",jwksUrl:issuer+".well-known/jwks.json"};
 const cfg={...legacy,audience:taskResource,resourceUrl:taskResource,mcpRoot:ROOT,resourceMetadataUrl:issuer+".well-known/oauth-protected-resource"+ROOT};
 const regs=[{role:"steward",subject:"fictional-user",clientId:"fictional-steward",principal:"steward",delegatedOnly:true,machineDisabled:true},{role:"worker",subject:"fictional-user",clientId:"fictional-worker",principal:"worker",delegatedOnly:true,machineDisabled:true}];
 let enabled=true,wrongRole=false,reads=0;
 const policy={async resolveIdentity(x){const r=regs.find(r=>r.subject===x.subject&&r.clientId===x.client&&x.issuer===issuer&&x.audience===taskResource&&x.resourceUrl===taskResource);return enabled&&r?{role:wrongRole?"owner":r.role,principal:r.principal}:null;}};
 const previousFetch=globalThis.fetch;
 globalThis.fetch=async (url,init)=>String(url)===cfg.jwksUrl?new Response(JSON.stringify({keys:[jwk]}),{status:200,headers:{"content-type":"application/json"}}):previousFetch(url,init);
 let server;
 try{
  const d=createDedicatedConnection({config:cfg,legacyConfig:legacy,registrations:regs,policy});
  assert.throws(()=>createDedicatedConnection({config:{...cfg,audience:legacyResource},legacyConfig:legacy,registrations:regs,policy}));
  assert.throws(()=>createDedicatedConnection({config:cfg,legacyConfig:legacy,registrations:[regs[0],{...regs[1],clientId:regs[0].clientId}],policy}));
  const service={async read(){return {fictional:true};},async receipt(){return {fictional:true};}};
  const taskApp=d.application(service);
  const legacyStore={async list(){reads++;return [];},async read(){throw Error("UNEXPECTED");},async create(){throw Error("UNEXPECTED");},async update(){throw Error("UNEXPECTED");}};
  const legacyVerifier=createStrictLegacyVerifier(legacy);
  const legacyApp=createProjectDocumentsApplication({config:legacy,store:legacyStore,tokenVerifier:legacyVerifier});
  server=http.createServer(async(req,res)=>{try{const app=taskApp.matches(req)?taskApp:legacyApp.matches(req)?legacyApp:null;if(app)await app.handle(req,res);else{res.statusCode=404;res.end();}}catch{res.statusCode=500;res.end();}});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port;
  const token=({aud=taskResource,sub="fictional-user",client="fictional-steward",scopes=READ+" "+WRITE,claims={},expiry="4m"}={})=>new jose.SignJWT({scope:scopes,azp:client,gty:"authorization_code",...claims}).setProtectedHeader({alg:"RS256",kid:jwk.kid}).setIssuer(issuer).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime(expiry).sign(privateKey);
  const steward=await token(),worker=await token({client:"fictional-worker"}),old=await token({aud:legacyResource,scopes:legacy.readScope+" "+legacy.writeScope});
  const metadata=async path=>{const r=await previousFetch(base+path);assert.equal(r.status,200);return r.json();};
  const tm=await metadata(new URL(cfg.resourceMetadataUrl).pathname),lm=await metadata(new URL(legacy.resourceMetadataUrl).pathname);
  assert.equal(tm.resource,taskResource);assert.deepEqual(tm.scopes_supported,[READ,WRITE]);assert.equal(lm.resource,legacyResource);assert.deepEqual(lm.scopes_supported,[legacy.readScope,legacy.writeScope]);
  async function rpc(path,t,method,params={}){const r=await previousFetch(base+path,{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream",authorization:"Bearer "+t},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});const s=await r.text();let body;try{body=JSON.parse(s);}catch{const line=s.split("\n").find(x=>x.startsWith("data: "));if(line)body=JSON.parse(line.slice(6));}return {status:r.status,body};}
  const names=async(path,t)=>{const r=await rpc(path,t,"tools/list");assert.equal(r.status,200);return r.body.result.tools.map(x=>x.name).sort();};
  assert.deepEqual(await names(ROOT,steward),["task_check","task_read","task_receipt","task_transition","task_view","worker_check"].sort());
  assert.deepEqual(await names(ROOT,worker),["task_receipt","worker_check","worker_transition"].sort());
  assert.deepEqual(await names(legacy.mcpRoot,old),["create_project_document","list_project_documents","read_project_document","update_project_document"].sort());
  assert.equal((await rpc(ROOT,old,"tools/list")).status,401);
  assert.equal((await rpc(legacy.mcpRoot,steward,"tools/list")).status,401);
  assert.equal((await rpc(legacy.mcpRoot,worker,"tools/list")).status,401);
  assert.equal((await rpc(legacy.mcpRoot,await token({aud:[legacyResource,taskResource],scopes:legacy.readScope+" "+READ}),"tools/list")).status,401);
  assert.equal((await rpc(legacy.mcpRoot,await token({aud:legacyResource,scopes:legacy.readScope+" "+READ}),"tools/list")).status,401);
  assert.deepEqual(await names(legacy.mcpRoot,await token({aud:[legacyResource,issuer+"userinfo"],scopes:legacy.readScope+" openid"})),await names(legacy.mcpRoot,old));
  const legacyAttempt=await rpc(ROOT,steward,"tools/call",{name:"list_project_documents",arguments:{}});assert.equal(legacyAttempt.body.result.isError,true);assert.equal(reads,0);
  const workerAttempt=await rpc(ROOT,worker,"tools/call",{name:"task_read",arguments:{task:"fictional"}});assert.equal(workerAttempt.body.result.isError,true);
  const oldList=await rpc(legacy.mcpRoot,old,"tools/call",{name:"list_project_documents",arguments:{}});assert.deepEqual(oldList.body.result.structuredContent,{documents:[]});assert.equal(reads,1);
  for(const bad of [await token({scopes:READ+" "+legacy.readScope}),await token({scopes:READ+" offline_access"}),await token({client:"unknown"}),await token({claims:{client_id:"mismatch"}}),await token({sub:"fictional@clients"}),await token({claims:{gty:"client_credentials"}}),await token({expiry:"-1m"}),await token({aud:[taskResource,legacyResource]}),await token({scopes:"openid"})])assert.equal((await rpc(ROOT,bad,"tools/list")).status,401);
  assert.deepEqual(await d.check(steward),{result:"PASS"});assert.deepEqual(await d.check(worker),{result:"PASS"});assert.deepEqual(await d.check(await token({scopes:READ})),{result:"DENY"});
  enabled=false;assert.equal((await rpc(ROOT,steward,"tools/list")).status,401);enabled=true;wrongRole=true;assert.equal((await rpc(ROOT,steward,"tools/list")).status,401);
  console.log("DEDICATED_CONNECTION_WITNESS=PASS");
 }finally{globalThis.fetch=previousFetch;if(server)await new Promise(resolve=>server.close(resolve));}
})().catch(()=>{console.error("DEDICATED_CONNECTION_WITNESS=FAIL");process.exitCode=1;});
