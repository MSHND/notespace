"use strict";
// One separately approved integrated fictional verification; never run against live infrastructure.
const assert=require("node:assert/strict"),fs=require("node:fs"),http=require("node:http"),path=require("node:path");
const {randomUUID}=require("node:crypto"),{execFileSync}=require("node:child_process"),{Pool}=require("pg");
const {S,LOCK,hash,depResource}=require("./core.js");
const {createIsolatedTaskApplication}=require("./surface.js");
const {dryRun,cutoverFixture,sha}=require("./migration.js");
const {createProjectDocumentsPostgresStore}=require("../../../sync-service/pocket-project-documents-postgres-store.js");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
// Bounded fictional diagnostics: never print raw messages, stacks, tokens, bodies or SQL.
const diagnostic={phase:"fixture-preflight",operation:"none",httpStatus:null,responseKind:"none",checks:0};
function stage(phase){diagnostic.phase=phase;diagnostic.operation="none";diagnostic.httpStatus=null;diagnostic.responseKind="none";}
function safeError(e){
 const tag=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(v)?v:"unclassified";
 const frames=String(e?.stack??"").split("\n").slice(1,13).flatMap(line=>{
   const m=line.match(/(?:^|[\s(/\\])([A-Za-z0-9_.-]+\.(?:js|cjs|mjs|ts)):(\d{1,7}):(\d{1,7})\)?\s*$/);
   return m?[m[1]+":"+m[2]+":"+m[3]]:[];
 }).slice(0,5);
 const property=typeof e?.message==="string"?e.message.match(/^Cannot read properties of (undefined|null) \(reading '([A-Za-z0-9_]{1,40})'\)$/):null;
 return {name:tag(e?.name),code:tag(e?.code),causeCode:tag(e?.cause?.code),...diagnostic,frames,...(property?{propertyOf:property[1],property:property[2]}:{})};
}
(async()=>{
 const uri=new URL(process.env.STEWARDSHIP_FIXTURE_DATABASE_URL||"invalid:");
 assert.equal(uri.protocol,"postgresql:");assert.equal(uri.hostname,"127.0.0.1");assert.equal(uri.username,"fixture");assert.equal(uri.pathname,"/task_stewardship_fixture");assert.equal(uri.search,"");assert.equal(uri.hash,"");
 for(const k of Object.keys(process.env))assert(!/^POCKET_PROJECT_DOCS_|^POCKET_SYNC_DATABASE_URL$|^DATABASE_URL$|^RENDER_/.test(k),"PROTECTED_ENV");
 const admin=new Pool({connectionString:uri.href,max:6,connectionTimeoutMillis:5000,query_timeout:20000});
 let runtime=null,server=null,app=null,config=null,store=null,passed=0,seq=0,jwksRequests=0;
 const bytes=Object.create(null);const check=()=>{passed++;diagnostic.checks=passed;};
 const waiters=async count=>{
   for(let i=0;i<100;i++){if((await admin.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND objid=$1",[LOCK])).rows[0].n>=count)return;await pause(20);}
   assert.fail("independent transaction waiters not observed");
 };
 const db=async(task)=>{const r=await admin.query("SELECT * FROM "+S+".task WHERE id=$1",[task]);assert.equal(r.rowCount,1);return r.rows[0];};
 const reservations=async(task)=>Number((await admin.query("SELECT count(*) n FROM "+S+".reservation WHERE task_id=$1",[task])).rows[0].n);
 const stopServer=async()=>{if(!server)return;const s=server;server=null;await new Promise((resolve,reject)=>{s.close(e=>e?reject(e):resolve());s.closeAllConnections?.();});};
 try{
   const pre=(await admin.query("SELECT current_database() db,current_user usr,host(inet_server_addr()) addr,current_setting('server_version_num') version")).rows[0];
   assert.equal(pre.db,"task_stewardship_fixture");assert.equal(pre.usr,"fixture");assert.equal(pre.addr,"127.0.0.1");assert(/^18[0-9]{4}$/.test(pre.version));
   assert.equal((await admin.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")).rows[0].n,0);
   // Retain and execute the original exact G6 witness without changing any of its assertions.
   const g6=execFileSync(process.execPath,[path.join(__dirname,"../TASK-STEWARDSHIP/witness.js")],{encoding:"utf8",timeout:90000,env:process.env});
   assert.match(g6,/TASK_STEWARDSHIP_WITNESS=PASS checks=29 compactViewBytes=/);console.log(g6.trim());check();
   stage("fixture-schema");
   await admin.query("CREATE TABLE public.pocket_sync_schema(schema_name text PRIMARY KEY,schema_version integer NOT NULL)");
   await admin.query(fs.readFileSync(path.join(__dirname,"../../../sync-service/migrations/004-pocket-project-documents.sql"),"utf8"));
   await admin.query(fs.readFileSync(path.join(__dirname,"schema.sql"),"utf8"));
   await admin.query(fs.readFileSync(path.join(__dirname,"migration-fixture.sql"),"utf8"));
   function newRuntime(){return new Pool({connectionString:uri.href,options:"-c role=task_stewardship_02_runtime",max:6,connectionTimeoutMillis:5000,query_timeout:15000});}
   stage("runtime-role");
   runtime=newRuntime();assert.equal((await runtime.query("SELECT current_user usr")).rows[0].usr,"task_stewardship_02_runtime");
   store=createProjectDocumentsPostgresStore({pool:runtime});
   stage("fictional-signing-key");
   const jose=await import("jose"),key=await jose.generateKeyPair("RS256");
   assert(key?.publicKey&&key?.privateKey,"fictional key pair missing");
   const publicJwk=await jose.exportJWK(key.publicKey);
   assert(publicJwk&&publicJwk.kty==="RSA"&&typeof publicJwk.n==="string"&&typeof publicJwk.e==="string"&&!Object.hasOwn(publicJwk,"d"),"fictional public JWK shape");
   const jwk={...publicJwk,kid:"fictional-only",use:"sig",alg:"RS256"};
   const issuer="https://fictional.invalid/",audience="fictional-task-02";
   const identity=new Map([["owner-a",["owner-client","owner"]],["steward-a",["steward-client","steward"]],["worker-a",["worker-client","worker"]],["worker-b",["other-worker-client","worker"]],["steward-b",["other-steward-client","steward"]]]);
   const briefs=new Map(),consents=new Map(),evidence=new Map();
   const policy={
     resolveIdentity(v){const a=identity.get(v.subject);return v.issuer===issuer&&v.audience===audience&&a&&a[0]===v.client?{principal:v.subject,role:a[1]}:null;},
     allowedTasks(a){return [...briefs].filter(([,b])=>b.approval[a.role]===a.principal).map(([id])=>id);},
     resolveBrief(task,digest,a){const b=briefs.get(task);return b&&b.briefDigest===digest&&b.approval[a.role]===a.principal?b:null;},
     confirmOwner(x){const c=consents.get(x.consent);return !!c&&c.current&&hash(c.confirmation)===hash(x);},
     isConsentCurrent(x){const c=consents.get(x.consent);return !!c&&c.current&&c.confirmation.task===x.task&&c.confirmation.scopeHash===x.scopeHash&&c.confirmation.briefDigest===x.briefDigest;},
     verifyEvidence(x){return evidence.has(x.evidence)&&hash(evidence.get(x.evidence))===hash(x);}
   };
   const resource="repo/fictional/files",temporary="provider/fictional/temp",protectedResource="provider/fictional/protected";
   const rw=(resource,mode="write")=>({resource,mode});
   function define(task,res,opts={}){
     const approval={owner:"owner-a",steward:"steward-a",worker:"worker-a",environment:"fictional",capability:"local-test",deadline:new Date(Date.now()+240000).toISOString(),resources:[rw(res)],operations:[{verb:"run",resource:res}],dependencies:[],temporaryNamespace:null,protected:[protectedResource],execution:"worker",...opts};
     const briefDigest=hash({task,approval});briefs.set(task,{briefRef:"fictional/"+task,briefDigest,approval});return briefs.get(task);
   }
   async function listen(port,enabled){
     server=http.createServer(async(req,res)=>{
       try{
         if(req.url==="/jwks"){jwksRequests++;res.setHeader("Connection","close");res.setHeader("Content-Type","application/json");res.end(JSON.stringify({keys:[jwk]}));return;}
         if(!app||!await app.handle(req,res)){res.statusCode=404;res.end();}
       }catch{if(!res.headersSent){res.statusCode=500;res.end();}else res.destroy();}
     });
     await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",resolve);});
     const actual=server.address().port,origin="http://127.0.0.1:"+actual;
     config={issuer,audience,jwksUrl:origin+"/jwks",resourceUrl:origin+"/project-docs/mcp",resourceMetadataUrl:origin+"/.well-known/oauth-protected-resource/project-docs/mcp",mcpRoot:"/project-docs/mcp",readScope:"fixture.docs.read",writeScope:"fixture.docs.write",taskReadScope:"fixture.tasks.read",taskWriteScope:"fixture.tasks.write"};
     app=createIsolatedTaskApplication({config,store,pool:runtime,policy,enabled});return actual;
   }
   stage("dormant-http-listener");
   const port=await listen(0,false);
   async function token(subject,client,scope="fixture.tasks.read fixture.tasks.write",aud=audience,exp="5m"){
     return new jose.SignJWT({scope,client_id:client,azp:client}).setProtectedHeader({alg:"RS256",kid:jwk.kid}).setIssuer(issuer).setAudience(aud).setSubject(subject).setIssuedAt().setExpirationTime(exp).sign(key.privateKey);
   }
   stage("fictional-tokens");
   const owner=await token("owner-a","owner-client"),steward=await token("steward-a","steward-client"),worker=await token("worker-a","worker-client"),wrongWorker=await token("worker-b","other-worker-client"),wrongSteward=await token("steward-b","other-steward-client"),spoof=await token("worker-a","owner-client"),expired=await token("worker-a","worker-client","fixture.tasks.read fixture.tasks.write",audience,Math.floor(Date.now()/1000)-10),wrongAud=await token("worker-a","worker-client","fixture.tasks.read fixture.tasks.write","wrong-audience");
   const legacy=await token("legacy-user","legacy-client","fixture.docs.read fixture.docs.write"),mixed=await token("worker-a","worker-client","fixture.docs.read fixture.docs.write fixture.tasks.read fixture.tasks.write");
   // Fixture RPCs use one fresh HTTP connection per request. No pooled socket crosses
   // a server restart, no redirect or retry, and the real signed HTTP/MCP route is retained.
   function fixturePost(url,headers,body){
     return new Promise((resolve,reject)=>{
       const endpoint=new URL(url);
       assert.equal(endpoint.protocol,"http:");assert.equal(endpoint.hostname,"127.0.0.1");
       const req=http.request(endpoint,{method:"POST",agent:false,headers:{...headers,Connection:"close","Content-Length":Buffer.byteLength(body)}},res=>{
         diagnostic.httpStatus=res.statusCode;
         const chunks=[];
         res.on("data",chunk=>chunks.push(chunk));
         res.once("error",reject);
         res.once("aborted",()=>reject(Object.assign(new Error("fixture HTTP response aborted"),{code:"FIXTURE_RESPONSE_ABORTED"})));
         res.once("end",()=>{
           if(!res.complete){reject(Object.assign(new Error("fixture HTTP response incomplete"),{code:"FIXTURE_RESPONSE_INCOMPLETE"}));return;}
           resolve({status:res.statusCode,headers:{get:name=>res.headers[name.toLowerCase()]??null},text:async()=>Buffer.concat(chunks).toString("utf8")});
         });
       });
       req.once("error",reject);
       req.end(body);
     });
   }
   async function rpc(tok,method,params,status=200,allowRpcError=false){
     const id=++seq,body=JSON.stringify({jsonrpc:"2.0",id,method,params});
     const operation=method==="tools/call"?params.name:method;
     diagnostic.operation=/^[a-z_/]{1,64}$/.test(operation)?operation:"other";diagnostic.httpStatus=null;diagnostic.responseKind="none";
     const response=await fixturePost(config.resourceUrl,{"Content-Type":"application/json",Accept:"application/json, text/event-stream",Authorization:"Bearer "+tok,"MCP-Protocol-Version":"2025-06-18"},body);
     diagnostic.httpStatus=response.status;const raw=await response.text();assert.equal(response.status,status,method);
     const k=method==="tools/call"?params.name:method;const c=bytes[k]??={requests:0,requestBytes:0,responseBytes:0};c.requests++;c.requestBytes+=Buffer.byteLength(body);c.responseBytes+=Buffer.byteLength(raw);
     if(status!==200)return null;
     const isSse=response.headers.get("content-type")?.includes("text/event-stream");diagnostic.responseKind=isSse?"sse":"json";
     const msg=isSse?raw.split(/\r?\n/).filter(l=>l.startsWith("data:")&&l.slice(5).trim()).map(l=>JSON.parse(l.slice(5).trim())).find(x=>x&&x.id===id):JSON.parse(raw);
     assert(msg&&typeof msg==="object"&&!Array.isArray(msg)&&msg.jsonrpc==="2.0"&&msg.id===id,"MCP response envelope");
     assert(Object.hasOwn(msg,"error")!==Object.hasOwn(msg,"result"),"MCP response must contain exactly one error or result");
     if(msg.error){diagnostic.responseKind="rpc-error";assert(allowRpcError&&msg.error.code===-32603,"unexpected JSON-RPC error");return {isError:true};}
     assert(msg.result&&typeof msg.result==="object"&&!Array.isArray(msg.result),"MCP result object missing");diagnostic.responseKind="result";return msg.result;
   }
   const list=async tok=>{const result=await rpc(tok,"tools/list",{});assert(Array.isArray(result.tools)&&result.tools.every(t=>t&&typeof t.name==="string"),"MCP tools list shape");return result.tools.map(t=>t.name);};
   const call=async(tok,name,args,deny=false)=>{const r=await rpc(tok,"tools/call",{name,arguments:args});if(deny){assert.equal(r.isError,true,name);check();return null;}assert(!r.isError&&r.structuredContent&&typeof r.structuredContent==="object"&&!Array.isArray(r.structuredContent),name);return r.structuredContent;};
   const act=(tok,x,deny=false)=>call(tok,["redeem","start","return"].includes(x.action)?"worker_transition":"task_transition",x,deny);
   const op=(task,action,extra={})=>({task,action,operation:randomUUID(),...extra});
   const pin=t=>({revision:t.revision,claim:t.claim,generation:t.generation});
   const bind=(t,invocation)=>({...pin(t),invocation});
   const read=task=>call(steward,"task_read",{task});
   async function currentEvidence(task,type,actor,extra={}){
     const t=await db(task),e="fictional-evidence-"+randomUUID();
     const x={type,task,generation:Number(t.generation),claim:t.claim,invocation:t.delegation?.invocation??null,scopeHash:t.scope_hash,resource:extra.resource??null,evidence:e,actor,result:extra.result??null};
     evidence.set(e,x);return e;
   }
   async function committed(tok,x){
     // A caller that loses a reply resolves the original operation, never repeats external work.
     const original=await act(tok,x);
     const receipt=await call(tok,"task_receipt",{task:x.task,operation:x.operation});
     assert.deepEqual(receipt.original,original);assert(receipt.historical);
     const again=await act(tok,x);assert.equal(again.historical,true);assert.deepEqual(again.original,original);check();
     return original;
   }
   async function prepare(task,res,opts={}){
     const b=define(task,res,opts);const p=await act(steward,op(task,"prepare",{briefDigest:b.briefDigest}));
     assert.equal(p.state,"PREPARED");await act(steward,op(task,"claim",{revision:p.revision}),true);
     const consent="consent-"+randomUUID(),x=op(task,"approve",{revision:p.revision,scopeHash:p.scopeHash,consent});
     await act(owner,x,true); // no independent owner confirmation
     const confirmation={task,briefDigest:b.briefDigest,scopeHash:p.scopeHash,revision:p.revision,generation:p.generation,consent,owner:"owner-a",deadline:b.approval.deadline};
     consents.set(consent,{confirmation,current:true});
     await act(steward,x,true);await act(owner,{...x,scopeHash:"0".repeat(64)},true);
     const ready=await act(owner,x);assert.equal(ready.state,"READY");check();return ready;
   }
   async function finishSteward(t){
     const ret=await committed(steward,op(t.task,"steward-return",{...pin(t),result:"PASS",evidence:await currentEvidence(t.task,"steward-cessation","steward-a",{result:"PASS"})}));
     const closed=await committed(steward,op(t.task,"close",{...pin(ret),evidence:await currentEvidence(t.task,"independent-reconciliation","steward-a")}));
     assert.equal(closed.state,"CLOSED");assert.equal(await reservations(t.task),0);check();return closed;
   }
   stage("dormant-legacy-routes");
   const stewardMode={worker:null,execution:"steward"};
   assert.equal((await list(legacy)).length,4);assert.equal((await list(steward)).length,4);
   await call(steward,"list_project_documents",{},true); // no generic scope in dormant module
   const snapshotContent="Fictional register\nPOCKET-EXAMPLE-A HELD\nPOCKET-EXAMPLE-B TERMINAL\n";
   const old=(await call(legacy,"create_project_document",{name:"shared.active-work",content:snapshotContent})).document;
   assert.equal(old.revision,1);check();
   // Enable only fictional task adapter; legacy authority remains until atomic fixture cutover.
   stage("enabled-scoped-auth");
   app=createIsolatedTaskApplication({config,store,pool:runtime,policy,enabled:true});
   assert.equal((await list(legacy)).length,4);assert((await list(steward)).includes("task_transition"));
   assert.deepEqual((await list(worker)).sort(),["task_receipt","worker_check","worker_transition"]);
   assert.deepEqual(await list(spoof),[]);await call(mixed,"read_project_document",{name:"shared.active-work"},true);
   await rpc(expired,"tools/list",{},401);await rpc(wrongAud,"tools/list",{},401);check();
   await call(steward,"task_view",{limit:1},true);
   stage("single-authority-migration");
   const makeManifest=doc=>({sourceRevision:doc.revision,sourceSha:sha(Buffer.from(doc.content,"utf8")),inventory:["POCKET-EXAMPLE-A","POCKET-EXAMPLE-B"],mapping:[{task:"POCKET-EXAMPLE-A",oldState:"HELD",evidence:"fictional-hold",quiescent:true},{task:"POCKET-EXAMPLE-B",oldState:"TERMINAL",evidence:"fictional-terminal",quiescent:true}]});
   const m1=makeManifest(old);assert.equal(dryRun(old,m1).mapping[0].state,"HOLD");
   assert.throws(()=>dryRun(old,{...m1,mapping:m1.mapping.slice(0,1)}));assert.throws(()=>dryRun(old,{...m1,sourceSha:"0".repeat(64)}));check();
   const changed=(await call(legacy,"update_project_document",{name:"shared.active-work",expected_revision:old.revision,content:old.content+"Fictional late writer\n"})).document;
   await assert.rejects(cutoverFixture({pool:admin,manifest:m1,confirm:async()=>true}),/SOURCE_DRIFT/);
   const m2=makeManifest(changed),expected=dryRun(changed,m2);let signal,release;
   const entered=new Promise(r=>signal=r),gate=new Promise(r=>release=r);
   const cut=cutoverFixture({pool:admin,manifest:m2,confirm:async x=>{assert.equal(x.sourceSha,expected.sourceSha);assert.equal(x.mappingHash,expected.mappingHash);signal();await gate;return true;}});
   await entered;const late=rpc(legacy,"tools/call",{name:"update_project_document",arguments:{name:"shared.active-work",expected_revision:changed.revision,content:"forbidden stale writer"}},200,true).then(result=>assert.equal(result.isError,true));late.catch(()=>{});
   try{await waiters(1);}finally{release();}
   const cutReceipt=await cut;assert.equal(cutReceipt.epoch,2);await late;
   const archived=(await admin.query("SELECT * FROM "+S+".legacy_archive")).rows[0];assert.equal(archived.content,changed.content);assert.equal(archived.source_sha,sha(Buffer.from(changed.content,"utf8")));assert.deepEqual(archived.mapping,expected.mapping);
   assert.equal((await call(legacy,"read_project_document",{name:"shared.active-work"})).document.content,changed.content);
   await call(legacy,"create_project_document",{name:"unrelated",content:"still available"});check();

   // Direct concurrent HTTP claim races using independent waiting PostgreSQL backends.
   async function race(left,right){
     const c=await admin.connect();let a,b;
     try{await c.query("BEGIN");await c.query("SELECT pg_advisory_xact_lock($1)",[LOCK]);a=left();b=right();a.catch(()=>{});b.catch(()=>{});await waiters(2);await c.query("COMMIT");return await Promise.allSettled([a,b]);}
     finally{await c.query("ROLLBACK").catch(()=>{});c.release();}
   }
   const raceClaim=t=>act(steward,op(t.task,"claim",{revision:t.revision}));
   const wins=rs=>rs.filter(v=>v.status==="fulfilled").map(v=>v.value);
   stage("concurrent-claims");
   const a=await prepare("POCKET-A",resource+"/a",stewardMode),b=await prepare("POCKET-B",resource+"/b",stewardMode);
   const disjoint=wins(await race(()=>raceClaim(a),()=>raceClaim(b)));assert.equal(disjoint.length,2);check();
   for(const t of disjoint)await finishSteward(t);
   const c=await prepare("POCKET-C",resource+"/c",stewardMode),d=await prepare("POCKET-D",resource+"/c/child",stewardMode);
   const overlap=wins(await race(()=>raceClaim(c),()=>raceClaim(d)));assert.equal(overlap.length,1);check();await finishSteward(overlap[0]);
   const e=await prepare("POCKET-E",resource+"/e",stewardMode);
   const same=wins(await race(()=>raceClaim(e),()=>raceClaim(e)));assert.equal(same.length,1);check();
   const sc=same[0];await call(steward,"task_check",{task:sc.task,claim:sc.claim,generation:sc.generation,verb:"run",resource:resource+"/e"});
   await call(steward,"task_check",{task:sc.task,claim:sc.claim,generation:sc.generation,verb:"run",resource:resource+"/other"},true);
   await finishSteward(sc);
   stage("delegation-and-revocation");
   const w=await prepare("POCKET-WORK",temporary,{resources:[rw(temporary)],temporaryNamespace:temporary});
   const claimed=await committed(steward,op(w.task,"claim",{revision:w.revision}));
   await act(wrongSteward,op(w.task,"delegate",pin(claimed)),true);
   const delegated=await committed(steward,op(w.task,"delegate",pin(claimed)));
   const inv=delegated.invocation,redeem=op(w.task,"redeem",bind(delegated,inv));
   await act(wrongWorker,redeem,true);
   const redeemed=await committed(worker,redeem);assert.equal(redeemed.state,"REDEEMED");check();
   const workerCheck={task:w.task,claim:claimed.claim,generation:claimed.generation,invocation:inv,verb:"run",resource:temporary};
   await call(worker,"worker_check",workerCheck,true);
   const beforeStart=await read(w.task);
   await act(worker,op(w.task,"start",{...bind(beforeStart,inv),evidence:"unverified-start"}),true);
   const started=await act(worker,op(w.task,"start",{...bind(beforeStart,inv),evidence:await currentEvidence(w.task,"actual-start","worker-a")}));
   assert.equal(started.state,"UNDERWAY");assert.equal((await call(worker,"worker_check",workerCheck)).allowed,true);
   await call(worker,"worker_check",{...workerCheck,resource:protectedResource},true);
   await call(worker,"task_view",{limit:1},true);
   const t0=await db(w.task);consents.get(t0.consent_ref).current=false;
   await call(worker,"worker_check",workerCheck,true);
   const revoked=await act(owner,op(w.task,"revoke",{revision:started.revision}));assert.equal(revoked.state,"HOLD");assert((await reservations(w.task))>0);
   // Stop the actual HTTP listener and replace runtime pool and verifier. Database is unchanged.
   stage("restart-and-recovery");
   const oldServer=server,oldRuntime=runtime,oldStore=store,oldApp=app,oldResource=config.resourceUrl,oldJwks=config.jwksUrl,oldJwksRequests=jwksRequests;
   await stopServer();assert.equal(oldServer.listening,false);await runtime.end();
   runtime=newRuntime();store=createProjectDocumentsPostgresStore({pool:runtime});
   assert.equal(await listen(port,true),port);assert.equal(config.resourceUrl,oldResource);assert.equal(config.jwksUrl,oldJwks);
   assert.notEqual(server,oldServer);assert.notEqual(runtime,oldRuntime);assert.notEqual(store,oldStore);assert.notEqual(app,oldApp);
   assert.equal((await read(w.task)).state,"HOLD");
   assert(jwksRequests>oldJwksRequests,"restarted verifier must fetch fictional JWKS");
   const past=await call(steward,"task_receipt",{task:w.task,operation:redeem.operation},true);assert.equal(past,null); // no worker receipt disclosure
   await call(worker,"worker_check",workerCheck,true);await rpc(expired,"tools/list",{},401);
   const tempId=temporary+"/created-id";
   const lateBind=await act(steward,op(w.task,"bind-cleanup",{...pin(await read(w.task)),resource:tempId,evidence:await currentEvidence(w.task,"independent-temporary-resource","steward-a",{resource:tempId})}));
   await call(steward,"worker_check",{...workerCheck,verb:"cleanup",resource:tempId});await call(steward,"worker_check",{...workerCheck,verb:"cleanup",resource:temporary+"/unrelated"},true);
   const recovered=await act(steward,op(w.task,"recover-return",{...pin(lateBind),evidence:await currentEvidence(w.task,"independent-worker-cessation","steward-a")}));
   assert((await reservations(w.task))>0);
   const closed=await committed(steward,op(w.task,"close",{...pin(recovered),evidence:await currentEvidence(w.task,"independent-reconciliation","steward-a")}));
   assert.equal(closed.result,"STOP");assert.equal(await reservations(w.task),0);check();
   // Normal worker return and genuine concurrent single redemption, with exact historical receipt.
   stage("worker-return-and-expiry");
   const normal=await prepare("POCKET-NORMAL",resource+"/normal");
   const nc=await raceClaim(normal),nd=await committed(steward,op(normal.task,"delegate",pin(nc)));
   const redemptionRace=await race(()=>act(worker,op(normal.task,"redeem",bind(nd,nd.invocation))),()=>act(worker,op(normal.task,"redeem",bind(nd,nd.invocation))));
   assert.equal(wins(redemptionRace).length,1);check();
   const nr=await read(normal.task);
   const ns=await act(worker,op(normal.task,"start",{...bind(nr,nd.invocation),evidence:await currentEvidence(normal.task,"actual-start","worker-a")}));
   const validCheck={task:normal.task,claim:nc.claim,generation:nc.generation,invocation:nd.invocation,verb:"run",resource:resource+"/normal"};
   await call(worker,"worker_check",validCheck);
   await call(worker,"worker_check",{...validCheck,generation:nc.generation+1},true);
   const shortToken=await token("worker-a","worker-client","fixture.tasks.read fixture.tasks.write",audience,Math.floor(Date.now()/1000)+3);
   const locked=await admin.connect();let pending;
   try{
     await locked.query("BEGIN");await locked.query("SELECT pg_advisory_xact_lock($1)",[LOCK]);
     pending=call(shortToken,"worker_check",validCheck,true);pending.catch(()=>{});await waiters(1);
     await pause(3300);await locked.query("COMMIT");await pending;
   }finally{await locked.query("ROLLBACK").catch(()=>{});locked.release();}
   assert((await reservations(normal.task))>0);check();
   const returned=await committed(worker,op(normal.task,"return",{...bind(await read(normal.task),nd.invocation),result:"PASS",evidence:await currentEvidence(normal.task,"worker-cessation","worker-a",{result:"PASS"})}));
   const normalClose=op(normal.task,"close",{...pin(await read(normal.task)),evidence:await currentEvidence(normal.task,"independent-reconciliation","steward-a")});
   await committed(steward,normalClose);
   await act(steward,{...normalClose,evidence:"different-request-same-operation"},true);
   assert.equal(returned.state,"HOLD");assert.equal(await reservations(normal.task),0);check();
   stage("cancel-and-withdraw");
   const cancel=await prepare("POCKET-CANCEL",resource+"/cancel");
   const cc=await raceClaim(cancel),cd=await committed(steward,op(cancel.task,"delegate",pin(cc)));
   const cancelled=await act(steward,op(cancel.task,"cancel-unredeemed",{...pin(cd),evidence:await currentEvidence(cancel.task,"unredeemed-cessation","steward-a")}));
   await act(worker,op(cancel.task,"redeem",bind(cd,cd.invocation)),true);
   const done=await committed(steward,op(cancel.task,"close",{...pin(cancelled),evidence:await currentEvidence(cancel.task,"independent-reconciliation","steward-a")}));assert.equal(done.result,"STOP");
   const withdrawn=await prepare("POCKET-WITHDRAW",resource+"/withdraw",stewardMode);
   const wh=await act(owner,op(withdrawn.task,"revoke",{revision:withdrawn.revision}));assert.equal(wh.state,"HOLD");await act(steward,op(withdrawn.task,"claim",{revision:wh.revision}),true);assert.equal(await reservations(withdrawn.task),0);check();

   // Prove ordinary runtime audit/consent privilege enforcement, and transactional rollback.
   stage("audit-privileges-and-rollback");
   for(const table of ["audit","consent"]){
     for(const query of ["UPDATE "+S+"."+table+" SET task_id=task_id","DELETE FROM "+S+"."+table,"TRUNCATE "+S+"."+table]){
       await assert.rejects(runtime.query(query),e=>e.code==="42501");check();
     }
   }
   const rb=await prepare("POCKET-ROLLBACK",resource+"/rollback",stewardMode);
   await admin.query("CREATE FUNCTION "+S+".reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.task_id='POCKET-ROLLBACK' AND NEW.action='claim' THEN RAISE EXCEPTION 'fixture rollback'; END IF; RETURN NEW; END $$");
   await admin.query("CREATE TRIGGER reject_audit BEFORE INSERT ON "+S+".audit FOR EACH ROW EXECUTE FUNCTION "+S+".reject_audit()");
   await act(steward,op(rb.task,"claim",{revision:rb.revision}),true);assert.equal((await db(rb.task)).state,"READY");assert.equal(await reservations(rb.task),0);check();
   // Explicit visibility projection, no broad worker access, bounded pages, and measured wire bytes.
   stage("visibility-and-pagination");
   define("POCKET-OTHER",resource+"/other",{steward:"steward-b"});
   const other=briefs.get("POCKET-OTHER");
   await act(wrongSteward,op("POCKET-OTHER","prepare",{briefDigest:other.briefDigest}));
   await call(steward,"task_read",{task:"POCKET-OTHER"},true);
   let after,all=[];
   do{const page=await call(steward,"task_view",{limit:3,...(after?{after}:{})});assert(page.tasks.length<=3);assert.equal(page.snapshot,false);all.push(...page.tasks.map(t=>t.task));after=page.next;}while(after);
   const direct=(await admin.query("SELECT id FROM "+S+".task WHERE approval->>'steward'='steward-a' ORDER BY id COLLATE \"C\"")).rows.map(t=>t.id);
   assert.deepEqual(all,direct);check();
   console.log("TASK_STEWARDSHIP_02_WITNESS=PASS checks="+passed+" wireBytes="+JSON.stringify(bytes));
 }catch(e){console.error("TASK_STEWARDSHIP_02_DIAGNOSTIC",JSON.stringify(safeError(e)));throw e;}
 finally{await stopServer().catch(()=>{});if(runtime)await runtime.end();await admin.end();}
})().catch(e=>{console.error("TASK_STEWARDSHIP_02_WITNESS=FAIL",JSON.stringify(safeError(e)));process.exitCode=1;});
