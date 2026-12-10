import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import app from "../dist/server/index.js";

const root=fileURLToPath(new URL("../",import.meta.url));
const data=path.resolve(process.env.GEONEX_DATA_DIR||path.join(root,".geonex-data"));
const args=process.argv.slice(2),i=args.indexOf("--port");
const port=Number(process.env.PORT||(i>=0?args[i+1]:4173));
if(!Number.isInteger(port)||port<1||port>65535)throw Error("Invalid port.");
const host="127.0.0.1",origin="http://"+host+":"+port;
fs.mkdirSync(data,{recursive:true,mode:0o700});
const keyPath=path.join(data,"telegram.key"),dbPath=path.join(data,"geonex.sqlite");
if(!fs.existsSync(keyPath)){
 if(fs.existsSync(dbPath))throw Error("Local encryption key missing. Restore telegram.key alongside the database from your backup.");
 try{fs.writeFileSync(keyPath,randomBytes(32).toString("base64url"),{mode:0o600,flag:"wx"})}
 catch(e){if(e.code!=="EEXIST")throw e;}
}
const key=fs.readFileSync(keyPath,"utf8").trim();
if(!/^[A-Za-z0-9_-]{43}$/.test(key)||Buffer.from(key,"base64url").length!==32)throw Error("Invalid local encryption key.");
const db=new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)");
const migrations=path.join(root,"drizzle");
for(const file of fs.readdirSync(migrations).filter(x=>x.endsWith(".sql")).sort()){
 db.exec("BEGIN IMMEDIATE");
 try{
  if(!db.prepare("SELECT name FROM local_migrations WHERE name=?").get(file)){
   db.exec(fs.readFileSync(path.join(migrations,file),"utf8"));
   db.prepare("INSERT INTO local_migrations(name) VALUES(?)").run(file);
  }
  db.exec("COMMIT");
 }catch(e){db.exec("ROLLBACK");throw e;}
}
const DB={prepare(q){return{bind(...v){const s=db.prepare(q);return{run:async()=>s.run(...v),all:async()=>({results:s.all(...v)})}}}}};
const env={DB,GEONEX_OPERATOR_EMAIL:"local@geonex.local",GEONEX_TELEGRAM_ENCRYPTION_KEY:key,GEONEX_MAPS_BROWSER_KEY:process.env.GEONEX_MAPS_BROWSER_KEY};
const pending=new Set();
const ctx={waitUntil(p){const task=Promise.resolve(p).catch(()=>{}).finally(()=>pending.delete(task));pending.add(task)}};
const server=createServer(async(req,res)=>{
 try{
  // Restrict to loopback and the exact expected host (DNS rebinding protection).
  if(req.headers.host!==host+":"+port||!req.url?.startsWith("/")||req.url.startsWith("//")){
   res.writeHead(403);return res.end("Open "+origin+" in your browser.");
  }
  if(req.headers["sec-fetch-site"]==="cross-site"){res.writeHead(403);return res.end("Cross-site request rejected.")}
  const target=new URL(req.url,origin);
  if(target.origin!==origin){res.writeHead(403);return res.end("Invalid URL.")}
  if(target.pathname.startsWith("/api/relay/")){res.writeHead(410,{"Content-Type":"application/json"});return res.end(JSON.stringify({error:"Local edition connects to Telegram directly."}))}
  const chunks=[];let bytes=0;
  for await(const c of req){bytes+=c.length;if(bytes>16384){res.writeHead(413);return res.end("Request too large.")}chunks.push(c)}
  const h=new Headers;
  for(const [k,v] of Object.entries(req.headers))if(v!==undefined)h.set(k,Array.isArray(v)?v.join(","):v);
  h.set("oai-authenticated-user-id","local-operator");
  h.set("oai-authenticated-user-email","local@geonex.local");
  const r=await app.fetch(new Request(target,{method:req.method,headers:h,...(req.method==="GET"||req.method==="HEAD"?{}:{body:Buffer.concat(chunks)})}),env,ctx);
  res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));
 }catch{if(!res.headersSent)res.writeHead(500);res.end("Local server error.")}
});
server.on("error",e=>{console.error(e.code==="EADDRINUSE"?"Port "+port+" is already in use. Close the other GeoNex server.":"Local server could not start.");process.exitCode=1;db.close()});
server.listen(port,host,()=>{
 // An interrupted send is uncertain; do not replay it automatically.
 db.prepare("UPDATE adc_alert_state SET delivery='delivery_failed' WHERE delivery='pending'").run();
 console.log("\nGeoNex | Panvel Flood Intelligence — Local Server\nOpen in Chrome or Edge: "+origin+"\nTelegram & database are local. Keep this terminal open.\n");
});
let closing=false;
for(const event of ["SIGINT","SIGTERM"])process.on(event,()=>{
 if(closing)return;closing=true;
 server.close(async()=>{await Promise.allSettled([...pending]);db.close();process.exit(0)});
});
