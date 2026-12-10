const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
const error=(msg,status=400)=>json({error:msg},status);
const db=(env,q,...args)=>env.DB.prepare(q).bind(...args);
const all=async(env,q,...args)=>(await db(env,q,...args).all()).results;
const one=async(env,q,...args)=>(await all(env,q,...args))[0]??null;
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,"0")).join("");
const secret=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");
const range=(v,max)=>v===null?null:typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=max?v:undefined;
function statusFor(d){if(d.water_level_cm===null)return -1;return d.water_level_cm>=8?2:d.water_level_cm>=3?1:0}
function validate(b){
 if(!b||typeof b.station!=="string"||!/^[a-zA-Z0-9_-]{1,32}$/.test(b.station)||/^DEMO(?:-|_|$)/i.test(b.station))return null;
 const rain=b.rain_detected===null?null:b.rain_detected===true||b.rain_detected===1?1:b.rain_detected===false||b.rain_detected===0?0:undefined;
 const d={station:b.station,water_level_cm:range(b.water_level_cm,10000),flow_lpm:range(b.flow_lpm,1000000),rain_detected:rain};
 return Object.values(d).some(v=>v===undefined)?null:{...d,status:statusFor(d)}
}
async function ingestReading(req,env,ctx,origin){
     const raw=await req.text();if(raw.length>4096)return error("Payload too large",413);
     let b;try{b=JSON.parse(raw)}catch{return error("Invalid JSON")}
     const d=validate(b);if(!d)return error("Use station, water_level_cm, flow_lpm, and rain_detected (0/1/boolean). Use null for unavailable fields. Demo station IDs are not accepted.")
     const prev=await one(env,"SELECT ts,status FROM sensor_readings WHERE station=? ORDER BY ts DESC LIMIT 1",d.station),now=Date.now();
     if(prev&&now-prev.ts<1000)return error("Maximum one reading per second per station",429);
     await db(env,"INSERT INTO sensor_readings(ts,station,water_level_cm,flow_lpm,rain_detected,status) VALUES(?,?,?,?,?,?)",now,d.station,d.water_level_cm,d.flow_lpm,d.rain_detected,d.status).run();
     if(ctx?.waitUntil)ctx.waitUntil(Promise.allSettled([routeTelegramAlert(env,d,prev,origin,now)]));
     return json({ok:true,received_at:now,status:d.status});
}
// A raw ADC threshold is independent of calibrated depth/flood risk.
const ADC_ALERT_THRESHOLD=1800;
async function ingestADCAlert(req,env,origin){
 const raw=await req.text();if(raw.length>1024)return error("Payload too large",413);
 let b;try{b=JSON.parse(raw)}catch{return error("Invalid JSON")}
 if(!b||b.station!=="GN-01"||!Number.isInteger(b.water_level_raw)||b.water_level_raw<0||b.water_level_raw>4095)return error("Expected real GN-01 12-bit water ADC (0–4095).");
 const now=Date.now(),adc=b.water_level_raw,high=adc>ADC_ALERT_THRESHOLD;
 const response=(delivery,latch)=>json({ok:true,high,threshold:ADC_ALERT_THRESHOLD,delivery,latched:latch});
 if(!high){
  await db(env,"INSERT INTO adc_alert_state(station,active,delivery,changed_at) VALUES(?,0,'below_threshold',?) ON CONFLICT(station) DO UPDATE SET active=0,delivery='below_threshold',changed_at=excluded.changed_at WHERE adc_alert_state.active=1",b.station,now).run();
  return response("below_threshold",true);
 }
 const prev=await one(env,"SELECT active,delivery FROM adc_alert_state WHERE station=?",b.station);
 if(prev?.active)return response(prev.delivery,prev.delivery!=="pending");
 const relay=await relayRow(env);
 let direct=null;
 if(relay&&!relayOnline(relay,now))return response("relay_offline",false);
 if(!relay){
  if(telegramKeyReady(env))direct=await telegramRow(env);
  if(!direct?.chat_id)return response("not_configured",false);
 }
 // Claim the rising threshold once, even across concurrent tabs or reloads.
 const claimed=await all(env,"INSERT INTO adc_alert_state(station,active,delivery,changed_at) VALUES(?,1,'pending',?) ON CONFLICT(station) DO UPDATE SET active=1,delivery='pending',changed_at=excluded.changed_at WHERE adc_alert_state.active=0 RETURNING station",b.station,now);
 if(!claimed.length)return response("pending",false);
 let delivery;
 const message=telegramADCAlertBody(b.station,adc,ADC_ALERT_THRESHOLD,origin,now);
 try{
  if(relay){await queueRelayJob(env,"live",message,now);delivery="queued"}
  else{await deliverTelegram(env,direct,message,"live");delivery="accepted"}
 }catch{delivery="delivery_failed"}
 // Never silently retry an uncertain send; a below-threshold reading rearms.
 await db(env,"UPDATE adc_alert_state SET delivery=? WHERE station=? AND active=1 AND changed_at=?",delivery,b.station,now).run();
 return response(delivery,true);
}
const files={"/":[ASSETS.page,"text/html; charset=utf-8"],"/main.js":[ASSETS.script,"application/javascript; charset=utf-8"],"/style.css":[ASSETS.styles,"text/css; charset=utf-8"],"/sw.js":[ASSETS.serviceWorker,"application/javascript; charset=utf-8"],"/downloads/GeoNex.ino":[ASSETS.firmware,"text/plain; charset=utf-8"],"/downloads/GeoNex_USB.ino":[ASSETS.usbFirmware,"text/plain; charset=utf-8"],"/downloads/GeoNex_Three_Sensors.ino":[ASSETS.threeSensorFirmware,"text/plain; charset=utf-8"],"/downloads/config.example.h":[ASSETS.configExample,"text/plain; charset=utf-8"],"/downloads/geonex_analysis.py":[ASSETS.analysisPy,"text/plain; charset=utf-8"],"/downloads/geonex_telegram_relay.py":[ASSETS.relayPy,"text/plain; charset=utf-8"],"/downloads/geonex_relay_windows.py":[ASSETS.relayWindowsPy,"text/plain; charset=utf-8"],"/downloads/setup.md":[ASSETS.guide,"text/plain; charset=utf-8"]};
export default {async fetch(req,env={},ctx){
 const u=new URL(req.url),p=u.pathname,uid=req.headers.get("oai-authenticated-user-id"),email=req.headers.get("oai-authenticated-user-email"),isOwner=!!uid&&!!env.GEONEX_OPERATOR_EMAIL&&email?.toLowerCase()===env.GEONEX_OPERATOR_EMAIL.toLowerCase();
 // USB operators may upload authenticated sensor data, but never receive owner privileges.
 const usbEmails=String(env.GEONEX_USB_OPERATOR_EMAILS||"").split(",").map(e=>e.trim().toLowerCase()).filter(Boolean);
 const isUSBOperator=isOwner||!!(uid&&email&&usbEmails.includes(email.trim().toLowerCase()));
 if(req.method==="GET"&&files[p]){let [value,type]=files[p];const headers={"content-type":type,"cache-control":"no-cache","x-content-type-options":"nosniff","referrer-policy":"strict-origin-when-cross-origin"};if(p==="/")headers["permissions-policy"]="serial=(self)";if(p==="/sw.js")headers["service-worker-allowed"]="/";if(p.startsWith("/downloads/"))headers["content-disposition"]='attachment; filename="'+p.split("/").pop()+'"';return new Response(value,{headers})}
 if(!p.startsWith("/api/"))return error("Not found",404);
 if(p==="/api/maps/config"&&req.method==="GET")return json({key:isOwner?env.GEONEX_MAPS_BROWSER_KEY??null:null});
 if(p.startsWith("/api/push/"))return error("Browser notifications have been retired. Telegram is the only alert channel.",410);
 if(!env.DB)return error("SQLite database unavailable.",503);
 try{
   if(p==="/api/ingest"&&req.method==="POST"){
     const key=req.headers.get("X-Device-Key")||"";
     if(!/^[a-f0-9]{64}$/.test(key))return error("Device key required.",401);
     const record=await one(env,"SELECT digest FROM device_keys WHERE id='main'");
     if(!record||record.digest!==await digest(key))return error("Invalid device key.",401);
     return await ingestReading(req,env,ctx,u.origin);
   }
   if(p.startsWith("/api/relay/client/"))return await relayClient(req,env,p);
   if(p==="/api/telegram/connection"&&req.method==="GET")return json(await telegramConnection(env));
   if(!uid)return error("Sign in to the dashboard to view authenticated sensor readings.",403);
   if(req.method!=="GET"&&req.headers.get("origin")!==u.origin)return error("Invalid origin.",403);
   if(p==="/api/usb/adc-alert"&&req.method==="POST"){
     if(!isUSBOperator)return error("Sign in with an authorized USB operator account to send ADC alerts.",403);
     return await ingestADCAlert(req,env,u.origin);
   }
   if(p==="/api/usb/ingest"&&req.method==="POST"){
     if(!isUSBOperator)return error("Sign in with an authorized USB operator account to upload sensor readings.",403);
     return await ingestReading(req,env,ctx,u.origin);
   }
   if(p.startsWith("/api/relay/"))return await relayOwner(req,env,p,isOwner,u.origin);
   if(p.startsWith("/api/telegram/"))return await telegramRoutes(req,env,p,isOwner,u.origin);
   if(p==="/api/health"&&req.method==="GET"){const d=await one(env,"SELECT * FROM sensor_readings ORDER BY ts DESC LIMIT 1"),k=await one(env,"SELECT created_at FROM device_keys WHERE id='main'");return json({ok:true,operator:isOwner,usb_operator:isUSBOperator,paired:!!k,latest:d,online:!!d&&Date.now()-d.ts<60000})}
   if(p==="/api/history"&&req.method==="GET"){const span=Math.min(168,Math.max(1,Number(u.searchParams.get("hours"))||24));const rows=await all(env,"SELECT * FROM sensor_readings WHERE ts>=? ORDER BY ts DESC LIMIT 1500",Date.now()-span*3600000);return json({rows:rows.reverse()})}
   if(p==="/api/device/key"&&req.method==="POST"){
      if(!isOwner)return error("Only the project owner can generate a device key.",403);
      const b=await req.json().catch(()=>null);if(b?.confirmed!==true)return error("Explicit key generation confirmation required.");
      const k=secret();await db(env,"INSERT INTO device_keys(id,digest,created_at) VALUES('main',?,?) ON CONFLICT(id) DO UPDATE SET digest=excluded.digest,created_at=excluded.created_at",await digest(k),Date.now()).run();
      return json({key:k,endpoint:u.origin+"/api/ingest"});
   }
   return error("Endpoint not found",404);
 }catch(e){return error("Server operation failed. Check database and connection.",502)}
}};
