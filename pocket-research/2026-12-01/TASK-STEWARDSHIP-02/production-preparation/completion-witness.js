"use strict";
// One focused fictional witness. Requires the SAME separately authorised fresh loopback PG18 runner.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),{Pool}=require("pg");
const {hash,S}=require("../core.js"),{sha}=require("../migration.js");
const {prepareImport}=require("./import-plan.js"),{cutover}=require("./cutover.js"),{createEvidenceProducer}=require("./evidence.js"),{checkRole}=require("./database.js"),{createOwnerConfirmation}=require("./owner-confirmation.js");
let phase="preflight",checks=0;
const check=()=>checks++;
(async()=>{
 const uri=new URL(process.env.STEWARDSHIP_FIXTURE_DATABASE_URL||"invalid:");
 assert.equal(uri.protocol,"postgresql:");assert.equal(uri.hostname,"127.0.0.1");assert.equal(uri.username,"fixture");assert.equal(uri.pathname,"/task_stewardship_fixture");assert.equal(uri.search,"");assert.equal(uri.hash,"");
 for(const k of Object.keys(process.env))assert(!/^POCKET_PROJECT_DOCS_|^POCKET_SYNC_DATABASE_URL$|^DATABASE_URL$|^RENDER_/.test(k),"PROTECTED_ENV");
 const admin=new Pool({connectionString:uri.href,max:4,connectionTimeoutMillis:5000,statement_timeout:10000}),pools=[];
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
   const pool=new Pool({connectionString:u.href,max:3,connectionTimeoutMillis:5000,statement_timeout:10000});pools.push(pool);return pool;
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
  phase="atomic-import";
  const args={pool:admin,manifest,reviewedBriefs:briefs,archiveProofRef:envelope.payload.archiveProofRef,reviewEvidenceRef:envelope.evidenceRef,expectedEpoch:1,expectedProjectionHash:expected.projectionHash};
  await assert.rejects(cutover({...args,expectedProjectionHash:"0".repeat(64)}));
  assert.equal((await admin.query("SELECT mode FROM "+S+".authority")).rows[0].mode,"LEGACY");
  await admin.query("CREATE FUNCTION "+S+".fixture_reject_switch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END $$");
  await admin.query("CREATE TRIGGER fixture_reject_switch BEFORE UPDATE ON "+S+".authority FOR EACH ROW EXECUTE FUNCTION "+S+".fixture_reject_switch()");
  await assert.rejects(cutover(args));
  for(const t of ["task","historical_task","legacy_archive","cutover_receipt","brief_policy"])assert.equal((await admin.query("SELECT count(*)::int n FROM "+S+"."+t)).rows[0].n,0);
  await admin.query("DROP TRIGGER fixture_reject_switch ON "+S+".authority");
  const receipt=await cutover(args);assert.equal(receipt.epoch,2);assert.equal(receipt.historyCount,2);assert.equal(receipt.preparedCount,1);
  assert.equal((await admin.query("SELECT content FROM "+S+".legacy_archive")).rows[0].content,content);
  assert.equal((await admin.query("SELECT state FROM "+S+".task")).rows[0].state,"PREPARED");
  await assert.rejects(runtime.query("UPDATE public.pocket_project_documents SET content='forbidden' WHERE name='shared.active-work'"));
  await assert.rejects(cutover(args));check();
  phase="passkey-ceremony";
  // Actual library verification of a locally generated fictional P-256 assertion; no actual user credential.
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),jwk=pair.publicKey.export({format:"jwk"}),id=crypto.randomBytes(32).toString("base64url");
  // COSE EC2/ES256 map {1:2,3:-7,-1:1,-2:x,-3:y}, each coordinate exactly 32 bytes.
  const cose=Buffer.concat([Buffer.from([0xa5,0x01,0x02,0x03,0x26,0x20,0x01,0x21,0x58,0x20]),Buffer.from(jwk.x,"base64url"),Buffer.from([0x22,0x58,0x20]),Buffer.from(jwk.y,"base64url")]);
  await admin.query("INSERT INTO "+S+".owner_credential(owner,credential_id,public_key,sign_count,enabled) VALUES($1,$2,$3,0,true)",["owner-a",id,cose]);
  const session=Object.freeze({}),origin="https://fictional.invalid",rpID="fictional.invalid";let observed=null;
  const ceremony=createOwnerConfirmation({pool:owner,origin,rpID,resolveOwnerSession:s=>s===session?"owner-a":null,approveOwner:p=>{observed=p;return {proofRef:p.proofRef};},withdrawOwner:()=>{throw Error("not exercised in this witness");}});
  await assert.rejects(ceremony.begin({},"POCKET-A"));
  const c=await ceremony.begin(session,"POCKET-A");
  const cd=Buffer.from(JSON.stringify({type:"webauthn.get",challenge:c.options.challenge,origin,crossOrigin:false}));
  const auth=Buffer.concat([crypto.createHash("sha256").update(rpID).digest(),Buffer.from([0x05,0,0,0,1])]);
  const signed=Buffer.concat([auth,crypto.createHash("sha256").update(cd).digest()]);
  const assertion={id,rawId:id,type:"public-key",response:{clientDataJSON:cd.toString("base64url"),authenticatorData:auth.toString("base64url"),signature:crypto.sign("sha256",signed,pair.privateKey).toString("base64url"),userHandle:null},clientExtensionResults:{}};
  await assert.rejects(ceremony.finish({},c.id,assertion));
  await ceremony.finish(session,c.id,assertion);assert.equal(observed.task,"POCKET-A");assert.equal(observed.scopeHash,briefs[0].scopeHash);
  assert.equal((await admin.query("SELECT count(*)::int n FROM "+S+".owner_confirmation")).rows[0].n,1);await assert.rejects(ceremony.finish(session,c.id,assertion));check();
  console.log("TASK_STEWARDSHIP_PRODUCTION_FOCUSED_WITNESS=PASS checks="+checks);
 }finally{await Promise.allSettled(pools.map(p=>p.end()));await admin.end();}
})().catch(e=>{console.error("TASK_STEWARDSHIP_PRODUCTION_FOCUSED_WITNESS=FAIL",JSON.stringify({phase,checks,code:typeof e.code==="string"&&/^[A-Z0-9_]{1,50}$/.test(e.code)?e.code:"unclassified"}));process.exitCode=1;});
