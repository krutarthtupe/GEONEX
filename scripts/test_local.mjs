// Local HTTP integration test, using an isolated database and a fake Telegram provider.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer} from "node:net";
import {DatabaseSync} from "node:sqlite";
import {once} from "node:events";
import {pathToFileURL} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";

const dir=mkdtempSync(join(tmpdir(),"geonex-integration-"));
const mock=join(dir,"telegram-mock.mjs"),pair=join(dir,"pair.txt"),messages=join(dir,"messages.jsonl");
const token="123456789:mock_token_only_for_test_1234567890";
writeFileSync(mock,`
import fs from 'node:fs';
import assert from 'node:assert/strict';
globalThis.fetch=async(url,opt)=>{
 const u=new URL(url),method=u.pathname.split("/").at(-1);
 assert.equal(u.hostname,"api.telegram.org");
 assert(u.pathname.startsWith("/bot"+${JSON.stringify(token)}+"/"));
 const body=JSON.parse(opt.body),reply=result=>Response.json({ok:true,result});
 if(method==="getMe")return reply({id:123456789,is_bot:true,username:"GeoNex_LocalTestBot"});
 if(method==="getWebhookInfo")return reply({url:""});
 if(method==="getUpdates")return reply(fs.existsSync(${JSON.stringify(pair)})?[{update_id:1,message:{chat:{type:"private",id:111111111},text:"/start "+fs.readFileSync(${JSON.stringify(pair)},"utf8")}}]:[]);
 if(method==="sendMessage"){
  assert.equal(body.chat_id,"111111111");
  fs.appendFileSync(${JSON.stringify(messages)},JSON.stringify(body.text)+"\\n");
  return reply({message_id:1});
 }
 throw Error("Unknown mocked operation");
}
`);
const probe=createServer();
probe.listen(0,"127.0.0.1");await once(probe,"listening");const port=probe.address().port;
await new Promise(r=>probe.close(r));
const origin="http://127.0.0.1:"+port;
let child;
const request=async(path,body,more={})=>fetch(origin+path,body===undefined?more:{method:"POST",headers:{"Content-Type":"application/json",origin,...more.headers},body:JSON.stringify(body)});
const api=async(path,body)=>{
 const r=await request(path,body);const x=await r.json();assert.equal(r.status,200,JSON.stringify(x));return x;
};
const start=async()=>{
 child=spawn(process.execPath,["--import",pathToFileURL(mock).href,"scripts/dev.mjs"],{env:{...process.env,PORT:String(port),GEONEX_DATA_DIR:dir},stdio:["ignore","pipe","pipe"]});
 let log="";child.stdout.on("data",b=>log+=b);child.stderr.on("data",b=>log+=b);
 for(let n=0;n<100;n++){
  if(child.exitCode!==null)throw Error(log);
  try{if((await request("/api/health")).ok)return}catch{}
  await sleep(50);
 }
 throw Error("Server did not start. "+log);
};
const stop=async()=>{if(child&&child.exitCode===null){const exited=once(child,"exit");child.kill();await exited}child=null};
try{
 await start();
 const page=await(await request("/")).text();
 assert.match(page,/STEP 1 · CONNECT YOUR BOT/);assert.doesNotMatch(page,/\/signin-with-chatgpt/);
 const health=await api("/api/health");assert.equal(health.usb_operator,true);
 assert.equal((await request("/api/relay/status")).status,410);
 assert.equal((await request("/api/telegram/connect",{token},{headers:{origin:"https://example.test"}})).status,403);
 const connected=await api("/api/telegram/connect",{token,confirmed:true});
 assert.equal(connected.botUsername,"GeoNex_LocalTestBot");assert.equal(connected.paired,false);
 assert(!JSON.stringify(connected).includes(token));
 writeFileSync(pair,new URL(connected.pairingLink).searchParams.get("start"));
 assert.equal((await api("/api/telegram/pair",{})).paired,true);
 assert.equal((await api("/api/telegram/test",{confirmed:true})).accepted,true);
 const adc=n=>api("/api/usb/adc-alert",{station:"GN-01",water_level_raw:n});
 assert.equal((await adc(1800)).delivery,"below_threshold");
 assert.equal((await adc(1900)).delivery,"accepted");
 assert.equal((await adc(2000)).delivery,"accepted");
 let sent=readFileSync(messages,"utf8").trim().split("\n").map(JSON.parse);
 assert.equal(sent.length,2);assert.match(sent[0],/TEST ALERT/);assert.match(sent[1],/1900\.0 ADC/);
 const db=new DatabaseSync(join(dir,"geonex.sqlite"));
 const cipher=db.prepare("SELECT token_cipher FROM telegram_config").get().token_cipher;
 assert(!cipher.includes(token));db.close();
 await stop();await start();
 assert.equal((await api("/api/telegram/status")).paired,true);
 assert.equal((await adc(1950)).delivery,"accepted");
 assert.equal(readFileSync(messages,"utf8").trim().split("\n").length,2);
 await adc(1800);await adc(1801);
 assert.equal(readFileSync(messages,"utf8").trim().split("\n").length,3);
 assert.match(readFileSync(messages,"utf8"),/1801\.0 ADC/);
 console.log("PASS: local HTTP app, no cloud sign-in or relay, mock bot pairing/test, threshold/rearm and dedup across restarts, encrypted configuration, same-origin protection.");
}finally{await stop();rmSync(dir,{recursive:true,force:true})}
