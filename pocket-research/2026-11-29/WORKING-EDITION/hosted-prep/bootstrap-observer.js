"use strict";
// Run exactly once via trusted private app-side control after migration;
// receive only a SCRAM verifier and expiry over protected stdin. Never log SQL.
const {Client}=require("pg"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
async function main(){
 let input="";
 for await(const chunk of process.stdin){input+=chunk;if(input.length>4096)throw Error("input");}
 const v=JSON.parse(input);input="";
 assert.deepEqual(Object.keys(v).sort(),["expiresAt","verifier"]);
 const expiry=Date.parse(v.expiresAt),policy=Date.parse(process.env.POCKET_WE01_HOSTED_EXPIRES_AT);
 assert.ok(Number.isFinite(expiry)&&new Date(expiry).toISOString()===v.expiresAt&&expiry===policy&&expiry>Date.now()&&expiry<=Date.now()+30*60000);
 // Canonical SCRAM verifier: fixed 4096 iterations, 16-byte salt, two 32-byte keys.
 const m=/^SCRAM-SHA-256\$4096:([A-Za-z0-9+/]{22}==)\$([A-Za-z0-9+/]{43}=):([A-Za-z0-9+/]{43}=)$/.exec(v.verifier);
 assert.ok(m&&[16,32,32].every((n,i)=>{const b=Buffer.from(m[i+1],"base64");return b.length===n&&b.toString("base64")===m[i+1];}));
 const u=new URL(process.env.POCKET_SYNC_DATABASE_URL);
 assert.ok(process.env.POCKET_WE01_HOSTED_FICTIONAL==="1"&&/^dpg-[a-z0-9]+-a$/.test(u.hostname)&&u.hostname!=="dpg-da4nb8jtqb8s738ckppg-a"&&u.hostname===process.env.POCKET_WE01_HOSTED_DB_HOST&&u.pathname==="/pocket_we01_hosted"&&u.username==="pocket_we01_hosted_user"&&u.password&&!u.search&&!u.hash);
 const c=new Client({connectionString:u.href,connectionTimeoutMillis:5000,statement_timeout:10000});
 try{
  await c.connect();
  // Existing guarded bootstrap, enclosed in the same transaction as LOGIN.
  const sql=fs.readFileSync(path.join(__dirname,"observer-bootstrap.sql"),"utf8");
  const begin=sql.indexOf("BEGIN;"),end=sql.indexOf("\nCOMMIT;");
  assert.ok(begin>=0&&end>begin);
  await c.query("BEGIN");
  try{
   await c.query(sql.slice(begin+6,end));
   // Strict canonical characters above preclude SQL metacharacter injection.
   await c.query("ALTER ROLE pocket_we01_witness LOGIN PASSWORD '"+v.verifier+"' VALID UNTIL '"+v.expiresAt+"'");
   const {rows:[r]}=await c.query("SELECT rolcanlogin AND rolvaliduntil=$1::timestamptz AS ok FROM pg_roles WHERE rolname='pocket_we01_witness'",[v.expiresAt]);
   assert.equal(r.ok,true);
   await c.query("COMMIT");
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}
  console.log("WE01_OBSERVER_BOOTSTRAP=PASS");
 }finally{v.verifier="";await c.end();}
}
main().catch(()=>{console.error("WE01_OBSERVER_BOOTSTRAP=STOP");process.exitCode=1;});
