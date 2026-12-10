// Local, operator-controlled notification transport. Only relay-authenticated
// clients can claim a short-lived alert; no Telegram credential leaves the client.
const relayRow=env=>one(env,"SELECT * FROM relay_config WHERE id='main'");
const relayOnline=(r,now=Date.now())=>!!(r?.paired&&r.last_seen_at&&now-r.last_seen_at<25000);
async function expireRelayJobs(env,now=Date.now()){
 await db(env,"UPDATE relay_jobs SET status='expired',finished_at=?,result='Expired before delivery' WHERE status='queued' AND expires_at<=?",now,now).run();
 await db(env,"UPDATE relay_jobs SET status='failed',finished_at=?,result='Relay disconnected before confirming delivery' WHERE status='claimed' AND lease_expires<=?",now,now).run();
}
async function relayStatus(env){
 const r=await relayRow(env);await expireRelayJobs(env);
 const latest=await one(env,"SELECT id,kind,status,created_at,finished_at,result FROM relay_jobs ORDER BY created_at DESC,rowid DESC LIMIT 1");
 const pending=(await one(env,"SELECT count(*) AS n FROM relay_jobs WHERE status IN ('queued','claimed')")).n;
 return {configured:!!r,keyCreatedAt:r?.created_at??null,online:relayOnline(r),paired:!!r?.paired,botUsername:r?.bot_username||null,lastSeenAt:r?.last_seen_at||null,pending,latest};
}
async function queueRelayJob(env,kind,body,now=Date.now()){
 await expireRelayJobs(env,now);
 // Bounded queue and retention: no old or unconfirmed warning is silently replayed.
 await db(env,"DELETE FROM relay_jobs WHERE finished_at IS NOT NULL AND finished_at<?",now-7*86400000).run();
 const count=(await one(env,"SELECT count(*) AS n FROM relay_jobs WHERE status IN ('queued','claimed')")).n;
 if(count>=100)throw Error("Relay queue capacity exceeded");
 const id=secret().slice(0,32);
 await db(env,"INSERT INTO relay_jobs(id,kind,body,status,created_at,expires_at) VALUES(?,?,?,'queued',?,?)",id,kind,body,now,now+(kind==="test"?180000:600000)).run();
 return id;
}
async function relayClient(req,env,p){
 if(req.method!=="POST")return error("Use POST",405);
 const key=req.headers.get("X-Relay-Key")||"";
 if(!/^[a-f0-9]{64}$/.test(key))return error("Relay key required.",401);
 const r=await relayRow(env);
 if(!r||await digest(key)!==r.key_digest)return error("Invalid or replaced relay key.",401);
 if(p==="/api/relay/client/verify")return json({accepted:true});
 const raw=await req.text();if(raw.length>4096)return error("Payload too large.",413);
 let b;try{b=JSON.parse(raw)}catch{return error("Invalid JSON")}
 const now=Date.now();
 if(p==="/api/relay/client/heartbeat"){
  if(!b||typeof b.paired!=="boolean"||!/^\w{5,32}$/.test(b.botUsername||""))return error("Bot username and pairing state required.");
  await db(env,"UPDATE relay_config SET last_seen_at=?,bot_username=?,paired=? WHERE id='main' AND key_digest=?",now,b.botUsername,b.paired?1:0,r.key_digest).run();
  return json({accepted:true});
 }
 if(p==="/api/relay/client/claim"){
  if(!r.paired)return error("Pair the Telegram bot before claiming alerts.",409);
  await db(env,"UPDATE relay_config SET last_seen_at=? WHERE id='main' AND key_digest=?",now,r.key_digest).run();
  await expireRelayJobs(env,now);
  const lease=secret().slice(0,32);
  const claimed=await all(env,"UPDATE relay_jobs SET status='claimed',lease=?,lease_expires=? WHERE id=(SELECT id FROM relay_jobs WHERE status='queued' AND expires_at>? ORDER BY created_at,rowid LIMIT 1) AND status='queued' AND EXISTS(SELECT 1 FROM relay_config WHERE id='main' AND key_digest=?) RETURNING id,kind,body,lease",lease,now+45000,now,r.key_digest);
  return json({job:claimed[0]||null});
 }
 if(p==="/api/relay/client/ack"){
  if(!b||!(/^[a-f0-9]{32}$/).test(b.id||"")||!(/^[a-f0-9]{32}$/).test(b.lease||"")||typeof b.accepted!=="boolean")return error("Invalid job acknowledgement.");
  const result=b.accepted?"Telegram accepted the message; check your phone":({network:"PC could not reach Telegram",rejected:"Telegram rejected the message",unconfirmed:"Delivery result was not confirmed"}[b.reason]||"Delivery failed");
  const changed=await all(env,"UPDATE relay_jobs SET status=?,finished_at=?,result=? WHERE id=? AND lease=? AND status='claimed' AND lease_expires>? AND EXISTS(SELECT 1 FROM relay_config WHERE id='main' AND key_digest=?) RETURNING id",b.accepted?"sent":"failed",now,result,b.id,b.lease,now,r.key_digest);
  if(!changed.length){
    const old=await one(env,"SELECT status FROM relay_jobs WHERE id=? AND lease=?",b.id,b.lease);
    if(old&&old.status===(b.accepted?"sent":"failed"))return json({accepted:true});
    return error("Claim expired or does not match; do not resend.",409);
  }
  return json({accepted:true});
 }
 return error("Unknown relay endpoint",404);
}
async function relayOwner(req,env,p,isOwner,origin){
 if(!isOwner)return error("Sign in as project owner to manage PC relay.",403);
 if(p==="/api/relay/status"&&req.method==="GET")return json(await relayStatus(env));
 if(req.method!=="POST")return error("Use POST",405);
 const b=await req.json().catch(()=>null);
 if(b?.confirmed!==true)return error("Explicit confirmation required.");
 if(p==="/api/relay/key"||p==="/api/relay/pair-pc"){
  const local=p==="/api/relay/pair-pc";
  if(local&&(typeof b.keyDigest!=="string"||!/^[a-f0-9]{64}$/.test(b.keyDigest)))return error("Enter the 64-character PC setup code.");
  const key=local?null:secret(),keyDigest=local?b.keyDigest:await digest(key),now=Date.now();
  await db(env,"INSERT INTO relay_config(id,key_digest,created_at) VALUES('main',?,?) ON CONFLICT(id) DO UPDATE SET key_digest=excluded.key_digest,created_at=excluded.created_at,last_seen_at=NULL,bot_username=NULL,paired=0,last_test_at=NULL",keyDigest,now).run();
  await db(env,"UPDATE relay_jobs SET status='expired',finished_at=?,result='Relay key replaced' WHERE status IN ('queued','claimed')",now).run();
  return json(local?{pairedPC:true,createdAt:now}:{key});
 }
 if(p==="/api/relay/disable"){
  await db(env,"DELETE FROM relay_config WHERE id='main'").run();
  await db(env,"UPDATE relay_jobs SET status='expired',finished_at=?,result='PC relay disabled' WHERE status IN ('queued','claimed')",Date.now()).run();
  return json({disabled:true});
 }
 if(p==="/api/relay/test"){
  const r=await relayRow(env),now=Date.now();
  if(!relayOnline(r,now))return error("Start the PC relay and pair the Telegram chat first.",409);
  const claim=await all(env,"UPDATE relay_config SET last_test_at=? WHERE id='main' AND key_digest=? AND (last_test_at IS NULL OR last_test_at<=?) RETURNING id",now,r.key_digest,now-30000);
  if(!claim.length)return error("Wait 30 seconds between test alerts.",429);
  const id=await queueRelayJob(env,"test","GeoNex | TEST ALERT\nPanvel Flood Intelligence\nPC relay connection test only — NOT a real flood warning.\nDashboard: "+origin+"/?view=alerts",now);
  return json({queued:true,id});
 }
 return error("Unknown relay endpoint.",404);
}
async function routeTelegramAlert(env,d,previous,origin,receivedAt){
 if(!(d.status===1||d.status===2)||d.status===previous?.status)return;
 // Enabling relay selects it instead of cloud delivery, never both.
 if(await relayRow(env)){
   await queueRelayJob(env,"live",telegramAlertBody(d,origin,receivedAt),receivedAt);
   return;
 }
 await publishTelegramAlert(env,d,previous,origin,receivedAt);
}
