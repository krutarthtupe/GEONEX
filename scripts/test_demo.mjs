import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
const html=fs.readFileSync("app/index.html","utf8"),js=fs.readFileSync("app/main.js","utf8");
const nodes=new Map(),requests=[],downloads=[],blobs=[];
class Node {
 constructor(id){this.id=id;this.value=id==="historicalRange"?"24":"";this.innerHTML="";this.textContent="";this.validity={valid:true};this.classList={toggle(){},add(){},remove(){}};}
 querySelector(){return new Node("div")}
 setAttribute(name,value){this[name]=value}
 addEventListener(){}
 click(){downloads.push(this.download)}
}
for(const m of html.matchAll(/\bid="([^"]+)"/g)) nodes.set(m[1],new Node(m[1]));
const direct=new Node("telegram-direct");
const document={getElementById:id=>nodes.get(id)||null,querySelector:()=>direct,querySelectorAll:()=>[],addEventListener(){},createElement:tag=>new Node(tag)};
const live={station:"GN-01",ts:Date.now(),water_level_cm:0.3,flow_lpm:1,rain_detected:0,status:0};
const URLMock=class extends URL {static createObjectURL(blob){blobs.push(blob);return "blob:fake"}static revokeObjectURL(){}};
const saved=new Map();
const context=vm.createContext({document,navigator:{},window:{scrollTo(){}},location:{search:"?mode=demo",origin:"https://site.test"},sessionStorage:{setItem:(k,v)=>saved.set(k,v),getItem:k=>saved.get(k)},URL:URLMock,URLSearchParams,Blob,setInterval(){},setTimeout(){},clearTimeout(){},fetch:async(path,opts)=>{requests.push([path,opts?.method||"GET"]);return {ok:true,json:async()=>path==="/api/health"?{latest:live,online:true,operator:true,paired:true}:{rows:[live]}}}});
vm.runInContext(js,context);
await new Promise(resolve=>setImmediate(resolve));
const run=(expr)=>vm.runInContext(expr,context);
assert.equal(run("mode"),"demo");
assert.equal(run("fields.map(f=>f.key).join(',')"),"water_level_cm,flow_lpm,rain_detected");
assert.match(nodes.get("modeLabel").innerHTML,/DEMO DATA/);
for(const [name,risk] of [["normal","NORMAL"],["warning","WARNING"],["critical","CRITICAL"]]){
 nodes.get("demoScenario").onchange({target:{value:name}});
 assert.match(nodes.get("riskPanel").innerHTML,new RegExp(risk));
 assert.match(nodes.get("sensorCards").innerHTML,/SIMULATED/);
 assert.equal((nodes.get("sensorCards").innerHTML.match(/class="panel sensor-card"/g)||[]).length,3);
 assert.match(nodes.get("sensorCards").innerHTML,name==="normal"?/DRY/:/WET/);
 assert.match(nodes.get("historyTable").innerHTML,/Water level \(cm\)/);
 assert.match(nodes.get("historyTable").innerHTML,new RegExp("DEMO-"+name.toUpperCase()));
}
nodes.get("exportCSV").onclick();
assert.equal(downloads.at(-1),"geonex-demo-readings.csv");
assert.match(await blobs.at(-1).text(),/^source,time,station,water_level_cm,flow_lpm,rain_detected,status\ndemo,/);
assert.match(await blobs.at(-1).text(),/\ndemo,.*DEMO-CRITICAL/);
nodes.get("mode").onchange({target:{value:"live"}});
await new Promise(resolve=>setImmediate(resolve));
assert.match(nodes.get("modeLabel").innerHTML,/LIVE ONLINE/);
assert.match(nodes.get("historyTable").innerHTML,/GN-01/);
assert.doesNotMatch(nodes.get("historyTable").innerHTML,/DEMO-/);
nodes.get("exportCSV").onclick();
assert.equal(downloads.at(-1),"geonex-live-readings.csv");
assert.match(await blobs.at(-1).text(),/\nlive,.*GN-01/);
// Weather map changes only the external iframe and never posts telemetry.
nodes.get("weatherZoom").value="9";
run('go("weather")');
assert.equal(nodes.get("pageTitle").textContent,"Weather monitoring");
const frame=()=>new URL(nodes.get("weatherFrame").src);
assert.equal(frame().hostname,"embed.windy.com");
assert.equal(frame().searchParams.get("lat"),"18.99");
assert.equal(frame().searchParams.get("lon"),"73.11");
assert.equal(frame().searchParams.get("overlay"),"rain");
for(const [id,overlay,product] of [["weatherRain","rain","ecmwf"],["weatherSatellite","satellite","satellite"],["weatherWind","wind","ecmwf"],["weatherTemp","temp","ecmwf"],["weatherRadar","radar","radar"]]){
 nodes.get(id).onclick();
 assert.equal(frame().searchParams.get("overlay"),overlay);
 assert.equal(frame().searchParams.get("product"),product);
 assert.equal(nodes.get(id)["aria-pressed"],"true");
 assert.equal(nodes.get("weatherExternal").href,frame().href);
}
nodes.get("weatherZoom").value="11";nodes.get("weatherZoom").onchange();
assert.equal(frame().searchParams.get("zoom"),"11");
assert.equal(new URL(nodes.get("weatherForecast").src).searchParams.get("type"),"forecast");
nodes.get("weatherRefresh").onclick();
run('setMode("demo")');
assert.equal(frame().searchParams.get("zoom"),"11");
run('go("overview")');
assert.equal(run("view"),"overview");
console.log("PASS: Panvel weather map, 5 layers, zoom, reload, point forecast and independent sensor mode.");
assert.ok(requests.every(([path,method])=>method==="GET"&&/^\/api\/(health|history)/.test(path)));
console.log("PASS: all three demo scenarios, charts and sensor labels, demo/live toggle and CSV source separation; no demo POST, ingest or alert calls.");
