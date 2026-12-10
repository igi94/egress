// Reproducible private static deployment, not a Sites API client.
// Usage: node scripts/site_build.mjs prepare <git-sha> <empty-dir>
//        node scripts/site_build.mjs verify <git-sha> <dir-or-https-url>
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdir, readdir, readFile, writeFile} from "node:fs/promises";
import {resolve,dirname,join} from "node:path";
const [mode,ref,target]=process.argv.slice(2);
if(!["prepare","verify"].includes(mode)||!/^[0-9a-f]{7,40}$/.test(ref??"")||!target)throw Error("Usage: site_build.mjs prepare|verify <commit SHA> <target>");
const git=(...args)=>execFileSync("git",args,{maxBuffer:256*1024*1024});
const sha=git("rev-parse","--verify",ref+"^{commit}").toString().trim();
const digest=b=>createHash("sha256").update(b).digest("hex");
const paths=git("ls-tree","-r","--name-only","-z",sha,"--","web/").toString().split("\0").filter(Boolean).sort();
if(!paths.includes("web/index.html")||paths.includes("web/build-info.json"))throw Error("Invalid static source tree or reserved build-info.json already tracked");
const entries=paths.map(path=>{const relative=path.slice(4);if(!relative||relative.split("/").some(x=>!x||x===".."||x==="."))throw Error("Invalid static path");const bytes=git("show",sha+":"+path);return {path:relative,bytes,sha256:digest(bytes)};});
const manifest={schema:1,source_commit:sha,files:entries.map(e=>({path:e.path,bytes:e.bytes.length,sha256:e.sha256}))};
const info=Buffer.from(JSON.stringify(manifest,null,2)+"\n");
if(mode==="prepare"){
  const root=resolve(target);await mkdir(root,{recursive:true});
  if((await readdir(root)).length)throw Error("Output directory must be empty");
  for(const e of entries){const file=join(root,e.path);await mkdir(dirname(file),{recursive:true});await writeFile(file,e.bytes,{flag:"wx"});}
  await writeFile(join(root,"build-info.json"),info,{flag:"wx"});
  console.log("Prepared",sha,entries.length,"files; manifest SHA-256",digest(info));
}else{
  const remote=/^https?:\/\//i.test(target);
  const base=remote?new URL(target.endsWith("/")?target:target+"/"):null;
  if(base&&(base.username||base.password||base.search||base.hash))throw Error("Use a plain site base URL, without credentials or query");
  const read=async path=>{
    if(!base)return readFile(join(resolve(target),path));
    const u=new URL(path.split("/").map(encodeURIComponent).join("/"),base);
    u.searchParams.set("egress_verify",sha);
    const r=await fetch(u,{redirect:"error",cache:"no-store"});
    if(!r.ok)throw Error("Cannot verify "+path+": HTTP "+r.status+" (authenticated site may require Work browser)");
    return Buffer.from(await r.arrayBuffer());
  };
  if(digest(await read("build-info.json"))!==digest(info))throw Error("Build manifest differs from the requested Git tree");
  for(const e of entries)if(digest(await read(e.path))!==e.sha256)throw Error("Content mismatch: "+e.path);
  if(base){const r=await fetch(base,{redirect:"error",cache:"no-store"});if(!r.ok||digest(Buffer.from(await r.arrayBuffer()))!==entries.find(e=>e.path==="index.html").sha256)throw Error("Site entry point differs from index.html");}
  console.log("VERIFIED",sha,entries.length,"files; manifest SHA-256",digest(info));
}
