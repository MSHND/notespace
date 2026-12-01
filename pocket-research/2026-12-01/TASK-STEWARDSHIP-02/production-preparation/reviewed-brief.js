"use strict";
// Operator-supplied, independently reviewed immutable brief catalogue. No file path from a request.
const {hash}=require("../core.js");
const {must}=require("./database.js");
function createReviewedBriefResolver(entries){
 must(Array.isArray(entries)&&entries.length>0&&entries.length<=10000,"BRIEF_MANIFEST");
 const byRef=new Map();
 for(const entry of entries){
  must(entry&&typeof entry.ref==="string"&&entry.ref.length>0&&entry.ref.length<=300&&/^[a-f0-9]{64}$/.test(entry.digest)&&entry.brief&&typeof entry.brief==="object"&&!Array.isArray(entry.brief),"BRIEF_MANIFEST");
  const bytes=JSON.stringify(entry.brief);
  must(Buffer.byteLength(bytes,"utf8")<=65536&&!byRef.has(entry.ref),"BRIEF_MANIFEST");
  const brief=JSON.parse(bytes);
  must(hash(brief)===entry.digest,"BRIEF_DIGEST");
  byRef.set(entry.ref,Object.freeze({digest:entry.digest,bytes}));
 }
 return async function resolveReviewedBrief(ref,digest){
  const x=byRef.get(ref);
  if(!x||x.digest!==digest)return null;
  const brief=JSON.parse(x.bytes);
  must(hash(brief)===digest,"BRIEF_DRIFT");
  return brief;
 };
}
module.exports={createReviewedBriefResolver};
