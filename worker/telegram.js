// Encoding helpers for the encrypted bot credential.
const te=new TextEncoder();
const b64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
const unb64=s=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")),c=>c.charCodeAt(0));
// Telegram Bot API: credentials encrypted at rest, owner-only pairing and dispatch.
function telegramKeyReady(env){try{return unb64(env.GEONEX_TELEGRAM_ENCRYPTION_KEY||"").length===32}catch{return false}}
async function telegramKey(env){if(!telegramKeyReady(env))throw Error("Telegram encryption is not configured.");return crypto.subtle.importKey("raw",unb64(env.GEONEX_TELEGRAM_ENCRYPTION_KEY),"AES-GCM",false,["encrypt","decrypt"])}
async function sealTelegramToken(env,token){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:te.encode("geonex-telegram-v1")},await telegramKey(env),te.encode(token));
 return b64u(iv)+"."+b64u(cipher);
}
async function openTelegramToken(env,cipher){
 const [iv,body]=cipher.split(".");
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv),additionalData:te.encode("geonex-telegram-v1")},await telegramKey(env),unb64(body));
 return new TextDecoder().decode(plain);
}
class TelegramApiError extends Error{
 constructor(code,message){super(message);this.code=code;}
}
// Record only a fixed error category; never log a credential, URL, response body,
 // or the raw exception (some runtimes include the request URL in errors).
function telegramTransportCategory(e){
 const detail=String(e?.message||"")+" "+String(e?.cause?.code||"");
 if(/disallow|denied|forbidden|blocked|not allowed|policy|prohibited/i.test(detail))return "policy";
 if(e?.name==="AbortError"||/timeout|timed out|ETIMEDOUT/i.test(detail))return "timeout";
 if(/DNS|ENOTFOUND|EAI_AGAIN|resolve host/i.test(detail))return "dns";
 if(/certificate|TLS|SSL/i.test(detail))return "tls";
 if(/connection|ECONN|network|fetch failed/i.test(detail))return "connection";
 return "unknown";
}
async function telegramRequest(token,method,body,verb){
 const c=new AbortController(),timer=setTimeout(()=>c.abort(),9000);
 try{
  const url=new URL("https://api.telegram.org/bot"+token+"/"+method);
  const options={method:verb,redirect:"error",signal:c.signal};
  if(verb==="POST"){options.headers={"content-type":"application/json"};options.body=JSON.stringify(body);}
  const res=await fetch(url.toString(),options);
  let x;
  try{x=await res.json()}catch{throw new TelegramApiError("http_"+res.status,"Telegram API returned an unexpected HTTP response ("+res.status+").")}
  return {res,x};
 }finally{clearTimeout(timer)}
}
async function telegramApi(token,method,body={}){
 if(!/^\d{5,20}:[A-Za-z0-9_-]{25,100}$/.test(token))throw new TelegramApiError("token_format","Invalid bot token format.");
 let res,x;
 try{
  ({res,x}=await telegramRequest(token,method,body,"POST"));
 }catch(e){
  if(e instanceof TelegramApiError)throw e;
  const category=telegramTransportCategory(e);
  console.warn("Telegram transport failed",method,"POST",category);
  // Telegram supports both verbs. Retry parameter-free, read-only validation
  // calls once using GET; never retry message delivery or an explicit denial.
  if(category!=="policy"&&category!=="tls"&&(method==="getMe"||method==="getWebhookInfo")){
   try{({res,x}=await telegramRequest(token,method,{},"GET"));}
   catch(second){
    if(second instanceof TelegramApiError)throw second;
    console.warn("Telegram transport failed",method,"GET",telegramTransportCategory(second));
    throw new TelegramApiError("network","Telegram API could not be reached from the dashboard server. The connection was not verified.");
   }
  }else throw new TelegramApiError("network","Telegram API could not be reached from the dashboard server. The connection was not verified.");
 }
 if(!res.ok||!x?.ok){
   const status=x?.error_code||res.status;
   if(status===401||status===404)throw new TelegramApiError("token_rejected","Telegram rejected the bot token or bot was not found.");
   if(status===409)throw new TelegramApiError("webhook","This bot is already using a webhook or another polling service. Use a dedicated GeoNex bot.");
   if(status===403)throw new TelegramApiError("forbidden",method==="sendMessage"?"Telegram blocked delivery. Open the bot and unblock it.":"Telegram denied access to the bot API.");
   if(status===429)throw new TelegramApiError("rate_limit","Telegram rate limit reached. Try again later.");
   throw new TelegramApiError("http_"+status,"Telegram rejected the request (HTTP "+status+").");
 }
 return x.result;
}
const telegramRow=env=>one(env,"SELECT * FROM telegram_config WHERE id='main'");
const telegramPairCode=()=>secret().slice(0,32);
const telegramStatus=r=>({configured:!!r,botUsername:r?.bot_username||null,paired:!!r?.chat_id,pairingExpires:r?.pair_expires||null,lastSentAt:r?.last_sent_at||null,lastStatus:r?.last_status||null});
function telegramPairLink(username,code){return "https://t.me/"+username+"?start="+code}
const runtimeTelegramToken=env=>typeof env.GEONEX_TELEGRAM_BOT_TOKEN==="string"?env.GEONEX_TELEGRAM_BOT_TOKEN.trim():"";
async function verifyTelegramBot(token){
 const bot=await telegramApi(token,"getMe");
 if(!bot?.is_bot||!/^\w{5,32}$/.test(bot.username||""))throw new TelegramApiError("invalid_bot","Telegram did not return a valid bot.");
 const wh=await telegramApi(token,"getWebhookInfo");
 if(wh?.url)throw new TelegramApiError("webhook","This bot already has a webhook. Create a dedicated GeoNex bot instead.");
 return bot;
}
// Provision a supplied runtime secret once. Public status contains no credential,
// username, pairing code, or chat identifier; only its coarse connection state.
async function telegramConnection(env){
 const token=runtimeTelegramToken(env);
 if(!token)return {state:"not_configured"};
 if(!telegramKeyReady(env))return {state:"unavailable"};
 const fingerprint=await digest(token),r=await telegramRow(env);
 if(r){try{return {state:await openTelegramToken(env,r.token_cipher)===token?"connected":"another_bot"}}catch{return {state:"unavailable"}}}
 const prior=await one(env,"SELECT fingerprint,state,attempted_at FROM telegram_bootstrap WHERE id='main'");
 if(prior?.fingerprint===fingerprint&&prior.state!=="validation_failed"){
  return {state:prior.state==="connected"?"disconnected":prior.state==="validating"&&Date.now()-prior.attempted_at>60000?"validation_failed":prior.state};
 }
 const claim=await all(env,"INSERT INTO telegram_bootstrap(id,fingerprint,state,attempted_at) VALUES('main',?,'validating',?) ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,state='validating',attempted_at=excluded.attempted_at WHERE telegram_bootstrap.fingerprint<>excluded.fingerprint OR telegram_bootstrap.state='validation_failed' RETURNING id",fingerprint,Date.now());
 if(!claim.length)return {state:"validating"};
 try{
   const bot=await verifyTelegramBot(token),cipher=await sealTelegramToken(env,token);
   await db(env,"INSERT INTO telegram_config(id,token_cipher,bot_username) VALUES('main',?,?) ON CONFLICT(id) DO NOTHING",cipher,bot.username).run();
   await db(env,"UPDATE telegram_bootstrap SET state='connected' WHERE id='main' AND fingerprint=?",fingerprint).run();
   const current=await telegramRow(env);
   return {state:current&&await openTelegramToken(env,current.token_cipher)===token?"connected":"another_bot"};
 }catch(e){
   const code=e instanceof TelegramApiError&&/^(token_format|token_rejected|network|webhook|forbidden|rate_limit|invalid_bot|http_[0-9]{3})$/.test(e.code)?e.code:"server";
   const state="validation_failed_"+code;
   await db(env,"UPDATE telegram_bootstrap SET state=? WHERE id='main' AND fingerprint=?",state,fingerprint).run();
   return {state};
 }
}
async function telegramRoutes(req,env,p,isOwner,origin){
 if(!isOwner)return error("Sign in as the project owner to manage Telegram alerts.",403);
 if(!telegramKeyReady(env))return error("Telegram server encryption is not configured.",503);
 if(p==="/api/telegram/status"&&req.method==="GET"){
  const runtime=await telegramConnection(env);
  return json({...telegramStatus(await telegramRow(env)),runtimeConfigured:!!runtimeTelegramToken(env),runtimeState:runtime.state});
 }
 if(req.method!=="POST")return error("Endpoint not found",404);
 const b=await req.json().catch(()=>null);
 if(!b)return error("Invalid request.");
 try{
  if(p==="/api/telegram/connect"||p==="/api/telegram/connect-configured"){
    const token=p==="/api/telegram/connect-configured"?runtimeTelegramToken(env):typeof b.token==="string"?b.token.trim():"";
    if(!/^\d{5,20}:[A-Za-z0-9_-]{25,100}$/.test(token))return error("Paste a valid BotFather token.");
    if(await telegramRow(env)&&b.confirmed!==true)return error("Confirm replacement of the current bot first.",409);
    const bot=await verifyTelegramBot(token);
    const code=telegramPairCode(),expires=Date.now()+15*60*1000,cipher=await sealTelegramToken(env,token);
    await db(env,"INSERT INTO telegram_config(id,token_cipher,bot_username,pair_hash,pair_expires) VALUES('main',?,?,?,?) ON CONFLICT(id) DO UPDATE SET token_cipher=excluded.token_cipher,bot_username=excluded.bot_username,pair_hash=excluded.pair_hash,pair_expires=excluded.pair_expires,chat_id=NULL,last_test_at=NULL,last_sent_at=NULL,last_status=NULL",cipher,bot.username,await digest(code),expires).run();
    if(token===runtimeTelegramToken(env))await db(env,"INSERT INTO telegram_bootstrap(id,fingerprint,state,attempted_at) VALUES('main',?,'connected',?) ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,state='connected',attempted_at=excluded.attempted_at",await digest(token),Date.now()).run();
    return json({configured:true,botUsername:bot.username,paired:false,pairingExpires:expires,pairingLink:telegramPairLink(bot.username,code)});
  }
  const r=await telegramRow(env);
  if(!r)return error("Connect a Telegram bot first.",404);
  if(p==="/api/telegram/new-pairing"){
    if(r.chat_id)return error("A chat is already paired. Disconnect or replace the bot to pair a different chat.",409);
    const code=telegramPairCode(),expires=Date.now()+15*60*1000;
    await db(env,"UPDATE telegram_config SET pair_hash=?,pair_expires=? WHERE id='main' AND token_cipher=?",await digest(code),expires,r.token_cipher).run();
    return json({...telegramStatus(r),pairingExpires:expires,pairingLink:telegramPairLink(r.bot_username,code)});
  }
  if(p==="/api/telegram/pair"){
    if(r.chat_id)return json(telegramStatus(r));
    if(!r.pair_hash||r.pair_expires<Date.now())return error("Pairing link expired. Generate a new link.",409);
    const token=await openTelegramToken(env,r.token_cipher);
    let offset;
    for(let page=0;page<3;page++){
     const updates=await telegramApi(token,"getUpdates",{...(offset===undefined?{}:{offset}),limit:100,timeout:0,allowed_updates:["message"]});
     if(!Array.isArray(updates))throw Error("Telegram returned an invalid update response.");
     for(const item of updates){
       const m=item?.message;
       if(m?.chat?.type!=="private"||!Number.isSafeInteger(m.chat.id)||m.chat.id<=0||typeof m.text!=="string")continue;
       const match=m.text.match(/^\/start ([a-f0-9]{32})$/);
       if(!match||await digest(match[1])!==r.pair_hash)continue;
       if(r.pair_expires<Date.now())return error("Pairing link expired. Generate a new link.",409);
       const changed=await all(env,"UPDATE telegram_config SET chat_id=?,pair_hash=NULL,pair_expires=NULL WHERE id='main' AND token_cipher=? AND pair_hash=? AND chat_id IS NULL RETURNING id",String(m.chat.id),r.token_cipher,r.pair_hash);
       if(!changed.length)return error("Pairing configuration changed. Refresh and retry.",409);
       return json(telegramStatus(await telegramRow(env)));
     }
     if(updates.length<100)break;
     offset=Number(updates[updates.length-1]?.update_id)+1;
     if(!Number.isSafeInteger(offset))break;
    }
    return error("No matching Start message yet. Open the pairing link in Telegram, press Start, then Verify pairing.",409);
  }
  if(p==="/api/telegram/test"){
    if(b.confirmed!==true)return error("Confirm sending the test first.");
    if(!r.chat_id)return error("Pair your private Telegram chat first.",409);
    const now=Date.now();
    const claim=await all(env,"UPDATE telegram_config SET last_test_at=? WHERE id='main' AND token_cipher=? AND chat_id=? AND (last_test_at IS NULL OR last_test_at<=?) RETURNING id",now,r.token_cipher,r.chat_id,now-30000);
    if(!claim.length)return error("Allow 30 seconds between test alerts, or refresh pairing.",429);
    await deliverTelegram(env,r,"GeoNex | TEST ALERT\nPanvel Flood Intelligence\nTelegram connection test only — NOT a real flood warning.\nDashboard: "+origin+"/?view=alerts","test");
    return json({accepted:true,lastSentAt:Date.now()});
  }
  if(p==="/api/telegram/disconnect"){
    if(b.confirmed!==true)return error("Confirm disconnecting Telegram alerts.");
    await db(env,"DELETE FROM telegram_config WHERE id='main' AND token_cipher=?",r.token_cipher).run();
    return json({configured:false,paired:false});
  }
  return error("Endpoint not found",404);
 }catch(e){return error(e?.message&&/^(Telegram |Invalid bot |This bot |This is |Pairing )/.test(e.message)?e.message:"Telegram operation failed. Check configuration and retry.",502)}
}
async function deliverTelegram(env,r,message,kind){
 try{
   const token=await openTelegramToken(env,r.token_cipher);
   const sent=await telegramApi(token,"sendMessage",{chat_id:r.chat_id,text:message,link_preview_options:{is_disabled:true}});
   if(!sent?.message_id)throw Error("Telegram did not confirm the message.");
   await db(env,"UPDATE telegram_config SET last_sent_at=?,last_status=? WHERE id='main' AND token_cipher=? AND chat_id=?",Date.now(),kind==="test"?"Test accepted by Telegram":"Live alert accepted by Telegram",r.token_cipher,r.chat_id).run();
 }catch(e){
   await db(env,"UPDATE telegram_config SET last_status=? WHERE id='main' AND token_cipher=? AND chat_id=?",kind==="test"?"Test delivery failed":"Live alert delivery failed",r.token_cipher,r.chat_id).run();
   throw e;
 }
}
function telegramAlertBody(d,origin,receivedAt){
 const severity=d.status===2?"CRITICAL":"WARNING";
 const measured=(label,value,unit)=>Number.isFinite(value)?label+": "+value.toFixed(1)+" "+unit:null;
 const time=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"medium",hour12:false}).format(new Date(receivedAt));
 return ["GeoNex | "+severity+" FLOOD ALERT","Panvel Flood Intelligence","Station: "+d.station,"Time (IST): "+time,measured("Water level",d.water_level_cm,"cm"),measured("Water flow rate",d.flow_lpm,"L/min"),d.rain_detected===null?null:"Rain sensor: "+(d.rain_detected===1?"WET":"DRY"),"Prototype threshold exceeded. Verify field conditions; follow official guidance.","Dashboard: "+origin+"/?view=alerts"].filter(Boolean).join("\n");

}

function telegramADCAlertBody(station,adc,threshold,origin,receivedAt){
 const time=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"medium",hour12:false}).format(new Date(receivedAt));
 return ["GeoNex | WATER LEVEL ADC WARNING","Panvel Flood Intelligence","Station: "+station,"Time (IST): "+time,"Water level: "+adc.toFixed(1)+" ADC","Configured threshold: > "+threshold.toFixed(1)+" ADC","Prototype sensor threshold exceeded (raw ADC, not measured depth). Inspect the monitored location.","Dashboard: "+origin+"/?view=alerts"].join("\n");
}

async function publishTelegramAlert(env,d,previous,origin,receivedAt){
 if(!telegramKeyReady(env)||!(d.status===1||d.status===2)||d.status===previous?.status)return;
 const r=await telegramRow(env);if(!r?.chat_id)return;
 await deliverTelegram(env,r,telegramAlertBody(d,origin,receivedAt),"live");
}
