"use strict";
// One bounded witness, separately approved before execution. Use a fresh disposable loopback PG18.
const assert=require("node:assert/strict"),fs=require("node:fs"),{randomUUID}=require("node:crypto"),{Pool}=require("pg");
const {makeService,approval,hash,LOCK,S}=require("./core.js");
const {createProjectDocumentsTokenVerifier}=require("../../../sync-service/pocket-project-documents-auth.js");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const uri=new URL(process.env.STEWARDSHIP_FIXTURE_DATABASE_URL||"invalid:");
  assert.equal(uri.protocol,"postgresql:");assert.equal(uri.hostname,"127.0.0.1");
  assert.equal(uri.pathname,"/task_stewardship_fixture");assert.equal(uri.username,"fixture");
  assert.equal(uri.search,"");assert.equal(uri.hash,"");
  for(const k of Object.keys(process.env))assert(!/^POCKET_PROJECT_DOCS_|^POCKET_SYNC_DATABASE_URL$|^DATABASE_URL$|^RENDER_/.test(k),"PROTECTED_ENV");
  const pools=[0,1,2].map(()=>new Pool({connectionString:uri.href,max:1,connectionTimeoutMillis:5000,query_timeout:15000}));
  let passed=0;
  try{
    const p=pools[2],pre=(await p.query("SELECT current_database() db,current_user usr,host(inet_server_addr()) addr,current_setting('server_version_num') version")).rows[0];
    assert.equal(pre.db,"task_stewardship_fixture");assert.equal(pre.usr,"fixture");assert.equal(pre.addr,"127.0.0.1");assert(/^18[0-9]{4}$/.test(pre.version));
    assert.equal((await p.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")).rows[0].n,0);
    await p.query(fs.readFileSync(__dirname+"/schema.sql","utf8"));
    // Fictional, ephemeral signing material generated only inside this separately approved test.
    const jose=await import("jose"),key=await jose.generateKeyPair("RS256"),issuer="https://fictional.invalid/",audience="fixture-task-stewardship",resourceUrl="https://fictional.invalid/task";
    const config={issuer,audience,resourceUrl,jwksUrl:"https://fictional.invalid/.well-known/jwks.json"};const subjects=new WeakMap();
    const verifier=createProjectDocumentsTokenVerifier({config,verifyJwt:async(token)=>(await jose.jwtVerify(token,key.publicKey,{issuer,audience,algorithms:["RS256"]})).payload,verifiedSubjectObserver:(auth,verified)=>subjects.set(auth,verified)});
    const identities=new Map([["owner-a","owner"],["steward-a","steward"],["worker-a","worker"],["worker-b","worker"],["steward-b","steward"]]);
    const authenticate=async token=>{
      const auth=await verifier.verifyAccessToken(token),v=subjects.get(auth);
      if(!v||v.issuer!==issuer||v.audience!==audience||!identities.has(v.subject)||!auth.scopes.includes("fixture-task"))throw Error("AUTH");
      return {principal:v.subject,role:identities.get(v.subject),expiresAt:auth.expiresAt*1000};
    };
    const tokens={};for(const subject of identities.keys())tokens[subject]=await new jose.SignJWT({scope:"fixture-task"}).setProtectedHeader({alg:"RS256"}).setIssuer(issuer).setAudience(audience).setSubject(subject).setExpirationTime("5m").sign(key.privateKey);
    const [a,b]=pools.slice(0,2).map(pool=>makeService({pool,authenticate}));
    const deadline=new Date(Date.now()+180000).toISOString(),protectedResource="provider/fictional/protected";
    function scope(resources,extra={}){
      return {owner:"owner-a",steward:"steward-a",worker:"worker-a",environment:"fictional",capability:"local-test",deadline,resources,operations:[{verb:"run",resource:resources.find(r=>r.mode==="write").resource}],dependencies:[],temporaryNamespace:null,protected:[protectedResource],...extra};
    }
    async function seed(id,sc,approved=true){
      approval(sc);await p.query("INSERT INTO "+S+".task(id,approval,scope_hash,approved) VALUES($1,$2,$3,$4)",[id,sc,hash(sc),approved]);
    }
    const rw=(resource,mode="write")=>({resource,mode}),op=(action,task,extra={})=>({task,action,operation:randomUUID(),...extra});
    const steward=tokens["steward-a"],worker=tokens["worker-a"],owner=tokens["owner-a"];
    const mut=(service,actor,x)=>service.mutate(actor,x);
    const claim=(service,task,revision=1)=>mut(service,steward,op("claim",task,{revision}));
    const deny=async(p,code)=>{await assert.rejects(p,e=>e.code===code);passed++;};
    const bind=r=>({claim:r.claim,generation:r.generation});
    // Two independent backend connections must actually be waiting on the same transaction lock.
    async function race(left,right){
      const c=await p.connect();let l,r;
      try{
        await c.query("BEGIN");await c.query("SELECT pg_advisory_xact_lock($1)",[LOCK]);
        l=left();r=right();l.catch(()=>{});r.catch(()=>{});
        let waiters=0;
        for(let i=0;i<80;i++){waiters=(await c.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND objid=$1",[LOCK])).rows[0].n;if(waiters===2)break;await sleep(25);}
        assert.equal(waiters,2,"two real concurrent waiters");
        await c.query("COMMIT");
        return await Promise.allSettled([l,r]);
      }finally{await c.query("ROLLBACK").catch(()=>{});c.release();}
    }
    const winners=rs=>rs.filter(x=>x.status==="fulfilled");
    async function finish(service,r,task){
      const h=await mut(service,steward,op("delegate",task,bind(r)));
      const args={...bind(r),invocation:h.invocation};
      await mut(service,worker,op("redeem",task,args));
      await mut(service,worker,op("return",task,{...args,ceased:true,result:"PASS",evidence:"worker-receipt"}));
      await mut(service,steward,op("close",task,{...bind(r),evidence:"independent-closure"}));
    }
    await seed("disjoint-a",scope([rw("repo/fictional/files/a")]));
    await seed("disjoint-b",scope([rw("provider/fictional/b")]));
    const parallel=await race(()=>claim(a,"disjoint-a"),()=>claim(b,"disjoint-b"));
    assert.equal(winners(parallel).length,2);passed++;
    await finish(a,parallel[0].value,"disjoint-a");await finish(b,parallel[1].value,"disjoint-b");
    await seed("prefix-a",scope([rw("repo/fictional/files/shared")]));
    await seed("prefix-b",scope([rw("repo/fictional/files/shared/child")]));
    const prefixRace=await race(()=>claim(a,"prefix-a"),()=>claim(b,"prefix-b"));
    assert.equal(winners(prefixRace).length,1);
    assert.equal(prefixRace.find(x=>x.status==="rejected").reason.code,"RESOURCE_CONFLICT");passed++;
    const prefixWinner=winners(prefixRace)[0].value;await finish(a,prefixWinner,prefixWinner.task);
    await seed("reader",scope([rw("repo/fictional/files/read-target","read"),rw("ci/fictional/read-result")]));
    await seed("writer",scope([rw("repo/fictional/files/read-target")]));
    const rwRace=await race(()=>claim(a,"reader"),()=>claim(b,"writer"));
    assert.equal(winners(rwRace).length,1);
    assert.equal(rwRace.find(x=>x.status==="rejected").reason.code,"RESOURCE_CONFLICT");passed++;
    const rwWinner=winners(rwRace)[0].value;await finish(a,rwWinner,rwWinner.task);
    await seed("withdrawn",scope([rw("ci/fictional/withdrawn")]));
    await mut(a,owner,op("revoke","withdrawn",{revision:1}));
    await deny(claim(a,"withdrawn",2),"NOT_READY");
    await seed("expired",scope([rw("ci/fictional/expired")],{deadline:new Date(Date.now()-1000).toISOString()}));
    await deny(claim(a,"expired"),"EXPIRED");
    await seed("paper",scope([rw("repo/fictional/files/paper")]));
    await seed("hosted",scope([rw("provider/fictional/temp")],{temporaryNamespace:"provider/fictional/temp"}));
    await seed("overlap",scope([rw("repo/fictional/files/paper/child")]));
    await seed("denied",scope([rw("repo/fictional/files/other")]),false);
    await seed("stale",scope([rw("repo/fictional/files/stale")]));
    await seed("dependency-bad",scope([rw("repo/fictional/files/dependent"),rw("dependency/stale","read")],{dependencies:[{task:"stale",revision:1}]}));
    await deny(claim(a,"denied"),"NOT_READY");await deny(claim(a,"stale",2),"NOT_READY");await deny(claim(a,"dependency-bad"),"DEPENDENCY");
    await deny(mut(a,tokens["steward-b"],op("claim","paper",{revision:1})),"AUTH");
    const same=await race(()=>claim(a,"paper"),()=>claim(b,"paper"));
    assert.equal(winners(same).length,1);assert.equal(same.find(x=>x.status==="rejected").reason.code,"NOT_READY");passed++;
    const paper=winners(same)[0].value;
    await deny(claim(b,"overlap"),"RESOURCE_CONFLICT");
    // Independent hosted claim and Paper checkpoint admitted together; no shared document revision.
    const independent=await race(()=>claim(a,"hosted"),()=>mut(b,steward,op("checkpoint","paper",{...bind(paper),note:"independent-checkpoint"})));
    assert.equal(winners(independent).length,2);passed++;
    const hosted=independent[0].value;
    const hand=await mut(a,steward,op("delegate","hosted",bind(hosted)));
    const args={...bind(hosted),invocation:hand.invocation};
    await deny(mut(b,tokens["worker-b"],op("redeem","hosted",args)),"AUTH");
    const redemption=await race(()=>mut(a,worker,op("redeem","hosted",args)),()=>mut(b,worker,op("redeem","hosted",args)));
    assert.equal(winners(redemption).length,1);assert.equal(redemption.find(x=>x.status==="rejected").reason.code,"ALREADY_REDEEMED");passed++;
    const check={task:"hosted",...args,verb:"run",resource:"provider/fictional/temp"};
    assert.equal((await a.check(worker,check)).allowed,true);passed++;
    await deny(a.check(worker,{...check,generation:99}),"STALE_CLAIM");
    await deny(a.check(worker,{...check,resource:protectedResource}),"OPERATION_SCOPE");
    await deny(a.check(tokens["worker-b"],check),"AUTH");await deny(a.view(worker),"AUTH");
    const temp="provider/fictional/temp/db-1";
    await mut(a,steward,op("bind-cleanup","hosted",{...bind(hosted),resource:temp,evidence:"fixture-provider-receipt"}));
    await deny(mut(a,steward,op("bind-cleanup","hosted",{...bind(hosted),resource:protectedResource,evidence:"fixture-provider-receipt"})),"CLEANUP_SCOPE");
    const stopped=op("revoke","hosted",bind(hosted));await mut(a,owner,stopped);
    assert.equal((await mut(b,owner,stopped)).historical,true);passed++;
    await deny(a.check(worker,check),"NOT_LIVE");
    assert.equal((await a.check(worker,{...check,verb:"cleanup",resource:temp})).allowed,true);passed++;
    await deny(a.check(worker,{...check,verb:"cleanup",resource:"provider/fictional/temp/db-2"}),"CLEANUP_SCOPE");
    assert.equal((await p.query("SELECT count(*)::int n FROM "+S+".reservation WHERE task_id='hosted'")).rows[0].n,1);
    await deny(mut(a,steward,op("close","hosted",{...bind(hosted),evidence:"independent-closure"})),"RECONCILIATION_REQUIRED");
    await mut(a,worker,op("return","hosted",{...args,ceased:true,result:"STOP",evidence:"worker-terminal-receipt"}));
    await deny(a.check(worker,{...check,verb:"cleanup",resource:temp}),"NOT_LIVE");
    const closing=op("close","hosted",{...bind(hosted),evidence:"independent-closure"});
    await mut(a,steward,closing);
    assert.equal((await b.receipt(steward,{task:"hosted",operation:closing.operation})).current.state,"CLOSED");
    assert.equal((await p.query("SELECT count(*)::int n FROM "+S+".reservation WHERE task_id='hosted'")).rows[0].n,0);
    assert.equal((await p.query("SELECT count(*)::int n FROM "+S+".reservation WHERE task_id='paper'")).rows[0].n,1);passed++;
    const v=await a.view(steward),raw=(await p.query("SELECT id,revision,state FROM "+S+".task ORDER BY id")).rows;
    assert.deepEqual(v.map(x=>({id:x.task,revision:x.revision,state:x.state})),raw);
    assert(!JSON.stringify(v).includes("fixture-provider-receipt"));passed++;
    // Actual rollback: trigger raises after reservation/claim changes but before audit commit.
    await seed("rollback",scope([rw("ci/fictional/rollback")]));
    await p.query("CREATE FUNCTION "+S+".reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.task_id='rollback' THEN RAISE EXCEPTION 'fixture rollback'; END IF; RETURN NEW; END $$");
    await p.query("CREATE TRIGGER reject_audit BEFORE INSERT ON "+S+".audit FOR EACH ROW EXECUTE FUNCTION "+S+".reject_audit()");
    await assert.rejects(claim(a,"rollback"));
    assert.equal((await p.query("SELECT state FROM "+S+".task WHERE id='rollback'")).rows[0].state,"READY");
    assert.equal((await p.query("SELECT count(*)::int n FROM "+S+".reservation WHERE task_id='rollback'")).rows[0].n,0);passed++;
    console.log("TASK_STEWARDSHIP_WITNESS=PASS checks="+passed+" compactViewBytes="+Buffer.byteLength(JSON.stringify(v)));
  }finally{await Promise.all(pools.map(p=>p.end()));}
})().catch(e=>{console.error("TASK_STEWARDSHIP_WITNESS=FAIL",e.code||e.name);process.exitCode=1;});
