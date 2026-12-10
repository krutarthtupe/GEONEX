import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
const html=fs.readFileSync("app/index.html","utf8"),script=fs.readFileSync("app/main.js","utf8");
const nodes=new Map(),requests=[],serialWrites=[];
class Node {
 constructor(id){this.id=id;this.value=id==="historicalRange"?"24":id==="usbBaud"?"115200":"";this.innerHTML="";this.textContent="";this.validity={valid:true};this.classList={toggle(){},add(){},remove(){}}}
 querySelector(){return new Node("div")}
 setAttribute(name,value){this[name]=value}
 addEventListener(){}
}
for(const m of html.matchAll(/\bid="([^"]+)"/g))nodes.set(m[1],new Node(m[1]));
const document={getElementById:id=>nodes.get(id)||null,querySelector:()=>new Node("direct"),querySelectorAll:()=>[],addEventListener(){}};
let adcPosts=[];
let t=Date.now(),latest=null,posts=0,controller,closed=0,opened=0,selected=0,authorized=true;
class Clock extends Date{static now(){return t}}
const port={
 async open(options){opened++;assert.equal(options.baudRate,Number(nodes.get("usbBaud").value));this.readable=new ReadableStream({start(c){controller=c}});this.writable=new WritableStream({write(bytes){serialWrites.push(new TextDecoder().decode(bytes))}})},
 async close(){closed++}
};
const navigator={serial:{async requestPort(){selected++;return port},addEventListener(){}}};
const context=vm.createContext({document,navigator,window:{scrollTo(){}},location:{search:"?mode=live",origin:"https://site.test"},sessionStorage:{setItem(){},getItem(){}},Date:Clock,URL,URLSearchParams,TextDecoder,TextEncoder,AbortController,Blob,confirm:()=>true,setInterval(){},setTimeout(){},clearTimeout(){},fetch:async(path,options)=>{
 requests.push([path,options?.method||"GET"]);
 if(path==="/api/usb/adc-alert"){const d=JSON.parse(options.body);adcPosts.push(d);const high=d.water_level_raw>1800;return {ok:true,status:200,json:async()=>({ok:true,high,threshold:1800,latched:true,delivery:high?"queued":"below_threshold"})}}
 if(path==="/api/usb/ingest"){posts++;latest={...JSON.parse(options.body),ts:t,status:0};return {ok:true,status:200,json:async()=>({ok:true,received_at:t,status:0})}}
 if(path==="/api/health")return authorized?{ok:true,status:200,json:async()=>({latest,online:!!latest,operator:false,usb_operator:true,paired:false})}:{ok:false,status:403,json:async()=>({error:"Sign in"})};
 return {ok:true,json:async()=>({rows:latest?[latest]:[]})}
}});
vm.runInContext(script,context);
const flush=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r))};
await flush();
assert.equal(nodes.get("usbConnect").disabled,false);
assert.equal(nodes.has("createKey"),false);assert.equal(nodes.has("usbQuickConnect"),false);assert.equal(nodes.get("usbBaud").disabled,false);
await nodes.get("usbConnect").onclick();
assert.equal(selected,1);assert.equal(opened,1);
assert.match(nodes.get("usbState").textContent,/USB CONNECTED/);assert.match(nodes.get("usbConnect").innerHTML,/Disconnect ESP32/);assert.equal(nodes.get("usbBaud").disabled,true);
const valid={station:"GN-01",water_level_cm:1.2,flow_lpm:2.3,rain_detected:1};
const line=d=>"GEONEX "+JSON.stringify(d)+"\r\n";
const send=str=>controller.enqueue(new TextEncoder().encode(str));
send("boot log\n"+line({...valid,station:"DEMO-USB"}));await flush();assert.equal(posts,0);
send(line({...valid,flow_lpm:-1}));await flush();assert.equal(posts,0);
send("x".repeat(550)+line(valid));await flush();assert.equal(posts,0);
const l=line(valid);send(l.slice(0,12));await flush();assert.equal(posts,0);send(l.slice(12));await flush();
assert.equal(posts,1);assert.equal(nodes.get("usbAccepted").textContent,"1");
assert.match(nodes.get("usbStatus").textContent,/readings accepted/);
assert.match(nodes.get("metrics").innerHTML,/1.2/);
nodes.get("usbDry").onclick();await flush();assert.equal(serialWrites.at(-1),"d\n");
nodes.get("usbDepth").value="3.5";nodes.get("usbWet").onclick();await flush();assert.equal(serialWrites.at(-1),"f 3.5\n");
t+=5000;send(line(valid)+line(valid));await flush();assert.equal(posts,2);
nodes.get("mode").onchange({target:{value:"demo"}});await flush();
assert.equal(closed,1);assert.equal(nodes.get("usbConnect").disabled,false);assert.match(nodes.get("usbConnect").innerHTML,/Connect ESP32/);assert.equal(nodes.get("usbBaud").disabled,false);
assert.match(nodes.get("usbStatus").textContent,/switch to Live mode/);assert.equal(posts,2);
await nodes.get("usbConnect").onclick();await flush();assert.equal(selected,2);assert.equal(vm.runInContext("mode",context),"live");nodes.get("usbConnect").onclick();await flush();assert.equal(closed,2);
console.log("PASS: Web Serial user connect, fragmented frames, invalid/overlong/demo rejection, authorized non-owner USB upload, live cards, calibration serial commands, rate limiting, Demo disconnect.");


// Current three-sensor firmware works without server sign-in.
authorized=false;
nodes.get("mode").onchange({target:{value:"live"}});
await flush();
assert.equal(nodes.get("usbConnect").disabled,false);
await nodes.get("usbConnect").onclick();
assert.equal(opened,3);
assert.match(nodes.get("modeLabel").innerHTML,/USB WAITING/);
const current={type:"telemetry",rainDetected:true,rainRaw:1400,waterLevelRaw:1200,waterLevel:null,flowRate:2.4,totalLiters:0.5,flowPulses:18,calibrated:false,status:"UNCALIBRATED",uptimeMs:1000};
const currentLine=d=>JSON.stringify(d)+"\r\n";
t+=1000;
send(currentLine({...current,waterLevel:-1}));await flush();
assert.equal(nodes.get("usbReceived").textContent,"0");
const json=currentLine(current);
send(json.slice(0,49));await flush();send(json.slice(49));await flush();
assert.equal(nodes.get("usbReceived").textContent,"1");
assert.match(nodes.get("metrics").innerHTML,/Water level \(raw\)/);
assert.match(nodes.get("metrics").innerHTML,/1200.0/);
assert.match(nodes.get("metrics").innerHTML,/2.4/);
assert.match(nodes.get("metrics").innerHTML,/WET/);
assert.match(nodes.get("modeLabel").innerHTML,/USB LIVE/);
assert.match(nodes.get("riskPanel").innerHTML,/Relative signal is not depth/);
assert.equal(posts,2);assert.equal(adcPosts.length,0); // unsigned raw USB has no alert authorization
nodes.get("usbDry").onclick();await flush();assert.equal(serialWrites.at(-1),"d\n");
nodes.get("usbWet").onclick();await flush();assert.equal(serialWrites.at(-1),"f\n");
t+=1000;send(currentLine({...current,waterLevel:80,calibrated:true,status:"HIGH",uptimeMs:2000}));await flush();
assert.equal(nodes.get("usbReceived").textContent,"2");
assert.match(nodes.get("metrics").innerHTML,/Water level \(relative\)/);
assert.match(nodes.get("metrics").innerHTML,/80.0<small>%/);
assert.match(nodes.get("sensorTable").innerHTML,/Water level \(relative\)/);
assert.match(nodes.get("mainChart").innerHTML,/Water level \(relative\)/);
assert.doesNotMatch(nodes.get("riskPanel").innerHTML,/risk-state">CRITICAL/);
assert.equal(posts,2);
t+=16000;vm.runInContext("render()",context);
assert.match(nodes.get("modeLabel").innerHTML,/USB WAITING/);
nodes.get("usbConnect").onclick();await flush();assert.equal(closed,3);
console.log("PASS: unsigned direct USB; current firmware JSON, raw ADC then relative %, flow/rain, local charts, calibration, no incorrect cm history or Telegram, stale/disconnect.");

authorized=true;await vm.runInContext("refresh()",context);await flush();
nodes.get("usbBaud").value="57600";await nodes.get("usbConnect").onclick();await flush();assert.equal(opened,4);assert.match(nodes.get("usbLinkRate").textContent,/57600 baud/);
t+=1000;send(currentLine({...current,waterLevelRaw:1800}));await flush();assert.equal(adcPosts.length,1);
assert.match(nodes.get("sensorCards").innerHTML,/BELOW ADC LIMIT/);
t+=1000;send(currentLine({...current,waterLevelRaw:1900}));await flush();assert.equal(adcPosts.length,2);
assert.match(nodes.get("sensorCards").innerHTML,/ADC WARNING/);assert.match(nodes.get("riskPanel").innerHTML,/WARNING — ADC > 1800/);
assert.match(nodes.get("usbStatus").textContent,/queued for Telegram relay/);
t+=1000;send(currentLine({...current,waterLevelRaw:2000}));await flush();assert.equal(adcPosts.length,2);
t+=1000;send(currentLine({...current,waterLevelRaw:1800}));await flush();assert.equal(adcPosts.length,3);
t+=1000;send(currentLine({...current,waterLevelRaw:1900,waterLevel:80,calibrated:true}));await flush();assert.equal(adcPosts.length,4);
assert.match(nodes.get("sensorCards").innerHTML,/ADC WARNING/);assert.equal(posts,2);
nodes.get("usbConnect").onclick();await flush();assert.equal(closed,4);
console.log("PASS: authorized raw USB ADC alert, >1800, rearm at equality, no duplicate uploads, calibrated percent independent, legacy history unchanged.");

// Unsupported browser: the option remains visible and provides actionable guidance.
context.navigator.serial=undefined;vm.runInContext("render()",context);
assert.equal(nodes.get("usbConnect").disabled,false);
await nodes.get("usbConnect").onclick();assert.match(nodes.get("usbStatus").textContent,/desktop Chrome or Edge/);
console.log("PASS: one-click direct-connect option; native COM picker, Demo-to-Live transition, unsupported browser help.");
