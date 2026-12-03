"use strict";
const fs=require("node:fs"), path=require("node:path"), http=require("node:http"),
  C=require("node:crypto"), assert=require("node:assert/strict");
const {Pool}=require("pg");
const {createPostgresStore}=require("../sync-service/pocket-sync-postgres-store");
const {createObjectHeadPostgresStore}=require("../sync-service/pocket-sync-object-head-postgres-store");
const {verifyPocketSyncSchema}=require("../sync-service/pocket-sync-postgres-schema");
const {createServiceCore,COLLECTIONS}=require("../sync-service/pocket-sync-service-core");
const {createHttpAdapter}=require("../sync-service/pocket-sync-http-adapter");
const {createWebAuthnVerifier}=require("../sync-service/pocket-sync-webauthn-verifier");
const {createRecoveryProofVerifier}=require("../sync-service/pocket-sync-recovery-proof-verifier");
const origin="https://pocket-we01-fictional-recovery.onrender.com", host=new URL(origin).hostname;
const root="/pocket-sync/v1", web=path.resolve(__dirname,"..");
const env=process.env, end=Date.parse(env.POCKET_REHEARSAL_END), owner=env.POCKET_REHEARSAL_OWNER, policyId=env.POCKET_REHEARSAL_POLICY;
const id=()=>C.randomBytes(32).toString("base64url");
const isToken=(v)=>typeof v==="string"&&/^[a-zA-Z0-9_-]{43}$/.test(v)&&Buffer.from(v,"base64url").toString("base64url")===v;
assert(isToken(owner)&&isToken(policyId)&&isToken(env.POCKET_REHEARSAL_TOKEN));
assert(end>Date.now()&&end-Date.now()<=7200000&&env.RENDER_EXTERNAL_URL===origin && !("DATABASE_URL" in env));
const token="Basic "+Buffer.from("pocket:"+env.POCKET_REHEARSAL_TOKEN).toString("base64");
const digest=(v)=>C.createHash("sha256").update(v).digest(), expected=digest(token);
const data=env.POCKET_FIXTURE_DIR, port=Number(env.POCKET_FIXTURE_PORT);
assert(/^\/tmp\/pocket-host-fixture\.[A-Za-z0-9]+\/data$/.test(data));
assert(Number.isSafeInteger(port)&&port>1024&&port<=65535);
const pool=new Pool({host:"127.0.0.1",port,user:"pocket_fixture",database:"postgres",max:6,
  password:fs.readFileSync(path.join(data,"../db-password"),"utf8").trim(),connectionTimeoutMillis:4000});
const store=createPostgresStore({pool}), objectHeadStore=createObjectHeadPostgresStore({pool});
const credentialVerifier=createWebAuthnVerifier(), recoveryProofVerifier=createRecoveryProofVerifier();
const webAuthnVerifier=credentialVerifier;
const policy={schema:"pocket.working-edition.fictional-owner.v1",policyId,expiresAt:new Date(end).toISOString(),hostedOwnerAccountId:owner};
const scripts=['/js/pocket-starling-shadow.js', '/js/pocket-starling-sequence-shadow.js', '/js/pocket-starling-placement-shadow.js', '/js/pocket-starling-bridge-shadow.js', '/js/pocket-starling-root-shadow.js', '/js/pocket-starling-object-seal-shadow.js', '/js/pocket-starling-semantic-authority-shadow.js', '/js/pocket-starling-crypto-shadow.js', '/js/pocket-starling-storage-shadow.js', '/js/pocket-starling-head-shadow.js', '/js/pocket-starling-publication-shadow.js', '/js/pocket-starling-remote-open-shadow.js', '/js/pocket-starling-materialize-shadow.js', '/js/pocket-starling-logical-edit-shadow.js', '/js/pocket-starling-remote-edit-shadow.js', '/js/pocket-starling-durable-publication.js', '/js/pocket-starling-owner-state.js', '/js/pocket-starling-owner-bootstrap.js', '/js/pocket-starling-owner-successor.js', '/js/pocket-starling-real-truth-admission.js', '/js/pocket-starling-save-diagnostic.js'];
const serviceRootAssets = new Set(["/js/pocket-starling-owner-bootstrap.js","/js/pocket-starling-owner-successor.js","/js/pocket-starling-real-truth-admission.js"]);
const tags = ['/js/pocket-sync-additional-device.js','/js/pocket-sync-emergency-recovery.js',
  '/js/pocket-sync-local-integration.js', ...scripts, '/js/pocket-sync-production-bootstrap.js']
  .map(url=>'<script src="'+url+'"'+(url.includes('local-integration')
       ? ' data-service-root="'+root+'" data-local-backup-recovery="true"'
       : serviceRootAssets.has(url) ? ' data-service-root="'+root+'"' : '')+'></script>').join('');
const index=fs.readFileSync(path.join(web,"index.html"),"utf8").replace("<html","<html data-pocket-fictional-recovery=\"true\"")
  .replace("</body>",tags+"</body>");
const mime={".js":"application/javascript",".css":"text/css",".html":"text/html",".json":"application/json",".svg":"image/svg+xml"};

let adapter, server, backupSetup=null, locked=false, traffic=0, hits=0;
const allowed=new Set(["/index.html","/pe-editor.html","/manifest.json","/sw.js",...fs.readdirSync(web)
  .filter(f=>/^[a-z0-9-]+\.css$/.test(f)).map(f=>"/"+f)]);
function configure(binding){
  const core=createServiceCore({store,objectHeadStore,webAuthnVerifier,recoveryProofVerifier,randomBytes:C.randomBytes,
    now:Date.now,trustedOrigin:origin,rpId:host,rpName:"Fictional Pocket rehearsal",credentialAlgorithms:[-7,-257],
    ceremonyLifetimeMs:300000,sessionLifetimeMs:900000,workingEditionPolicy:policy,
    ...(binding ? {hostedBackupRecovery:binding} : {})});
  adapter=createHttpAdapter({core,trustedOrigin:origin,serviceRoot:root});
}
function send(res,status,body="",type="text/plain"){
  traffic+=Buffer.byteLength(body);
  res.writeHead(status,{"content-type":type,"cache-control":"no-store","x-content-type-options":"nosniff",
    "referrer-policy":"no-referrer","x-robots-tag":"noindex, nofollow"});
  res.end(body);
}
async function setup(url,body,session){
  const user=await store.transact("readonly",async tx=>{
    const active=await tx.get(COLLECTIONS.sessions,session);
    if(active?.accountId!==owner||active.status!=="active"||Date.parse(active.expiresAt)<=Date.now())return null;
    const account=await tx.get(COLLECTIONS.accounts,owner);
    if(!account?.syncedPocketId||account.credentialIds.length!==1||account.credentialIds[0]!==active.credentialId)return null;
    const pocket=await tx.get(COLLECTIONS.pockets,account.syncedPocketId);
    if(pocket?.workingEdition?.stage!=="active")return null;
    return {accountId:owner,syncedPocketId:account.syncedPocketId,lostCredentialId:active.credentialId};
  });
  if(!user||locked)throw Error("setup refused");
  if(url==="/fixture/backup/start"){
    if(backupSetup||Object.keys(body).length)throw Error("setup already attempted");
    const options={rp:{id:host,name:"Fictional Pocket rehearsal"},user:{id:id(),name:"Backup",displayName:"Fictional backup"},
      challenge:id(),pubKeyCredParams:[{type:"public-key",alg:-7}],excludeCredentials:[{id:user.lostCredentialId,type:"public-key"}],
      authenticatorSelection:{residentKey:"required",userVerification:"required"},attestation:"none",timeout:90000};
    backupSetup={options,user,expiresAt:Date.now()+90000};
    return options;
  }
  if(url!=="/fixture/backup/finish"||!backupSetup||Date.now()>backupSetup.expiresAt
      ||JSON.stringify(user)!==JSON.stringify(backupSetup.user)||Object.keys(body).length!==1)throw Error("setup refused");
  locked=true;
  const options=backupSetup.options;
  const proof=await webAuthnVerifier.verifyRegistration({trustedOrigin:origin,rpId:host,challenge:options.challenge,
    publicKeyCreationOptions:options,credential:body.credential});
  if(proof.credentialId===user.lostCredentialId)throw Error("non-independent backup");
  await store.transact("readwrite",async tx=>{
    const a=await tx.getForUpdate(COLLECTIONS.accounts,owner);
    if(a?.syncedPocketId!==user.syncedPocketId||a.credentialIds.length!==1||a.credentialIds[0]!==user.lostCredentialId)throw Error("scope moved");
    await tx.insert(COLLECTIONS.credentials,proof.credentialId,{...proof,kind:"pocket.sync.service-credential",
      schemaVersion:1,storeVersion:1,accountId:owner,credentialVersion:1,status:"active",createdAt:new Date().toISOString()});
  });
  configure({...user,backupCredentialId:proof.credentialId});
  return {ok:true,...user};
}
async function serve(req,res){
  if(req.url==="/healthz"&&req.method==="GET")return send(res,Date.now()<end?200:410,"Fictional rehearsal");
  if(Date.now()>=end||traffic>20000000||hits>1200)return send(res,410);
  if(req.headers.host!==host||req.headers["x-forwarded-proto"]!=="https")return send(res,403);
  if(!C.timingSafeEqual(digest(req.headers.authorization||""),expected)){
    res.writeHead(401,{"www-authenticate":'Basic realm="Fictional Pocket rehearsal"', "cache-control":"no-store"});res.end();return;
  }
  hits++;
  try{
    if(req.method==="GET"){
      if(req.url==="/"||req.url==="/index.html")return send(res,200,index,"text/html; charset=utf-8");
      if(allowed.has(req.url)||/^\/js\/(?:[a-z-]+\/)*[a-z0-9-]+\.js$/.test(req.url)){
        const f=path.resolve(web,"."+req.url);
        if(f.startsWith(web+"/")&&fs.existsSync(f)&&fs.statSync(f).isFile())return send(res,200,fs.readFileSync(f),mime[path.extname(f)]);
      }
      return send(res,404);
    }
    if(req.method!=="POST"||req.headers.origin!==origin)return send(res,403);
    const chunks=[];let sum=0;for await(const chunk of req){sum+=chunk.length;if(sum>300000)return send(res,413);chunks.push(chunk);}
    const body=Buffer.concat(chunks);
    if(req.url==="/fixture/backup/start"||req.url==="/fixture/backup/finish"){
      const cookie=String(req.headers.cookie||"").split(/; */).find(x=>x.startsWith("__Host-pocket-sync-session="));
      const session=cookie?.slice("__Host-pocket-sync-session=".length);if(!isToken(session))return send(res,403);
      return send(res,200,JSON.stringify(await setup(req.url,JSON.parse(body),session)),"application/json");
    }
    if(!req.url.startsWith(root+"/"))return send(res,404);
    const headers={...req.headers};delete headers.authorization;
    const out=await adapter.handle(new Request(origin+req.url,{method:"POST",headers,body}));
    const h={};for(const [k,v] of out.headers)if(k!=="set-cookie")h[k]=v;
    const cookies=out.headers.getSetCookie();if(cookies.length)h["set-cookie"]=cookies;
    const bytes=Buffer.from(await out.arrayBuffer());traffic+=bytes.length;
    res.writeHead(out.status,{...h,"cache-control":"no-store","x-robots-tag":"noindex, nofollow"});
    res.end(bytes);
  }catch(e){if(!res.headersSent)send(res,403);else res.end();}
}
async function main(){
  const v=(await pool.query("SELECT inet_server_addr() = inet '127.0.0.1' AS loopback,current_setting('data_directory') dir,current_database() db")).rows[0];
  assert(v.loopback&&v.dir===data&&v.db==="postgres");
  const names=["001-pocket-sync-store.sql","002-pocket-sync-object-head-store.sql","003-pocket-sync-persistence-authority.sql"];
  for(const file of names)await pool.query(fs.readFileSync(path.join(web,"sync-service/migrations",file),"utf8"));
  await verifyPocketSyncSchema(pool);
  configure(null);
  const publicPort=Number(env.PORT);
  if(!Number.isInteger(publicPort)||publicPort<1024||publicPort>65535)throw Error("invalid web port");
  server=http.createServer({requestTimeout:20000,headersTimeout:10000},serve);
  server.listen(publicPort,"0.0.0.0",()=>console.log("Fictional Pocket gate ready"));
  setTimeout(()=>{server.closeAllConnections();server.close(()=>pool.end().then(()=>process.exit(0)));},end-Date.now()).unref();
}
main().catch(()=>{console.error("Fictional Pocket preflight refused");process.exit(1);});
