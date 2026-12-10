import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import app from '../dist/server/index.js';
const conn=new DatabaseSync(':memory:');
for(const f of fs.readdirSync('drizzle').filter(x=>x.endsWith('.sql')).sort())conn.exec(fs.readFileSync('drizzle/'+f,'utf8'));
const DB={prepare(q){return{bind(...args){const s=conn.prepare(q);return{run:async()=>s.run(...args),all:async()=>({results:s.all(...args)})}}}}};
const env={DB,GEONEX_OPERATOR_EMAIL:'owner@example.test',GEONEX_MAPS_BROWSER_KEY:'test-key'},origin='https://site.test',owner={'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@example.test'};
const request=(path,method='GET',b,headers={},ctx)=>app.fetch(new Request(origin+path,{method,headers:{...headers,...(method==='GET'?{}:{'content-type':'application/json',origin})},...(b!==undefined?{body:JSON.stringify(b)}:{})}),env,ctx);
const own=(p,m,b,h={})=>request(p,m,b,{...owner,...h});
assert.match(await (await request('/')).text(),/GeoNex/);
assert.equal((await request('/main.js')).status,200);
assert.equal((await request('/sw.js')).status,200);
assert.equal((await (await request('/api/maps/config')).json()).key,null);
assert.equal((await (await own('/api/maps/config')).json()).key,'test-key');
assert.equal((await (await request('/api/maps/config','GET',undefined,{'oai-authenticated-user-id':'visitor','oai-authenticated-user-email':'visitor@example.test'})).json()).key,null);
assert.equal((await request('/api/device/key','POST',{confirmed:true},{'oai-authenticated-user-id':'visitor','oai-authenticated-user-email':'visitor@example.test'})).status,403);
const page=await (await request('/')).text(),script=await (await request('/main.js')).text();
assert.match(page,/ESP32 Direct USB Interface/);assert.equal((page.match(/id="usbConnect"/g)||[]).length,1);assert.match(page,/115200 baud \(default\)/);assert.doesNotMatch(page,/id="(?:usbQuickConnect|usbDisconnect|usbOpenBrowser|usbLive|createKey|noticeDevice)"/);assert.doesNotMatch(page,/Wi-Fi connection \(optional\)/);assert.doesNotMatch(page,/USB operator sign-in/i);assert.match(page,/Download USB sketch/);assert.equal((await request('/')).headers.get('permissions-policy'),'serial=(self)');assert.equal((await request('/downloads/GeoNex_USB.ino')).status,200);assert.match(await (await request('/downloads/GeoNex_Three_Sensors.ino')).text(),/THREE SENSORS ONLY/);assert.match(page,/Demo mode/);assert.match(page,/demoScenario/);assert.match(script,/demoRows/);
assert.doesNotMatch(page,/OPTIONAL WEB PUSH|Enable mobile alerts|Send test alert to registered devices|Current alerts|Active flood conditions/);
assert.doesNotMatch(script,/\/api\/push\//);
assert.doesNotMatch(await (await request('/sw.js')).text(),/showNotification/);
assert.equal((await request('/api/health')).status,403);
assert.equal((await own('/api/health')).status,200);
assert.equal((await own('/api/device/key','POST',{confirmed:false})).status,400);
const key=(await (await own('/api/device/key','POST',{confirmed:true})).json()).key;
const reading={station:'GN-01',water_level_cm:1,flow_lpm:2,rain_detected:0};
conn.prepare('INSERT INTO readings(ts,station,road,status) VALUES(?,?,?,?)').run(Date.now(),'LEGACY',1,0);
const ingest=(d,k=key,ctx)=>request('/api/ingest','POST',d,{'X-Device-Key':k},ctx);
assert.equal((await ingest(reading,'a'.repeat(64))).status,401);
assert.equal((await ingest({...reading,water_level_cm:'bad'})).status,400);
for(const invalid of [{...reading,flow_lpm:-1},{...reading,rain_detected:2},{...reading,rain_detected:'1'},{...reading,station:'DEMO-TEST'},{...reading,flow_lpm:undefined},{station:'GN-01',road:1,discharge:2}])assert.equal((await ingest(invalid)).status,400);
assert.equal((await ingest(reading)).status,200);
assert.equal((await ingest(reading)).status,429);
const h=await (await own('/api/health')).json();assert.equal(h.latest.water_level_cm,1);assert.equal(h.online,true);
assert.equal((await (await own('/api/history')).json()).rows.length,1);
assert.equal(conn.prepare('SELECT COUNT(*) AS n FROM readings').get().n,1);
const original=Date.now;let now=original();Date.now=()=>now;
now+=2000;const nulls=Object.fromEntries(Object.keys(reading).map(k=>[k,k==='station'?'GN-01':null]));let r=await ingest(nulls);assert.equal(r.status,200);assert.equal((await r.json()).status,-1);
now+=2000;r=await ingest({...reading,flow_lpm:2,water_level_cm:10,rain_detected:true});assert.equal(r.status,200);assert.equal((await r.json()).status,2);assert.equal((await (await own('/api/health')).json()).latest.rain_detected,1);
const visitor={'oai-authenticated-user-id':'visitor','oai-authenticated-user-email':'visitor@example.test'};
const oldFetch=globalThis.fetch,b64=x=>Buffer.from(x).toString('base64url');
const ingestWithAlert=async(d)=>{now+=2000;const tasks=[];const r=await ingest(d,key,{waitUntil(p){tasks.push(p)}});await Promise.all(tasks);return r};
for(const path of ['config','subscribe','unsubscribe','test','test-devices']){
 assert.equal((await own('/api/push/'+path,path==='config'?'GET':'POST',path==='config'?undefined:{})).status,410);
}
// Existing legacy subscriptions are inert and cannot be dispatched, even if keys remain set.
conn.prepare("INSERT INTO push_subscriptions(endpoint,p256dh,auth,created_at,account_id) VALUES(?,?,?,?,?)").run("https://fcm.googleapis.com/fcm/send/retired","key","auth",now,"owner");
env.FLOODWATCH_VAPID_JWK="legacy-config";
let unexpectedPush=0;globalThis.fetch=async()=>{unexpectedPush++;throw Error("No non-Telegram network delivery")};
assert.equal((await ingestWithAlert({...reading,water_level_cm:1})).status,200);
assert.equal((await ingestWithAlert({...reading,water_level_cm:5})).status,200);
assert.equal((await ingestWithAlert({...reading,water_level_cm:10})).status,200);
assert.equal(unexpectedPush,0);
globalThis.fetch=oldFetch;Date.now=original;
console.log('PASS: device auth, live SQLite persistence, sensor validation, legacy web push retired, no dispatch to old subscribers.');

// Telegram bot pairing, credential isolation, dispatch and telemetry transitions:
// every provider request is mocked, never sent to a real bot or phone.
env.GEONEX_TELEGRAM_ENCRYPTION_KEY=b64(crypto.getRandomValues(new Uint8Array(32)));
const token="123456789:mock_token_only_for_test_1234567890";
const username="GeoNex_TestBot",chatId=987654321;
let updates=[],messages=[],sendFails=false;
globalThis.fetch=async(url,opt)=>{
 const u=new URL(url);assert.equal(u.hostname,"api.telegram.org");assert.ok(u.pathname.startsWith("/bot"+token+"/"));assert.equal(opt.method,"POST");
 const method=u.pathname.split("/").pop(),b=JSON.parse(opt.body);
 const reply=(result)=>Response.json({ok:true,result});
 if(method==="getMe")return reply({id:123456789,is_bot:true,username});
 if(method==="getWebhookInfo")return reply({url:""});
 if(method==="getUpdates")return reply(updates);
 if(method==="sendMessage"){
  assert.equal(b.chat_id,String(chatId));assert.equal(typeof b.text,"string");
  if(sendFails)return Response.json({ok:false,error_code:403},{status:403});
  messages.push(b.text);return reply({message_id:messages.length});
 }
 throw Error("Unexpected Telegram method: "+method);
};
assert.equal((await request("/api/telegram/status")).status,403);
assert.equal((await request("/api/telegram/status","GET",undefined,visitor)).status,403);
assert.equal((await (await own("/api/telegram/status")).json()).configured,false);
assert.equal((await own("/api/telegram/connect","POST",{token:"bad"})).status,400);
assert.equal((await request("/api/telegram/connect","POST",{token},visitor)).status,403);
const connected=await (await own("/api/telegram/connect","POST",{token})).json();
assert.equal(connected.configured,true);assert.equal(connected.paired,false);assert.equal(connected.botUsername,username);
assert(!JSON.stringify(connected).includes(token));assert(!conn.prepare("SELECT token_cipher FROM telegram_config").get().token_cipher.includes(token));
assert.equal((await own("/api/telegram/test","POST",{confirmed:true})).status,409);
const startCode=new URL(connected.pairingLink).searchParams.get("start");assert.match(startCode,/^[a-f0-9]{32}$/);
const botMsg=(type,text,id=chatId)=>({update_id:1,message:{chat:{type,id},text}});
updates=[botMsg("private","/start other"),botMsg("group","/start "+startCode)];
assert.equal((await own("/api/telegram/pair","POST",{})).status,409);
updates.push(botMsg("private","/start "+startCode));
assert.equal((await (await own("/api/telegram/pair","POST",{})).json()).paired,true);
const status=await (await own("/api/telegram/status")).json();assert.equal(status.paired,true);assert(!JSON.stringify(status).includes(token));assert(!JSON.stringify(status).includes(String(chatId)));
assert.equal((await own("/api/telegram/new-pairing","POST",{})).status,409);
assert.equal((await own("/api/telegram/test","POST",{confirmed:false})).status,400);assert.equal(messages.length,0);
assert.equal((await (await own("/api/telegram/test","POST",{confirmed:true})).json()).accepted,true);
assert.equal(messages.length,1);assert.match(messages[0],/TEST ALERT/);assert.match(messages[0],/NOT a real flood warning/);
assert.equal((await own("/api/telegram/test","POST",{confirmed:true})).status,429);
Date.now=()=>now;
now+=30001;
assert.equal((await ingestWithAlert({...reading,water_level_cm:1})).status,200);assert.equal(messages.length,1);
assert.equal((await ingestWithAlert({...reading,water_level_cm:5})).status,200);assert.equal(messages.length,2);assert.match(messages[1],/WARNING FLOOD ALERT/);assert.match(messages[1],/Water level: 5.0 cm/);assert.match(messages[1],/Water flow rate: 2.0 L\/min/);assert.match(messages[1],/Rain sensor: DRY/);
assert.equal((await ingestWithAlert({...reading,water_level_cm:5})).status,200);assert.equal(messages.length,2);
assert.equal((await ingestWithAlert({...reading,water_level_cm:10})).status,200);assert.equal(messages.length,3);assert.match(messages[2],/CRITICAL FLOOD ALERT/);
sendFails=true;now+=31000;
assert.equal((await own("/api/telegram/test","POST",{confirmed:true})).status,502);
assert.equal((await (await own("/api/telegram/status")).json()).lastStatus,"Test delivery failed");
assert.equal((await own("/api/telegram/disconnect","POST",{confirmed:false})).status,400);
assert.equal((await own("/api/telegram/disconnect","POST",{confirmed:true})).status,200);
assert.equal((await (await own("/api/telegram/status")).json()).configured,false);
assert.equal((await ingestWithAlert({...reading,water_level_cm:5})).status,200);assert.equal(messages.length,3);
globalThis.fetch=oldFetch;Date.now=original;
console.log("PASS: Telegram encrypted token, owner-only endpoints, private-chat pairing, labeled test, cooldown, automatic warning/critical transitions, provider failure, disconnect (mock Bot API).");

// Runtime-provisioned bot (mock Telegram API): automatic one-time validation,
// anonymous status has no secrets, disconnect is respected, owner can retry.
env.GEONEX_TELEGRAM_BOT_TOKEN=token;
let botChecks=0;
globalThis.fetch=async(url,opt)=>{
 const u=new URL(url);assert.equal(u.hostname,"api.telegram.org");
 assert.ok(u.pathname.startsWith("/bot"+token+"/"));
 const method=u.pathname.split("/").pop();
 if(method==="getMe"){botChecks++;return Response.json({ok:true,result:{id:123456789,is_bot:true,username}})}
 if(method==="getWebhookInfo")return Response.json({ok:true,result:{url:""}});
 throw Error("Unexpected Bot API call");
};
const runtime=await (await request("/api/telegram/connection")).json();assert.deepEqual(runtime,{state:"connected"});
assert.equal(botChecks,1);
assert.deepEqual(await (await request("/api/telegram/connection")).json(),{state:"connected"});assert.equal(botChecks,1);
const runtimeStatus=await (await own("/api/telegram/status")).json();assert.equal(runtimeStatus.botUsername,username);assert.equal(runtimeStatus.paired,false);assert.equal(runtimeStatus.runtimeState,"connected");assert(!JSON.stringify(runtimeStatus).includes(token));
assert.equal((await request("/api/telegram/connect-configured","POST",{confirmed:true},visitor)).status,403);
assert.equal((await own("/api/telegram/new-pairing","POST",{})).status,200);
assert.equal((await own("/api/telegram/disconnect","POST",{confirmed:true})).status,200);
assert.deepEqual(await (await request("/api/telegram/connection")).json(),{state:"disconnected"});assert.equal(botChecks,1);
assert.equal((await own("/api/telegram/connect-configured","POST",{confirmed:true})).status,200);assert.equal(botChecks,2);
globalThis.fetch=oldFetch;
console.log("PASS: runtime secret one-time bot provisioning, anonymous redacted status, owner-only retry, deliberate disconnect preserved (mock Bot API).");
conn.exec("DELETE FROM telegram_config; UPDATE telegram_bootstrap SET state='validation_failed';");
let failureCalls=0;globalThis.fetch=async()=>{failureCalls++;throw Error("network unreachable")};
assert.deepEqual(await (await request("/api/telegram/connection")).json(),{state:"validation_failed_network"});
assert.deepEqual(await (await request("/api/telegram/connection")).json(),{state:"validation_failed_network"});
assert.equal(failureCalls,2);
globalThis.fetch=oldFetch;
console.log("PASS: safe connection diagnostics and one bounded retry.");

// A transient read-only transport failure may recover over the supported GET
// method. A policy or certificate refusal must not trigger another request.
conn.exec("DELETE FROM telegram_bootstrap; DELETE FROM telegram_config;");
const validationMethods=[];
globalThis.fetch=async(url,opt)=>{
 const method=new URL(url).pathname.split("/").pop();
 validationMethods.push(method+":"+opt.method);
 if(method==="getMe"&&opt.method==="POST")throw Error("network unreachable");
 if(method==="getMe"&&opt.method==="GET")return Response.json({ok:true,result:{is_bot:true,username}});
 if(method==="getWebhookInfo"&&opt.method==="POST")return Response.json({ok:true,result:{url:""}});
 throw Error("Unexpected validation request");
};
assert.deepEqual(await (await request("/api/telegram/connection")).json(),{state:"connected"});
assert.deepEqual(validationMethods,["getMe:POST","getMe:GET","getWebhookInfo:POST"]);
conn.exec("DELETE FROM telegram_bootstrap; DELETE FROM telegram_config;");
let deniedCalls=0;
globalThis.fetch=async()=>{deniedCalls++;throw Error("Outbound request blocked by policy")};
assert.deepEqual(await (await request("/api/telegram/connection")).json(),{state:"validation_failed_network"});
assert.equal(deniedCalls,1);
globalThis.fetch=oldFetch;
console.log("PASS: read-only validation fallback and no retry on explicit policy refusal.");

// PC relay: owner-controlled key, no cloud Telegram calls, authenticated client,
// real sensor transitions, bounded lease, provider acknowledgements and expiry.
assert.equal((await request("/api/relay/status")).status,403);
assert.equal((await request("/api/relay/key","POST",{confirmed:true},visitor)).status,403);
assert.equal((await own("/api/relay/key","POST",{confirmed:false})).status,400);
const relayKey=(await (await own("/api/relay/key","POST",{confirmed:true})).json()).key;
assert.match(relayKey,/^[a-f0-9]{64}$/);
assert.equal((await own("/api/relay/test","POST",{confirmed:true})).status,409);
const relay=(p,b={},k=relayKey)=>request("/api/relay/client/"+p,"POST",b,{"X-Relay-Key":k});
assert.equal((await relay("heartbeat",{botUsername:username,paired:true},"a".repeat(64))).status,401);
assert.equal((await relay("heartbeat",{botUsername:username,paired:false})).status,200);
assert.equal((await relay("claim")).status,409);
assert.equal((await relay("heartbeat",{botUsername:username,paired:true})).status,200);
const rs=await (await own("/api/relay/status")).json();assert.equal(rs.online,true);assert(!JSON.stringify(rs).includes(relayKey));
const testQueued=await (await own("/api/relay/test","POST",{confirmed:true})).json();assert.equal(testQueued.queued,true);
assert.equal((await own("/api/relay/test","POST",{confirmed:true})).status,429);
const testJob=(await (await relay("claim")).json()).job;assert.equal(testJob.id,testQueued.id);assert.match(testJob.body,/TEST ALERT/);
assert.equal((await (await relay("claim")).json()).job,null);
assert.equal((await relay("ack",{id:testJob.id,lease:"a".repeat(32),accepted:true})).status,409);
assert.equal((await relay("ack",{id:testJob.id,lease:testJob.lease,accepted:true})).status,200);
assert.equal((await relay("ack",{id:testJob.id,lease:testJob.lease,accepted:true})).status,200);
assert.equal((await (await own("/api/relay/status")).json()).latest.status,"sent");
let unexpectedTelegramCalls=0;globalThis.fetch=async()=>{unexpectedTelegramCalls++;throw Error("Cloud Telegram should not be called in relay mode")};
now=Math.max(Date.now(),conn.prepare("SELECT MAX(ts) AS ts FROM sensor_readings").get().ts)+10000;Date.now=()=>now;
assert.equal((await ingestWithAlert({...reading,water_level_cm:1})).status,200);
assert.equal((await (await relay("claim")).json()).job,null);
now+=2000;{const tasks=[];const r=await request("/api/usb/ingest","POST",{...reading,water_level_cm:5},owner,{waitUntil(p){tasks.push(p)}});await Promise.all(tasks);assert.equal(r.status,200);}
const warning=(await (await relay("claim")).json()).job;assert.match(warning.body,/WARNING FLOOD ALERT/);assert.match(warning.body,/5.0 cm/);
assert.equal((await relay("ack",{id:warning.id,lease:warning.lease,accepted:false,reason:"network"})).status,200);
assert.equal((await (await own("/api/relay/status")).json()).latest.status,"failed");
assert.equal((await ingestWithAlert({...reading,water_level_cm:5})).status,200);assert.equal((await (await relay("claim")).json()).job,null);
assert.equal((await ingestWithAlert({...reading,water_level_cm:10})).status,200);
const critical=(await (await relay("claim")).json()).job;assert.match(critical.body,/CRITICAL FLOOD ALERT/);
now+=46000;assert.equal((await (await relay("claim")).json()).job,null);
assert.equal((await (await own("/api/relay/status")).json()).latest.status,"failed");
assert.equal((await relay("ack",{id:critical.id,lease:critical.lease,accepted:true})).status,409);
assert.equal(unexpectedTelegramCalls,0);
assert.equal((await own("/api/relay/disable","POST",{confirmed:true})).status,200);
assert.equal((await relay("claim")).status,401);
assert.equal((await (await own("/api/relay/status")).json()).configured,false);
Date.now=original;globalThis.fetch=oldFetch;
assert.equal((await request("/downloads/geonex_telegram_relay.py")).status,200);
console.log("PASS: PC relay owner key, private client authentication, queued test, live warning/critical events, acknowledgement, failure/expiry, and no cloud Telegram calls.");

// USB shares validation and storage but uses only authorized identity and origin.
const usbData={station:"USB-01",water_level_cm:0,flow_lpm:3,rain_detected:1};
assert.equal((await request("/api/usb/ingest","POST",usbData)).status,403);
assert.equal((await request("/api/usb/ingest","POST",usbData,visitor)).status,403);
assert.equal((await request("/api/usb/ingest","POST",{...usbData,station:"DEMO-USB"},owner)).status,400);
assert.equal((await request("/api/usb/ingest","POST",{...usbData,flow_lpm:-1},owner)).status,400);
assert.equal((await app.fetch(new Request(origin+"/api/usb/ingest",{method:"POST",headers:{...owner,origin:"https://other.test","content-type":"application/json"},body:JSON.stringify(usbData)}),env)).status,403);
assert.equal((await request("/api/usb/ingest","POST",usbData,owner)).status,200);
assert.equal((await request("/api/usb/ingest","POST",usbData,owner)).status,429);
const usbStored=conn.prepare("SELECT * FROM sensor_readings WHERE station=?").get("USB-01");
assert.equal(usbStored.water_level_cm,0);assert.equal(usbStored.flow_lpm,3);assert.equal(usbStored.rain_detected,1);
// Grant an additional USB-only account, without elevating it to owner.
env.GEONEX_USB_OPERATOR_EMAILS=" team@example.test, student@example.test ";
const usbOperator={"oai-authenticated-user-id":"team","oai-authenticated-user-email":"TEAM@example.test"};
const student={"oai-authenticated-user-id":"student","oai-authenticated-user-email":"student@example.test"};
const anonMatchingEmail={"oai-authenticated-user-email":"team@example.test"};
assert.equal((await (await request("/api/health","GET",undefined,usbOperator)).json()).usb_operator,true);
assert.equal((await (await request("/api/health","GET",undefined,usbOperator)).json()).operator,false);
assert.equal((await (await request("/api/health","GET",undefined,visitor)).json()).usb_operator,false);
assert.equal((await (await own("/api/health")).json()).usb_operator,true);
assert.equal((await request("/api/usb/ingest","POST",{...usbData,station:"USB-TEAM"},usbOperator)).status,200);
assert.equal((await request("/api/usb/ingest","POST",{...usbData,station:"USB-STUDENT"},student)).status,200);
assert.equal((await request("/api/usb/ingest","POST",{...usbData,station:"USB-ANON"},anonMatchingEmail)).status,403);
assert.equal((await request("/api/usb/ingest","POST",{...usbData,station:"USB-GUEST"},visitor)).status,403);
assert.equal((await app.fetch(new Request(origin+"/api/usb/ingest",{method:"POST",headers:{...usbOperator,origin:"https://other.test","content-type":"application/json"},body:JSON.stringify(usbData)}),env)).status,403);
assert.equal((await request("/api/device/key","POST",{confirmed:true},usbOperator)).status,403);
assert.equal((await (await request("/api/maps/config","GET",undefined,usbOperator)).json()).key,null);
assert.equal((await request("/api/relay/key","POST",{confirmed:true},usbOperator)).status,403);
assert.equal((await request("/api/telegram/connect","POST",{token},usbOperator)).status,403);
delete env.GEONEX_USB_OPERATOR_EMAILS;
assert.equal((await request("/api/usb/ingest","POST",{...usbData,station:"USB-REVOKED"},usbOperator)).status,403);
console.log("PASS: owner and explicit USB-only operator authorization, anonymous/unlisted/revoked rejection, owner privilege isolation, same-origin ingest, validation, SQLite and Telegram relay.");

// Local PC setup code is a public SHA-256 digest, never a bearer key.
// Only the owner can approve it, same-origin and explicit confirmation required.
const pcKey=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");
const pcDigest=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(pcKey))).toString("hex");
const pcVerify=(key)=>request("/api/relay/client/verify","POST",{},{"X-Relay-Key":key});
assert.equal((await pcVerify(pcKey)).status,401);
assert.equal((await request("/api/relay/pair-pc","POST",{confirmed:true,keyDigest:pcDigest},visitor)).status,403);
assert.equal((await own("/api/relay/pair-pc","POST",{confirmed:false,keyDigest:pcDigest})).status,400);
assert.equal((await own("/api/relay/pair-pc","POST",{confirmed:true,keyDigest:"bad"})).status,400);
assert.equal((await (await own("/api/relay/pair-pc","POST",{confirmed:true,keyDigest:pcDigest})).json()).pairedPC,true);
assert.equal((await pcVerify(pcDigest)).status,401);
assert.equal((await pcVerify(pcKey)).status,200);
assert.equal((await pcVerify(relayKey)).status,401);
const pcStatus=await (await own("/api/relay/status")).json();
assert.equal(pcStatus.paired,false);assert.equal(pcStatus.online,false);assert.ok(pcStatus.keyCreatedAt);
assert(!JSON.stringify(pcStatus).includes(pcKey));assert(!JSON.stringify(pcStatus).includes(pcDigest));
assert.equal((await request("/api/relay/client/heartbeat","POST",{botUsername:username,paired:true},{"X-Relay-Key":pcKey})).status,200);
assert.equal((await (await own("/api/relay/status")).json()).online,true);
assert.equal((await request("/downloads/geonex_relay_windows.py")).status,200);
assert.match(await (await request("/downloads/geonex_relay_windows.py")).text(),/def authorize_pc/);
assert.match(await (await request("/")).text(),/Open Telegram bot &amp; Start/);
assert.doesNotMatch(await (await request("/")).text(),/Approve this PC/);
console.log("PASS: safe owner approval of a locally generated PC key; public setup code is not an authentication key; old key revoked; new relay download.");

// Raw ADC warning independently of cm calibration; authorized hardware only.
const adc=(value,headers=owner,station="GN-01")=>request("/api/usb/adc-alert","POST",{station,water_level_raw:value},headers);
assert.equal((await adc(1900,{})).status,403);
assert.equal((await adc(1900,visitor)).status,403);
for(const value of [-1,4096,1800.1,"1900",null])assert.equal((await adc(value)).status,400);
assert.equal((await adc(1900,owner,"DEMO-GN-01")).status,400);
assert.equal((await app.fetch(new Request(origin+"/api/usb/adc-alert",{method:"POST",headers:{...owner,origin:"https://other.test","content-type":"application/json"},body:JSON.stringify({station:"GN-01",water_level_raw:1900})}),env)).status,403);
const beforeADC=conn.prepare("SELECT COUNT(*) AS n FROM sensor_readings").get().n;
const adcJSON=async n=>(await (await adc(n)).json());
const pc=(method,body={})=>request("/api/relay/client/"+method,"POST",body,{"X-Relay-Key":pcKey});
const countJobs=()=>conn.prepare("SELECT count(*) AS n FROM relay_jobs WHERE body LIKE '%WATER LEVEL ADC WARNING%'").get().n;
const adcBefore=countJobs();
assert.equal((await adcJSON(1799)).delivery,"below_threshold");
assert.equal((await adcJSON(1800)).delivery,"below_threshold");
assert.equal(countJobs(),adcBefore);
assert.equal((await pc("heartbeat",{botUsername:username,paired:false})).status,200);
assert.equal((await adcJSON(1900)).delivery,"relay_offline");
assert.equal(countJobs(),adcBefore);
assert.equal((await pc("heartbeat",{botUsername:username,paired:true})).status,200);
assert.equal((await adcJSON(1900)).delivery,"queued");
assert.equal(countJobs(),adcBefore+1);
assert.equal((await adcJSON(2000)).delivery,"queued");
assert.equal(countJobs(),adcBefore+1);
const adcJob=(await (await pc("claim")).json()).job;
assert.match(adcJob.body,/1900\.0 ADC/);assert.match(adcJob.body,/> 1800\.0 ADC/);assert.match(adcJob.body,/not measured depth/);
assert.equal((await pc("ack",{id:adcJob.id,lease:adcJob.lease,accepted:true})).status,200);
assert.equal((await adcJSON(1800)).delivery,"below_threshold");
await Promise.all([adcJSON(1801),adcJSON(1850)]);
assert.equal(countJobs(),adcBefore+2);
assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM sensor_readings").get().n,beforeADC);
assert.equal((await own("/api/relay/disable","POST",{confirmed:true})).status,200);
conn.exec("DELETE FROM telegram_config");
assert.equal((await adcJSON(1800)).delivery,"below_threshold");
assert.equal((await adcJSON(1900)).delivery,"not_configured");
assert.equal(countJobs(),adcBefore+2);
console.log("PASS: ADC >1800, equality rearm, repeated high suppression, concurrent rising edge dedup, relay not ready, auth/validation, no fabricated cm data.");
