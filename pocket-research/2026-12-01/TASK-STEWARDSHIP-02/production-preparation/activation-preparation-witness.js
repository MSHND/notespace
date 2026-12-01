"use strict";
// One focused fictional witness. Requires the SAME separately authorised fresh loopback PG18 runner.
const http=require("node:http");
const {createTaskRuntime}=require("./runtime-binding.js"),{createOwnerHttp,createOwnerSessionResolver}=require("./owner-http.js"),{checkAuthority,checkDatabase,createClientCheck}=require("./activation-check.js"),{createGitHubObserver}=require("./provider-observer.js"),{prepareTaskServer}=require("./live-entrypoint.js");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),{Pool}=require("pg");
const {hash,S}=require("../core.js"),{sha}=require("../migration.js");
const {prepareImport}=require("./import-plan.js"),{cutover}=require("./cutover.js"),{createEvidenceProducer}=require("./evidence.js"),{checkRole}=require("./database.js"),{createOwnerConfirmation}=require("./owner-confirmation.js");
const {createReviewedBriefResolver}=require("./reviewed-brief.js"),{createOwnerEnrollment}=require("./owner-enrollment.js"),{legacyDiagnostic}=require("./activation-operator.js"),{createGitHubTerminalObserver}=require("./provider-closure-observer.js");
let phase="preflight",checks=0;
const check=()=>checks++;
(async()=>{
 const uri=new URL(process.env.STEWARDSHIP_FIXTURE_DATABASE_URL||"invalid:");
 assert.equal(uri.protocol,"postgresql:");assert.equal(uri.hostname,"127.0.0.1");assert.equal(uri.username,"fixture");assert.equal(uri.pathname,"/task_stewardship_fixture");assert.equal(uri.search,"");assert.equal(uri.hash,"");
 for(const k of Object.keys(process.env))assert(!/^POCKET_PROJECT_DOCS_|^POCKET_SYNC_DATABASE_URL$|^DATABASE_URL$|^RENDER_/.test(k),"PROTECTED_ENV");
 const admin=new Pool({connectionString:uri.href,max:4,connectionTimeoutMillis:5000,statement_timeout:10000}),pools=[],connections={};let server=null,rt=null;
 try{
  const db=(await admin.query("SELECT current_database() db,current_user usr,host(inet_server_addr()) addr,current_setting('server_version_num') version")).rows[0];
  assert.equal(db.db,"task_stewardship_fixture");assert.equal(db.usr,"fixture");assert.equal(db.addr,"127.0.0.1");assert(/^18[0-9]{4}$/.test(db.version));
  assert.equal((await admin.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")).rows[0].n,0);check();
  phase="schema";await admin.query("CREATE TABLE public.pocket_sync_schema(schema_name text PRIMARY KEY,schema_version integer NOT NULL)");
  const read=p=>fs.readFileSync(path.resolve(__dirname,p),"utf8");
  await admin.query(read("../../../../sync-service/migrations/004-pocket-project-documents.sql"));
  for(const f of ["../schema.sql","../migration-fixture.sql","policy-schema.sql","completion-schema.sql"])await admin.query(read(f));
  // Three real fixture logins, not SET ROLE on a privileged admin session.
  async function login(name,group){
   const password=crypto.randomBytes(24).toString("hex");
   await admin.query("CREATE ROLE "+name+" LOGIN PASSWORD '"+password+"' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS");
   await admin.query("GRANT "+group+" TO "+name);
   const u=new URL(uri.href);u.username=name;u.password=password;
   const pool=new Pool({connectionString:u.href,max:3,connectionTimeoutMillis:5000,statement_timeout:10000});pools.push(pool);connections[name.replace("fictional_","")]=u.href;return pool;
  }
  const runtime=await login("fictional_runtime","task_stewardship_02_runtime"),owner=await login("fictional_owner","task_stewardship_owner_producer"),observer=await login("fictional_observer","task_stewardship_evidence_producer");
  await checkRole(runtime,"runtime","fictional_runtime");await checkRole(owner,"owner","fictional_owner");await checkRole(observer,"observer","fictional_observer");check();
  phase="privileges";
  for(const q of ["UPDATE "+S+".owner_confirmation SET owner=owner","INSERT INTO "+S+".observer_key(key_id,public_key_pem,allowed_types) VALUES('fake','fake',ARRAY['cutover-review'])","DELETE FROM "+S+".audit","TRUNCATE "+S+".authority"])await assert.rejects(runtime.query(q),e=>e.code==="42501");
  await assert.rejects(owner.query("UPDATE "+S+".task SET state='READY'"),e=>e.code==="42501");
  await assert.rejects(observer.query("UPDATE public.pocket_project_documents SET content='fake'"),e=>e.code==="42501");check();
  phase="manifest";
  const content="Fictional history — preserved\nPOCKET-A eligible\nPOCKET-B terminal\n";
  await admin.query("INSERT INTO public.pocket_project_documents(name,revision,content,updated_at) VALUES('shared.active-work',1,$1,clock_timestamp())",[content]);
  const snapshot={revision:1,content};
  const mapping=["POCKET-A","POCKET-B"].map((task,i)=>{
   const line=i?"POCKET-B terminal":"POCKET-A eligible",start=Buffer.byteLength(content.slice(0,content.indexOf(line))),end=start+Buffer.byteLength(line);
   return {task,oldState:i?"TERMINAL":"ELIGIBLE",evidence:"fictional-history-"+i,quiescent:true,sourceByteStart:start,sourceByteEnd:end,sourceExcerptSha:sha(Buffer.from(line))};
  });
  const manifest={sourceRevision:1,sourceSha:sha(Buffer.from(content)),inventory:mapping.map(x=>x.task),mapping};
  const approval={owner:"owner-a",steward:"steward-a",worker:"worker-a",environment:"fictional",capability:"local-test",deadline:new Date(Date.now()+240000).toISOString(),resources:[{resource:"repo/fictional/work",mode:"write"}],operations:[{verb:"run",resource:"repo/fictional/work"}],dependencies:[],temporaryNamespace:null,protected:[],execution:"worker"};
  const briefs=[{task:"POCKET-A",briefRef:"fictional/brief",briefDigest:hash({approval,task:"POCKET-A"}),scopeHash:hash(approval),approval}];
  const expected=prepareImport(snapshot,manifest,briefs);
  assert.equal(expected.prepared.length,1);assert.equal(expected.history.length,2);assert.equal(expected.blockers.length,0);
  assert.throws(()=>prepareImport(snapshot,{...manifest,mapping:mapping.slice(0,1)},briefs));
  assert.throws(()=>prepareImport(snapshot,{...manifest,sourceSha:"0".repeat(64)},briefs));
  assert.throws(()=>prepareImport(snapshot,{...manifest,mapping:[{...mapping[0],sourceExcerptSha:"0".repeat(64)},mapping[1]]},briefs));check();
  phase="signed-independent-evidence";
  const key=crypto.generateKeyPairSync("ed25519");
  await admin.query("INSERT INTO "+S+".observer_key(key_id,public_key_pem,allowed_types,enabled) VALUES($1,$2,$3,true)",["observer-a",key.publicKey.export({format:"pem",type:"spki"}),["cutover-review"]]);
  const producer=createEvidenceProducer({pool:observer});
  const envelope={keyId:"observer-a",evidenceRef:"fictional-cutover",proofRef:"fictional-observation",observedAt:Date.now(),payload:{type:"cutover-review",sourceRevision:1,sourceSha:expected.sourceSha,mappingHash:expected.mappingHash,projectionHash:expected.projectionHash,epoch:1,archiveProofRef:"fictional-archive-readback",inventoryCount:2}};
  const sign=e=>crypto.sign(null,Buffer.from(hash(e),"hex"),key.privateKey).toString("base64url"),signature=sign(envelope);
  await assert.rejects(producer.record({...envelope,payload:{...envelope.payload,epoch:2}},signature));
  await assert.rejects(producer.record({...envelope,observedAt:Date.now()-120000},signature));
  await producer.record(envelope,signature);await assert.rejects(producer.record(envelope,signature));check();
  phase="legacy-safe-diagnostic";
  await admin.query("GRANT SELECT ON "+S+".cutover_receipt TO task_stewardship_02_runtime");
  const preFence=(await admin.query("SELECT t.tgname,pg_get_triggerdef(t.oid) AS trigger,pg_get_functiondef(t.tgfoid) AS body,pg_get_userbyid(p.proowner) AS owner,t.tgenabled FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND (t.tgrelid='public.pocket_project_documents'::regclass OR t.tgrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='task_stewardship_02')) ORDER BY t.tgrelid::regclass::text,t.tgname")).rows;
  const diag={connections,logins:{runtime:"fictional_runtime",owner:"fictional_owner",observer:"fictional_observer"},expectedFenceDigest:hash(preFence)};
  assert.deepEqual(await legacyDiagnostic(diag),{result:"PASS",mode:"LEGACY",taskAuthority:"INACTIVE"});
  assert.deepEqual(await legacyDiagnostic({...diag,expectedFenceDigest:"0".repeat(64)}),{result:"UNVERIFIED"});
  assert.equal((await admin.query("SELECT content FROM public.pocket_project_documents WHERE name='shared.active-work'")).rows[0].content,content);check();
  phase="atomic-import";
  const args={pool:admin,manifest,reviewedBriefs:briefs,archiveProofRef:envelope.payload.archiveProofRef,reviewEvidenceRef:envelope.evidenceRef,expectedEpoch:1,expectedProjectionHash:expected.projectionHash};
  await assert.rejects(cutover({...args,expectedProjectionHash:"0".repeat(64)}));
  assert.equal((await admin.query("SELECT mode FROM "+S+".authority")).rows[0].mode,"LEGACY");
  await admin.query("CREATE FUNCTION "+S+".fixture_reject_switch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END $$");
  await admin.query("CREATE TRIGGER fixture_reject_switch BEFORE UPDATE ON "+S+".authority FOR EACH ROW EXECUTE FUNCTION "+S+".fixture_reject_switch()");
  await assert.rejects(cutover(args));
  for(const t of ["task","historical_task","legacy_archive","cutover_receipt","brief_policy"])assert.equal((await admin.query("SELECT count(*)::int n FROM "+S+"."+t)).rows[0].n,0);
  await admin.query("DROP TRIGGER fixture_reject_switch ON "+S+".authority");
  // Force an actual legacy writer to queue behind the cutover lock. A stale writer
  // queued after the cutover must see the TASK fence rather than commit.
  const hold=await admin.connect();let receipt;
  try{
   await hold.query("BEGIN");await hold.query("SELECT pg_advisory_xact_lock($1)",[require("../core.js").LOCK]);
   const waitFor=async n=>{const deadline=Date.now()+3000;while(Date.now()<deadline){const q=await hold.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND objid=$1",[require("../core.js").LOCK]);if(q.rows[0].n>=n)return;await new Promise(r=>setTimeout(r,20));}throw Error("LOCK_WAIT_UNVERIFIED");};
   const switching=cutover(args);switching.catch(()=>{});
   await waitFor(1);
   const oldWriter=runtime.query("UPDATE public.pocket_project_documents SET content='racing stale writer' WHERE name='shared.active-work'");oldWriter.catch(()=>{});
   await waitFor(2);await hold.query("COMMIT");
   receipt=await switching;await assert.rejects(oldWriter);
  }finally{await hold.query("ROLLBACK").catch(()=>{});hold.release();}
  assert.deepEqual(await legacyDiagnostic(diag),{result:"UNVERIFIED"});
  assert.equal(receipt.epoch,2);assert.equal(receipt.historyCount,2);assert.equal(receipt.preparedCount,1);
  assert.equal((await admin.query("SELECT content FROM "+S+".legacy_archive")).rows[0].content,content);
  assert.equal((await admin.query("SELECT state FROM "+S+".task")).rows[0].state,"PREPARED");
  await assert.rejects(runtime.query("UPDATE public.pocket_project_documents SET content='forbidden' WHERE name='shared.active-work'"));
  await assert.rejects(cutover(args));check();
  phase="changed-db-preflight";
  // Fixture-only SELECT grant required by the new authority check; no live grant proposed as applied.
  await admin.query("GRANT SELECT ON "+S+".cutover_receipt TO task_stewardship_02_runtime");
  const logins={runtime:"fictional_runtime",owner:"fictional_owner",observer:"fictional_observer"};
  const fenceRows=(await admin.query("SELECT t.tgname,pg_get_triggerdef(t.oid) AS trigger,pg_get_functiondef(t.tgfoid) AS body,pg_get_userbyid(p.proowner) AS owner,t.tgenabled FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND (t.tgrelid='public.pocket_project_documents'::regclass OR t.tgrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='task_stewardship_02')) ORDER BY t.tgrelid::regclass::text,t.tgname")).rows;
  const dbCheck={pools:{runtime,owner,observer},logins,expectedFenceDigest:hash(fenceRows)};
  assert.equal((await checkDatabase(dbCheck)).result,"PASS");
  assert.equal((await checkDatabase({...dbCheck,expectedFenceDigest:"0".repeat(64)})).result,"UNVERIFIED");
  const row=(await admin.query("SELECT * FROM "+S+".cutover_receipt")).rows[0];
  const expectedAuthority={epoch:Number(row.epoch),sourceRevision:Number(row.source_revision),projectionHash:row.projection_hash,receiptRef:row.receipt_ref};
  assert.equal((await checkAuthority(runtime,expectedAuthority)).result,"PASS");
  assert.equal((await checkAuthority(runtime,{...expectedAuthority,epoch:99})).result,"UNVERIFIED");
  await assert.rejects(prepareTaskServer({activationManifest:null}));check();
  phase="real-runtime-http";
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),jwk=pair.publicKey.export({format:"jwk"}),id=crypto.randomBytes(32).toString("base64url");
  const cose=Buffer.concat([Buffer.from([0xa5,0x01,0x02,0x03,0x26,0x20,0x01,0x21,0x58,0x20]),Buffer.from(jwk.x,"base64url"),Buffer.from([0x22,0x58,0x20]),Buffer.from(jwk.y,"base64url")]);
  // Enrol through the actual WebAuthn verifier rather than fixture pre-inserting the credential.
  phase="enrollment-schema";
  await admin.query(read("enrollment-privileges.sql"));
  phase="enrollment-login";
  const enrollment=await login("fictional_enrollment","task_stewardship_enrollment_producer");
  phase="enrollment-privileges";
  await assert.rejects(enrollment.query("UPDATE "+S+".owner_credential SET enabled=false"),e=>e.code==="42501");
  await assert.rejects(owner.query("INSERT INTO "+S+".owner_credential(owner,credential_id,public_key,sign_count,enabled) VALUES('forbidden','forbidden',decode('00','hex'),0,true)"),e=>e.code==="42501");
  phase="real-runtime-http";
  const jose=await import("jose"),rsa=await jose.generateKeyPair("RS256"),pub={...await jose.exportJWK(rsa.publicKey),kid:"fictional-binding",alg:"RS256",use:"sig"};
  const origin="https://fictional.invalid",rpID="fictional.invalid",issuer=origin+"/",audience="fictional-task-binding";
  const sid="a".repeat(43),account="b".repeat(43);let active=true,ownerHttp=null;
  const resolveOwnerSession=createOwnerSessionResolver({syncApplication:{resolveTaskOwnerSession:async s=>active&&s===sid?account:null},ownerAccountId:account,ownerPrincipal:"owner-a"});
  phase="trusted-enrollment";
  const permit={id:crypto.randomUUID(),approved:true,owner:"owner-a",expiresAt:Date.now()+120000};
  await admin.query("INSERT INTO "+S+".owner_enrollment_permit(id,owner,account_digest,expires_at) VALUES($1,$2,$3,$4)",[permit.id,permit.owner,crypto.createHash("sha256").update(account).digest("hex"),new Date(permit.expiresAt)]);
  const enrollInput={pool:enrollment,login:"fictional_enrollment",permit,origin,rpID,resolveOwnerSession,ownerAccountId:account};
  const enroll=createOwnerEnrollment(enrollInput);
  const req={rawHeaders:["Cookie","__Host-pocket-sync-session="+sid]};
  const other={rawHeaders:["Cookie","__Host-pocket-sync-session="+"c".repeat(43)]};
  await assert.rejects(enroll.begin(other));
  const ec=await enroll.begin(req);
  const restarted=createOwnerEnrollment(enrollInput);
  await assert.rejects(restarted.begin(req));
  restarted.close();
  assert.equal((await admin.query("SELECT count(*)::int n FROM "+S+".owner_enrollment_permit WHERE used_at IS NOT NULL")).rows[0].n,1);
  // Minimal CBOR none attestation with UV/UP/AT bits and generated P-256 credential.
  const idBytes=Buffer.from(id,"base64url"),length=Buffer.alloc(2);length.writeUInt16BE(idBytes.length);
  const authData=Buffer.concat([crypto.createHash("sha256").update(rpID).digest(),Buffer.from([0x45]),Buffer.alloc(4),Buffer.alloc(16),length,idBytes,cose]);
  const str=s=>{const b=Buffer.from(s);assert(b.length<24);return Buffer.concat([Buffer.from([0x60+b.length]),b]);};
  const bytes=b=>{assert(b.length<=255);return Buffer.concat([Buffer.from([0x58,b.length]),b]);};
  const att=Buffer.concat([Buffer.from([0xa3]),str("fmt"),str("none"),str("attStmt"),Buffer.from([0xa0]),str("authData"),bytes(authData)]);
  const response={id,rawId:id,type:"public-key",response:{clientDataJSON:Buffer.from(JSON.stringify({type:"webauthn.create",challenge:ec.options.challenge,origin,crossOrigin:false})).toString("base64url"),attestationObject:att.toString("base64url"),transports:["internal"]},clientExtensionResults:{}};
  await assert.rejects(enroll.finish(other,ec.id,response));
  assert.deepEqual(await enroll.finish(req,ec.id,response),{result:"ENROLLED"});
  await assert.rejects(enroll.finish(req,ec.id,response));
  assert.equal((await admin.query("SELECT credential_id FROM "+S+".owner_credential WHERE owner='owner-a'")).rows[0].credential_id,id);
  enroll.close();check();
  server=http.createServer(async(req,res)=>{
   try{if(req.url==="/jwks"){res.setHeader("Content-Type","application/json");res.end(JSON.stringify({keys:[pub]}));return;}
    if(ownerHttp?.matches(req))return await ownerHttp.handle(req,res);
    if(rt?.matches(req))return await rt.handle(req,res);
    res.statusCode=404;res.end();
   }catch{if(!res.headersSent){res.statusCode=500;res.end();}else res.destroy();}
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const base="http://127.0.0.1:"+server.address().port;
  const config={issuer,audience,jwksUrl:base+"/jwks",resourceUrl:base+"/project-docs/mcp",resourceMetadataUrl:base+"/.well-known/oauth-protected-resource/project-docs/mcp",mcpRoot:"/project-docs/mcp",readScope:"fictional.docs.read",writeScope:"fictional.docs.write"};
  for(const [subject,client,principal,role] of [["fictional-steward","fictional-steward-client","steward-a","steward"],["fictional-worker","fictional-worker-client","worker-a","worker"],["fictional-owner","fictional-owner-client","owner-a","owner"]])
   await admin.query("INSERT INTO "+S+".identity_policy(issuer,subject,client_id,audience,resource_url,principal,role,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,true)",[issuer,subject,client,audience,config.resourceUrl,principal,role]);
  rt=await createTaskRuntime({config,connections,logins,ownerBrowser:{origin,rpID,resolveOwnerSession}});
  const reviewed={ref:briefs[0].briefRef,digest:briefs[0].briefDigest,brief:{approval,task:"POCKET-A"}};
  assert.throws(()=>createReviewedBriefResolver([{...reviewed,digest:"0".repeat(64)}]));
  assert.throws(()=>createReviewedBriefResolver([reviewed,reviewed]));
  const resolveReviewedBrief=createReviewedBriefResolver([reviewed]);
  assert.equal(await resolveReviewedBrief(reviewed.ref,"0".repeat(64)),null);
  const retrieved=await resolveReviewedBrief(reviewed.ref,reviewed.digest);retrieved.task="changed";
  assert.equal((await resolveReviewedBrief(reviewed.ref,reviewed.digest)).task,"POCKET-A");
  ownerHttp=createOwnerHttp({origin,resolveOwnerSession,ceremony:rt.ownerCeremony,resolveReviewedBrief});
  const scope="pocket.task-stewardship.read pocket.task-stewardship.write";
  const token=(subject,client,sc=scope)=>new jose.SignJWT({scope:sc,client_id:client,azp:client,gty:"authorization_code"}).setProtectedHeader({alg:"RS256",kid:pub.kid}).setIssuer(issuer).setAudience(audience).setSubject(subject).setIssuedAt().setExpirationTime("4m").sign(rsa.privateKey);
  const steward=await token("fictional-steward","fictional-steward-client"),worker=await token("fictional-worker","fictional-worker-client"),mixed=await token("fictional-worker","fictional-worker-client",scope+" "+config.writeScope),spoof=await token("fictional-worker","fictional-steward-client"),ownerToken=await token("fictional-owner","fictional-owner-client");
  const clientCheck=createClientCheck({config,registrations:[{role:"steward",clientId:"fictional-steward-client",subject:"fictional-steward",delegatedOnly:true,machineDisabled:true},{role:"worker",clientId:"fictional-worker-client",subject:"fictional-worker",delegatedOnly:true,machineDisabled:true}]});
  assert.equal((await clientCheck(steward)).result,"PASS");assert.equal((await clientCheck(worker)).result,"PASS");
  for(const tok of [mixed,spoof,ownerToken])assert.equal((await clientCheck(tok)).result,"DENY");
  const rpc=async(tok,method,params)=>{
   const r=await fetch(config.resourceUrl,{method:"POST",headers:{Authorization:"Bearer "+tok,"Content-Type":"application/json",Accept:"application/json, text/event-stream","MCP-Protocol-Version":"2025-06-18"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),signal:AbortSignal.timeout(5000)});
   if(r.status!==200){await r.text();return {status:r.status};}
   const raw=await r.text(),m=r.headers.get("content-type")?.includes("text/event-stream")?raw.split(/\r?\n/).filter(s=>s.startsWith("data:")).map(s=>JSON.parse(s.slice(5).trim())).find(x=>x.id===1):JSON.parse(raw);
   assert(m&&m.id===1);return {status:r.status,result:m.result,error:m.error};
  };
  const names=async tok=>(await rpc(tok,"tools/list",{})).result.tools.map(x=>x.name);
  assert((await names(steward)).includes("task_transition"));assert(!(await names(worker)).includes("update_project_document"));assert((await names(worker)).includes("worker_transition"));
  for(const tok of [mixed,spoof,ownerToken])assert.equal((await rpc(tok,"tools/list",{})).status,401);check();
  phase="actual-owner-transition-withdrawal";
  const cookie="__Host-pocket-sync-session="+sid;
  const headers={Cookie:cookie,Origin:origin,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json"};
  const post=(p,x,h=headers)=>fetch(base+p,{method:"POST",headers:h,body:JSON.stringify(x),signal:AbortSignal.timeout(5000)});
  assert.equal((await fetch(base+"/task-owner")).status,403);
  assert.equal((await post("/task-owner/begin",{task:"POCKET-A",action:"approve"},{...headers,Origin:"https://other.invalid"})).status,403);
  assert.equal((await post("/task-owner/begin",{task:"POCKET-A",action:"approve"},{...headers,Cookie:cookie+"; "+cookie})).status,403);
  async function begin(action){const r=await post("/task-owner/begin",{task:"POCKET-A",action});assert.equal(r.status,200);const c=await r.json();assert.equal(hash(c.brief),briefs[0].briefDigest);return c;}
  function assertion(c,count){
   const cd=Buffer.from(JSON.stringify({type:"webauthn.get",challenge:c.options.challenge,origin,crossOrigin:false}));
   const counter=Buffer.alloc(4);counter.writeUInt32BE(count);
   const auth=Buffer.concat([crypto.createHash("sha256").update(rpID).digest(),Buffer.from([0x05]),counter]);
   const signed=Buffer.concat([auth,crypto.createHash("sha256").update(cd).digest()]);
   return {id,rawId:id,type:"public-key",response:{clientDataJSON:cd.toString("base64url"),authenticatorData:auth.toString("base64url"),signature:crypto.sign("sha256",signed,pair.privateKey).toString("base64url"),userHandle:null},clientExtensionResults:{}};
  }
  const c=await begin("approve"),proof=assertion(c,1);
  active=false;assert.equal((await post("/task-owner/finish",{id:c.id,response:proof})).status,403);active=true;
  assert.equal((await post("/task-owner/finish",{id:c.id,response:proof})).status,200);
  assert.equal((await admin.query("SELECT state FROM "+S+".task WHERE id='POCKET-A'")).rows[0].state,"READY");
  assert.equal((await post("/task-owner/finish",{id:c.id,response:proof})).status,409);
  const wd=await begin("withdraw");
  // Queue the genuine owner HTTP withdrawal first, then the steward claim. The withdrawal receipt must serialize before the claim even if the state transition is pending.
  const race=await admin.connect();let withdrawResponse,claimResponse;
  try{
   await race.query("BEGIN");await race.query("SELECT pg_advisory_xact_lock($1)",[require("../core.js").LOCK]);
   const rev=Number((await race.query("SELECT revision FROM "+S+".task WHERE id='POCKET-A'")).rows[0].revision);
   const waitFor=async n=>{const deadline=Date.now()+3000;while(Date.now()<deadline){const q=await race.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND objid=$1",[require("../core.js").LOCK]);if(q.rows[0].n>=n)return;await new Promise(r=>setTimeout(r,20));}throw Error("LOCK_WAIT_UNVERIFIED");};
   const withdrawal=post("/task-owner/finish",{id:wd.id,response:assertion(wd,2)});withdrawal.catch(()=>{});
   await waitFor(1);
   const claiming=rpc(steward,"tools/call",{name:"task_transition",arguments:{task:"POCKET-A",operation:crypto.randomUUID(),action:"claim",revision:rev}});claiming.catch(()=>{});
   await waitFor(2);await race.query("COMMIT");
   withdrawResponse=await withdrawal;claimResponse=await claiming;
  }finally{await race.query("ROLLBACK").catch(()=>{});race.release();}
  assert.equal(withdrawResponse.status,200);
  assert(claimResponse.status!==200||claimResponse.error||claimResponse.result?.isError===true,"RACING_CLAIM_ACCEPTED");
  assert.equal((await admin.query("SELECT count(*)::int n FROM "+S+".reservation")).rows[0].n,0);
  const final=(await admin.query("SELECT state,approved FROM "+S+".task WHERE id='POCKET-A'")).rows[0];assert.deepEqual(final,{state:"HOLD",approved:false});
  assert.equal((await admin.query("SELECT count(*)::int n FROM "+S+".consent_withdrawal")).rows[0].n,1);
  await assert.rejects(runtime.query("UPDATE public.pocket_project_documents SET content='forbidden' WHERE name='shared.active-work'"));check();
  phase="provider-adapter-negative-and-signed-fictional";
  // Fixed-provider adapter is tested with local fabricated responses, not real GitHub credentials or effects.
  await admin.query("UPDATE "+S+".observer_key SET allowed_types=ARRAY['cutover-review','actual-start'] WHERE key_id='observer-a'");
  const binding={repo:"fictional/repo",run:123,job:456,attempt:1,head:"a".repeat(40),providerActor:"fictional-actor",jobName:"fictional-job",type:"actual-start",task:"POCKET-A",generation:1,claim:crypto.randomUUID(),invocation:crypto.randomUUID(),scopeHash:briefs[0].scopeHash,actor:"worker-a"};
  let mismatch=true;const realFetch=globalThis.fetch;
  try{
   globalThis.fetch=async url=>{
    assert(url.startsWith("https://api.github.com/repos/fictional/repo/actions/"));
    return new Response(JSON.stringify(url.endsWith("/runs/123")?{id:123,run_attempt:1,head_sha:binding.head,repository:{full_name:binding.repo},actor:{login:binding.providerActor},triggering_actor:{login:binding.providerActor}}:{id:mismatch?999:456,run_id:123,run_attempt:1,head_sha:binding.head,name:binding.jobName,status:"in_progress",started_at:new Date().toISOString()}),{status:200});
   };
   const adapter=createGitHubObserver({binding,readToken:"fictional-not-a-real-token",privateKey:key.privateKey.export({format:"pem",type:"pkcs8"}),keyId:"observer-a",producer});
   await assert.rejects(adapter.observe());mismatch=false;const observed=await adapter.observe();assert(observed.evidenceRef.startsWith("github/"));
   await assert.rejects(adapter.observe()); // proofRef uniqueness prevents repeated minting.
  }finally{globalThis.fetch=realFetch;}
  check();
  phase="provider-terminal-facts";
  // Deliberately verify the adapter's refusal to mint whole-worker/cleanup truth;
  // these are fabricated HTTP responses, not provider qualification.
  const originalFetch=globalThis.fetch;let extra=false;
  try{
   const b={repo:"fictional/repo",run:12,attempt:1,head:"b".repeat(40),actor:"fictional",jobs:[{id:13,name:"fixture-job",cleanupSteps:["independent cleanup"]}]};
   const run={id:12,run_attempt:1,head_sha:b.head,repository:{full_name:b.repo},actor:{login:b.actor},triggering_actor:{login:b.actor},status:"completed",conclusion:"success",updated_at:new Date().toISOString()};
   const job={id:13,run_id:12,run_attempt:1,head_sha:b.head,name:"fixture-job",status:"completed",conclusion:"success",completed_at:new Date().toISOString(),steps:[{name:"independent cleanup",status:"completed",conclusion:"success"}]};
   globalThis.fetch=async url=>new Response(JSON.stringify(url.includes("/jobs?")?{total_count:extra?2:1,jobs:extra?[job,{...job,id:14}]:[job]}:run),{status:200});
   const terminal=createGitHubTerminalObserver({binding:b,readToken:"fictional"});
   assert.deepEqual(await terminal.observe(),{result:"TERMINAL_JOB_SET",wholeWorker:"UNVERIFIED",externalCleanup:"UNVERIFIED"});
   extra=true;assert.equal((await terminal.observe()).result,"UNVERIFIED");
  }finally{globalThis.fetch=originalFetch;}
  check();console.log("TASK_STEWARDSHIP_ACTIVATION_PREPARATION_WITNESS=PASS checks="+checks);
 }finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}if(rt)await rt.close();await Promise.allSettled(pools.map(p=>p.end()));await admin.end();}
})().catch(e=>{console.error("TASK_STEWARDSHIP_ACTIVATION_PREPARATION_WITNESS=FAIL",JSON.stringify({phase,checks,code:typeof e.code==="string"&&/^[A-Z0-9_]{1,50}$/.test(e.code)?e.code:"unclassified",sqlPosition:typeof e.position==="string"&&/^[1-9][0-9]{0,7}$/.test(e.position)?Number(e.position):null}));process.exitCode=1;});
