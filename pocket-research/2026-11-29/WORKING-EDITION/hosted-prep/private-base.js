"use strict";
// A Render private service needs a listening port. No app, DB connection, job,
// secret output, remote commands, or public endpoint is implemented here.
const http=require("node:http");
function eligible(){
 if(process.getuid?.()===0 || process.env.NODE_ENV!=="production") return false;
 const forbidden=/^(POCKET_|RENDER_API_KEY$|DATABASE_URL$|PG(?:HOST|USER|PASSWORD|DATABASE|SERVICE|PASSFILE)$|AWS_|GITHUB_TOKEN$|GH_TOKEN$)/;
 return !Object.keys(process.env).some(k=>forbidden.test(k));
}
if(!eligible()||!/^\d+$/.test(process.env.PORT||"")) process.exit(1);
const port=Number(process.env.PORT);
if(port<1||port>65535)process.exit(1);
http.createServer((req,res)=>{
 res.setHeader("Cache-Control","no-store");
 // Constant health response only; never reveal configuration or run a witness.
 res.statusCode=req.method==="GET"&&req.url==="/healthz"?204:404;
 res.end();
}).listen(port,"0.0.0.0");
