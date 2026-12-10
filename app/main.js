"use strict";
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const icon=n=>'<svg><use href="#i-'+n+'"/></svg>';
const fmt=(v,n=1)=>Number.isFinite(v)?v.toFixed(n):"—";
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const time=t=>new Date(t).toLocaleString("en-IN",{hour:"2-digit",minute:"2-digit",timeZone:"Asia/Kolkata",hour12:false});
const tsFull=t=>new Date(t).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"});
const fields=[
 {key:"water_level_cm",title:"Water level",unit:"cm",icon:"drop",id:"S1",model:"Water Level Sensor",place:"Drain chamber / low point",desc:"Measures the water level relative to a calibrated zero. Calibrate the actual sensor before reporting cm."},
 {key:"flow_lpm",title:"Water flow rate",unit:"L/min",icon:"flow",id:"S2",model:"Water Flow Sensor",place:"Inline at prototype outlet pipe",desc:"Measures flow from calibrated pulse count or the actual meter output. Low flow alone does not prove a blockage."},
 {key:"rain_detected",title:"Rain detection",unit:"",icon:"rain",id:"S3",model:"Rain Sensor",place:"Open, exposed test area",desc:"Detects wet/dry plate conditions. It does not measure rainfall intensity or total precipitation."}
];
const titles={overview:["Overview","Situation overview","Monitor water level, water flow rate and rain detection."],gis:["GIS map","Panvel GIS flood mapping","Connect satellite terrain and import your surveyed drainage layers."],weather:["Weather map","Weather monitoring","Explore Panvel rainfall, radar, satellite imagery and independent weather forecasts."],sensors:["Sensor network","Sensor monitoring network","Inspect actual measurement locations and live sensor availability."],simulation:["Simulation","Hydraulic simulation","Calculate hydraulic estimates from your inputs and import EPA SWMM results."],history:["History & analysis","Historical data & analysis","Review sensor time series, export CSV and analyze observations with Python."],alerts:["Telegram alerts","Telegram bot notifications","Connect your bot, pair your private chat and test Telegram delivery."],integrations:["Sensor setup","Sensor calibration & software integrations","Calibrate ESP32 sensors and work with Arduino IDE, Python, QGIS and SWMM."]};
let mode="live",scenario="warning",view="overview",latest=null,liveRows=[],health=null,serverError="",busy=false;
const unknown={station:"—",water_level_cm:null,flow_lpm:null,rain_detected:null,status:-1,ts:null};
// Existing prototype depth thresholds; confirm these are within the calibrated sensor range.
const ADC_ALERT_THRESHOLD=1800;
function risk(d){if(d.source==="usb-relative"&&Number.isFinite(d.water_level_raw))return d.water_level_raw>ADC_ALERT_THRESHOLD?1:0;if(!Number.isFinite(d.water_level_cm))return -1;return d.water_level_cm>=8?2:d.water_level_cm>=3?1:0}
const statusName=s=>s===2?"CRITICAL":s===1?"WARNING":s===0?"NORMAL":"NO DATA";
const statusClass=s=>s===2?"critical":s===1?"warning":s===0?"normal":"unknown";
const demoPresets={
 normal:{water_level_cm:0.5,flow_lpm:3.2,rain_detected:0},
 warning:{water_level_cm:4.2,flow_lpm:5.8,rain_detected:1},
 critical:{water_level_cm:10.5,flow_lpm:2.4,rain_detected:1}
};
let demoRows=[];
function populateDemo(now=Date.now()){
 const target=demoPresets[scenario],base={water_level_cm:0,flow_lpm:1.4,rain_detected:0};
 demoRows=Array.from({length:13},(_,i)=>{
  const t=i/12,reading={station:"DEMO-"+scenario.toUpperCase(),ts:now-(12-i)*300000};
  for(const f of fields)reading[f.key]=f.key==="rain_detected"?(i>=3?target[f.key]:0):Math.round((base[f.key]+(target[f.key]-base[f.key])*t)*10)/10;
  return {...reading,status:risk(reading)};
 });
}
populateDemo();
const isDemo=()=>mode==="demo";
const usbActive=()=>!isDemo()&&!!usb.session&&!usb.session.stopped;
const usbFresh=()=>usbActive()&&!!usb.session.lastFrame&&Date.now()-usb.session.lastFrame<15000;
const available=()=>isDemo()||(usbActive()?usbFresh():!!health?.online);
const data=()=>isDemo()?demoRows.at(-1):usbActive()?usb.session.latest||unknown:latest||unknown;
function displayFields(d=data()){
 if(d.source!=="usb-relative")return fields;
 const calibrated=Number.isFinite(d.water_level_percent);
 return [
  {...fields[0],key:calibrated?"water_level_percent":"water_level_raw",title:calibrated?"Water level (relative)":"Water level (raw)",unit:calibrated?"%":"ADC",desc:calibrated?"Calibrated relative signal, not depth in cm. Raw ADC warning above 1800.":"Raw 12-bit ADC reading. Telegram warning above 1800 ADC; no cm calibration needed."},
  {...fields[1],desc:"Estimated L/min from the firmware pulse factor. Calibrate the actual sensor before treating it as measured flow."},
  fields[2]
 ];
}
const rows=()=>isDemo()?demoRows:liveRows;
let toastTimer;function toast(msg){$("toast").textContent=msg;$("toast").classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>$("toast").classList.remove("show"),4400)}
async function api(path,options){const r=await fetch(path,{credentials:"same-origin",...options});let x;try{x=await r.json()}catch{throw Object.assign(Error("Local dashboard server unavailable."),{status:r.status})}if(!r.ok)throw Object.assign(Error(x.error||"Request failed."),{status:r.status});return x}
const post=(path,body)=>api(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
function band(key,v,d=data()){if(key==="water_level_raw"||key==="water_level_percent")return Number.isFinite(d.water_level_raw)?risk(d):-1;if(!Number.isFinite(v))return -1;return key==="water_level_cm"?(v>=8?2:v>=3?1:0):key==="water_level_raw"||key==="water_level_percent"?-1:0}
const readingValue=(key,v)=>!Number.isFinite(v)?"—":key==="rain_detected"?(v===1?"WET":"DRY"):fmt(v);
const pill=(state,text)=>'<span class="severity '+statusClass(state)+'">'+esc(text||statusName(state))+'</span>';
const tagFor=(f,v)=>!Number.isFinite(v)?"NO DATA":!available()?"STALE":(f.key==="water_level_raw"||f.key==="water_level_percent")?(risk(data())===1?"ADC WARNING":"BELOW ADC LIMIT"):f.key==="water_level_cm"?statusName(band(f.key,v)):f.key==="rain_detected"?(v===1?"WET PLATE":"DRY PLATE"):(isDemo()?"SIMULATED":data().source==="usb-relative"?"ESTIMATED":"OBSERVED");
function metric(f,d){const v=d[f.key],b=band(f.key,v,d);return '<div class="metric"><div class="metric-top"><span>'+f.title+'</span><span class="metric-icon">'+icon(f.icon)+'</span></div><div class="metric-value">'+readingValue(f.key,v)+'<small>'+f.unit+'</small></div><div class="metric-foot"><span>'+f.id+' · '+(isDemo()?"Simulated":!available()&&Number.isFinite(v)?"STALE":usbActive()?"Direct USB":"Measured")+'</span>'+pill(available()?b:-1,tagFor(f,v))+'</div></div>'}
function schematic(d){
 const shown=displayFields(d);
 const color=k=>({critical:"#c7464d",warning:"#df9e34",normal:"#16865d",unknown:"#7891a4"}[statusClass(band(k,d[k]))]);
 const point=(x,y,id,k,label)=>'<g><circle cx="'+x+'" cy="'+y+'" r="15" fill="'+color(k)+'" stroke="white" stroke-width="3"/><text x="'+x+'" y="'+(y+4)+'" fill="white" text-anchor="middle" font-size="10" font-weight="700">'+id+'</text><text x="'+(x+20)+'" y="'+(y-9)+'" class="schem-label">'+label+'</text><text x="'+(x+20)+'" y="'+(y+8)+'" class="schem-sub">'+readingValue(k,d[k])+' '+shown.find(x=>x.key===k).unit+'</text></g>';
 return '<svg viewBox="0 0 720 345" role="img" aria-label="Conceptual drainage network with sensor locations"><defs><pattern id="gr" width="25" height="25" patternUnits="userSpaceOnUse"><path d="M25 0H0V25" fill="none" stroke="#c1d4da" stroke-width=".65"/></pattern></defs><style>.schem-label{font-size:13px;fill:#254b62;font-weight:750}.schem-sub{font-size:11px;fill:#4b6e80;font-weight:600}</style><rect width="720" height="345" fill="#e9f1ef"/><rect width="720" height="345" fill="url(#gr)"/><path d="M580 0C530 80 642 141 592 232S632 320 700 350H720V0Z" fill="#aed3dc" stroke="#90c4d0" stroke-width="2"/><path d="M602 9C562 89 669 153 618 233S655 309 713 330" fill="none" stroke="#d6e9ee" stroke-width="5"/><text x="640" y="185" fill="#457d8e" text-anchor="middle" font-size="12" transform="rotate(-8 640 185)">Receiving water</text><path d="M60 125H540M218 20V310M431 25V295" stroke="#fff" stroke-width="39" fill="none"/><path d="M60 125H540M218 20V310M431 25V295" stroke="#c0cbd0" stroke-width="24" fill="none"/><path d="M60 125H540M218 20V310M431 25V295" stroke="#fff" stroke-width="1" stroke-dasharray="9 8" fill="none"/><g fill="#d4ded9" stroke="#b5c5bf" stroke-width="1.2"><rect x="81" y="40" width="48" height="38" rx="2"/><rect x="139" y="40" width="39" height="45" rx="2"/><rect x="257" y="40" width="64" height="44" rx="3"/><rect x="335" y="53" width="55" height="40" rx="2"/><rect x="466" y="40" width="35" height="40" rx="2"/><rect x="505" y="40" width="31" height="52" rx="2"/><rect x="85" y="185" width="47" height="60" rx="2"/><rect x="142" y="175" width="40" height="47" rx="2"/><rect x="267" y="190" width="52" height="52" rx="3"/><rect x="332" y="193" width="54" height="42" rx="3"/><rect x="460" y="173" width="76" height="49" rx="3"/></g><path d="M105 271H502L559 249 624 249" fill="none" stroke="#fff" stroke-width="19"/><path d="M105 271H502L559 249 624 249" fill="none" stroke="#3e91ac" stroke-width="12" stroke-linecap="round"/><path d="M218 125V270M431 125V270" stroke="#428ca3" stroke-width="6" stroke-dasharray="5 4"/><path d="M318 265l10 6-10 6M474 265l10 6-10 6" stroke="#fff" stroke-width="2" fill="none"/><text x="365" y="311" text-anchor="middle" fill="#497285" font-size="12">Stormwater conduit · flow direction</text>'+point(218,125,"S1",shown[0].key,"Water level")+point(502,271,"S2","flow_lpm","Water flow")+point(95,25,"S3","rain_detected","Rain sensor")+'<rect x="10" y="10" width="7" height="7" fill="#245c73"/></svg>';
}
function actions(d){
 if(available()&&d.source==="usb-relative")return d.water_level_raw>ADC_ALERT_THRESHOLD?[["ADC warning: inspect water level","Raw signal is above 1800 ADC. Verify water accumulation physically."],["Check Telegram delivery","Connect Telegram in the Telegram alerts tab and keep this local dashboard running."]]:[["Monitor water level","ADC is at or below 1800. Alerts rearm for the next rise."],["Verify sensor calibration","Raw ADC is not a measured depth or certified flood severity."]];
 if(!available()||d.status===-1)return [["Check level readings","Check ESP32 connectivity and water level calibration."],["Verify manually","Use local observation before issuing a warning."]];
 if(d.status===2)return [["Inspect water accumulation","Verify water level at the monitored location."],["Check outlet and flow","Inspect the drain for restrictions; one flow reading cannot locate blockage."],["Escalate verified conditions","Follow official local guidance."]];
 if(d.status===1)return [["Check drainage capacity","Compare calibrated water level and measured outlet flow."],["Watch level and wet/dry state","Check changes over time and independent weather forecasts."],["Verify the sensor","Confirm the reading before taking action."]];
 return [["Continue monitoring","Maintain level and flow calibration and rain sensor condition."],["Inspect outlet periodically","Confirm unobstructed flow using direct observations."]];
}
function chart(container,rr,one="water_level_cm",two="flow_lpm",labels=["Water level (cm)","Flow rate (L/min)"]){
 if(!rr.length){$(container).innerHTML='<div class="empty-chart">No samples available for this source.</div>';return}
 const R=rr.slice(-100),m1=Math.max(1,...R.map(r=>r[one]??0)),m2=Math.max(1,...R.map(r=>r[two]??0)),min2=Math.min(0,...R.map(r=>r[two]??0)),W=650,H=220,x0=48,x1=599,y0=15,y1=165,X=i=>x0+(x1-x0)*(R.length===1?.5:i/(R.length-1)),Y=(v,m,min=0)=>y1-(y1-y0)*(v-min)/(m-min);
 const line=(k,m,color,min=0)=>{let str="",started=false;R.forEach((v,i)=>{if(!Number.isFinite(v[k])){started=false;return}str+=(started?"L":"M")+X(i).toFixed(1)+" "+Y(v[k],m,min).toFixed(1)+" ";started=true});return '<path d="'+str+'" fill="none" stroke="'+color+'" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/>'+(R.length===1&&Number.isFinite(R[0][k])?'<circle cx="'+X(0)+'" cy="'+Y(R[0][k],m,min)+'" r="4" fill="'+color+'"/>':"")};
 let grid="";for(let i=0;i<=4;i++){let y=y1-(y1-y0)*i/4;grid+='<line x1="'+x0+'" x2="'+x1+'" y1="'+y+'" y2="'+y+'" stroke="#dde7ec" stroke-width=".8"/><text x="'+(x0-6)+'" y="'+(y+4)+'" text-anchor="end" fill="#187d8e" font-size="11">'+fmt(m1*i/4,1)+'</text><text x="'+(x1+6)+'" y="'+(y+4)+'" fill="#9a701f" font-size="11">'+fmt(min2+(m2-min2)*i/4,1)+'</text>'}
 const xx=R.map((r,i)=>({r,i})).filter(({i})=>i===0||i===R.length-1||i===Math.floor(R.length/2));const lab=xx.map(({r,i})=>'<text x="'+X(i)+'" y="184" text-anchor="'+(i===0?"start":i===R.length-1?"end":"middle")+'" fill="#6e8291" font-size="11">'+esc(r.label||time(r.ts))+'</text>').join("");
 $(container).innerHTML='<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(labels.join(" and "))+'">'+grid+line(one,m1,"#0d8493")+line(two,m2,"#bd852e",min2)+lab+'<path d="M55 207h20" stroke="#0d8493" stroke-width="3"/><text x="83" y="211" font-size="11" fill="#4e6879">'+esc(labels[0])+'</text><path d="M330 207h20" stroke="#bd852e" stroke-width="3"/><text x="358" y="211" font-size="11" fill="#4e6879">'+esc(labels[1])+'</text></svg>';
}
function historyTable(rr){const labels=["Time (IST)","Station","Water level (cm)","Flow (L/min)","Rain plate","Risk"];return rr.length?'<table><thead><tr>'+labels.map(x=>'<th>'+x+'</th>').join("")+'</tr></thead><tbody>'+rr.slice(-150).reverse().map(r=>'<tr><td>'+esc(tsFull(r.ts))+'</td><td>'+esc(r.station)+'</td>'+fields.map(f=>'<td>'+readingValue(f.key,r[f.key])+'</td>').join("")+'<td>'+pill(r.status)+'</td></tr>').join("")+'</tbody></table>':'<div class="empty-chart">No history recorded.</div>'}
function render(){
 const d=data(),r=rows(),s=!available()?-1:d.status,shown=displayFields(d),local=usbActive(),relative=d.source==="usb-relative";
 $("demoControls").classList.toggle("hidden",!isDemo());$("mode").value=mode;$("demoScenario").value=scenario;
 $("metrics").innerHTML=shown.map(f=>metric(f,d)).join("");
 $("schematic").innerHTML=schematic(d);
 $("riskPanel").innerHTML=relative?'<div class="kicker">RAW WATER SENSOR THRESHOLD</div><div class="risk-state">'+(s<0?"NO DATA":s===1?"WARNING — ADC > 1800":"AT / BELOW 1800 ADC")+'</div><p>Relative signal is not depth. Raw ADC threshold warning only; verify actual water conditions.</p><div class="risk-foot">Telegram trigger: above 1800 ADC · rearms at 1800 or below</div>':'<div class="kicker">PROTOTYPE RISK STATUS</div><div class="risk-state">'+statusName(s)+'</div><p>'+(s===-1?(relative?"Relative signal is not depth. No cm-based flood assessment for this USB sketch.":"No valid current risk assessment."):s===2?"Water level exceeds the critical prototype threshold.":s===1?"Water level exceeds the warning prototype threshold.":(isDemo()?"Simulated level below warning threshold.":"Measured level below warning threshold."))+'</p><div class="risk-track">'+[0,1,2].map(i=>'<span class="'+statusClass(i)+' '+(i<=s?"on":"")+'"></span>').join("")+'</div><div class="risk-foot">'+(relative?"USB · no depth-based alert; relative signal only":(isDemo()?"DEMO · simulated, not a forecast":"LIVE · prototype thresholds")+" · Warning ≥ 3 cm · Critical ≥ 8 cm")+'</div>';
 $("actions").innerHTML=actions(d).map((x,i)=>'<div class="action"><span class="action-num">'+(i+1)+'</span><div><b>'+x[0]+'</b><small>'+x[1]+'</small></div></div>').join("");
 $("sensorCards").innerHTML=shown.map(f=>'<article class="panel sensor-card"><div class="sensor-head"><span class="kicker">'+f.id+' · '+(isDemo()?"DEMO":"LIVE")+'</span>'+pill(available()?band(f.key,d[f.key]):-1,Number.isFinite(d[f.key])?(isDemo()?"SIMULATED":available()?tagFor(f,d[f.key]):"STALE"):"NO DATA")+'</div><h3>'+f.model+'</h3><p>'+f.place+'</p><div class="reading">'+readingValue(f.key,d[f.key])+' <small>'+f.unit+'</small></div><small>'+f.desc+'</small></article>').join("");
 $("sensorTable").innerHTML='<table><thead><tr><th>Sensor</th><th>Measurement</th><th>Value</th><th>Availability</th></tr></thead><tbody>'+shown.map(f=>'<tr><td>'+f.id+'</td><td>'+f.title+'</td><td>'+readingValue(f.key,d[f.key])+' '+f.unit+'</td><td>'+(!Number.isFinite(d[f.key])?"Not available":isDemo()?"Simulated":available()?"Received":"Stale")+'</td></tr>').join("")+'</tbody></table>';
 chart("mainChart",local?usb.session.rows.slice(-60):r.slice(-13),shown[0].key,"flow_lpm",[shown[0].title+" ("+shown[0].unit+")",relative?"Estimated flow (L/min)":"Flow rate (L/min)"]);chart("historyChart",r);
 $("historyTable").innerHTML=historyTable(r);$("historyCaption").textContent=isDemo()?"Synthetic samples · browser only · never stored in live SQLite":"Live history · server-received SQLite data";
 $("historicalRange").disabled=isDemo();$("historyKicker").textContent=isDemo()?"DEMO HISTORY":"SQLITE HISTORY";$("historyTitle").textContent=isDemo()?"Simulated sensor data":"Recorded sensor data";$("sensorTableTitle").textContent=isDemo()?"Simulated telemetry":"Live telemetry status";$("sensorTableCaption").textContent=isDemo()?"Illustrative prototype readings, not measured at Panvel.":(relative?"Direct USB: relative signal / raw ADC, estimated flow, wet/dry rain plate.":"Level in calibrated cm, flow in calibrated L/min, rain plate wet/dry. Missing readings stay blank.");
 $("chartCaption").textContent=isDemo()?"Synthetic sample history · demonstration":local?"Direct USB · current browser session":"Authenticated device history";
 $("modeLabel").className="mode-label"+(isDemo()?" demo":available()?" live":" offline");$("modeLabel").innerHTML="<i></i> "+(isDemo()?"DEMO DATA":local?(usbFresh()?"USB LIVE":"USB WAITING"):health?.online?"LIVE ONLINE":"LIVE OFFLINE");
 $("lastSample").textContent=isDemo()?"Synthetic demonstration":d.ts?"Received at "+time(d.ts)+" IST"+(!available()?" · stale":""):"No received readings";
 const n=$("notice");n.className="notice "+(isDemo()?"demo":available()?"live":"offline");n.querySelector("div").innerHTML=isDemo()?"<b>Demo mode.</b><span> Synthetic prototype data only — not actual Panvel flood conditions. Demo readings never trigger Telegram alerts or enter live history.</span>":local?(usbFresh()?"<b>USB live.</b><span> Readings are received directly from your laptop cable. "+(relative?"Raw ADC warnings trigger above 1800 when Telegram is paired; depth remains uncalibrated.":"Authenticated storage is optional.")+"</span>":"<b>USB waiting.</b><span> Open port; waiting for a valid sensor reading.</span>"):health?.online?"<b>Live mode.</b><span> Latest authenticated device sample. Risk flags are not official alerts.</span>":"<b>Live mode — offline.</b><span> "+esc(serverError||"Connect your ESP32 via USB on Overview.")+"</span>";
 if(view==="weather"){n.className="notice weather-notice";n.querySelector("div").innerHTML="<b>Independent weather source.</b><span> Windy data is separate from your selected sensor mode. Check provider timestamps and coverage; this is not an official flood warning.</span>";$("lastSample").textContent="Weather source · Windy";}
 renderUSB();
}
async function refresh(){if(busy)return;busy=true;try{health=await api("/api/health");latest=health.latest;serverError="";const h=await api("/api/history?hours="+$("historicalRange").value);liveRows=h.rows;}catch(e){serverError=e.message;health=null;latest=null;liveRows=[]}finally{busy=false;render()}}
function go(v){if(!titles[v])return;const fromWeather=view==="weather";view=v;document.querySelectorAll(".view").forEach(x=>x.classList.toggle("active",x.id===v));document.querySelectorAll("#nav [data-view]").forEach(x=>x.classList.toggle("active",x.dataset.view===v));$("mobileNav").value=v;$("crumb").textContent=titles[v][0];$("pageTitle").textContent=titles[v][1];$("pageSubtitle").textContent=titles[v][2];window.scrollTo(0,0);if(v==="gis")initMap();if(v==="weather")initWeather();if(fromWeather||v==="weather")render();if(v==="alerts")refreshTelegram();if(v==="simulation")updateSim()}
function setMode(value){mode=value==="demo"?"demo":"live";if(isDemo())stopUSB("Demo mode selected: USB disconnected.");try{sessionStorage.setItem("geonex-data-mode",mode)}catch{}if(isDemo())populateDemo();render();if(!isDemo())refresh()}
document.addEventListener("click",e=>{const b=e.target.closest("button[data-view]");if(b)go(b.dataset.view)});
$("mobileNav").onchange=e=>go(e.target.value);$("mode").onchange=e=>setMode(e.target.value);$("demoScenario").onchange=e=>{if(Object.hasOwn(demoPresets,e.target.value)){scenario=e.target.value;populateDemo();render()}};$("refresh").onclick=()=>{if(isDemo()){populateDemo();render();toast("Demo readings refreshed.")}else{refresh();toast("Refreshing sensor status.")}};$("historicalRange").onchange=()=>{if(isDemo())render();else refresh()};
const simInputIds=["rainSlider","blockSlider","outSlider","area","coef","capacity"];
function updateSim(){
 const input=simInputIds.map(id=>$(id));
 if(input.some(x=>!x.value.trim()||!x.validity.valid)){ $("balance").innerHTML='<div><small>Estimated runoff</small><strong>—</strong><small>L/s</small></div><div><small>Effective capacity</small><strong>—</strong><small>L/s</small></div>'; $("simOutcome").textContent="Enter all six valid parameters to calculate."; $("simOutcome").className="status-box"; return; }
 const [rainfall,block,outfall,A,C,capacity]=input.map(x=>Number(x.value));
 const inflow=rainfall*A*C/3600,eff=capacity*(1-block/100)*Math.max(.1,1-outfall/25),excess=Math.max(0,inflow-eff);
 $("balance").innerHTML='<div><small>Estimated runoff</small><strong>'+fmt(inflow,2)+'</strong><small>L/s</small></div><div><small>Effective capacity</small><strong>'+fmt(eff,2)+'</strong><small>L/s</small></div>';
 $("simOutcome").textContent=excess>0?"Estimated excess: "+fmt(excess,2)+" L/s. Water may accumulate under the entered assumptions.":"Estimated runoff is within the entered capacity."; $("simOutcome").className="status-box "+(excess>0?"warn":"ok");
}
simInputIds.forEach(id=>$(id).oninput=updateSim);
$("simReset").onclick=()=>{simInputIds.forEach(id=>$(id).value="");updateSim();toast("Hydraulic inputs cleared.")};
$("exportCSV").onclick=()=>{const rr=rows();if(!rr.length)return toast("No readings to export.");const csv=["source,time,station,water_level_cm,flow_lpm,rain_detected,status",...rr.map(r=>[isDemo()?"demo":"live",new Date(r.ts).toISOString(),r.station,...fields.map(f=>Number.isFinite(r[f.key])?r[f.key]:""),r.status].join(","))].join("\n");const u=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"})),a=document.createElement("a");a.href=u;a.download=isDemo()?"geonex-demo-readings.csv":"geonex-live-readings.csv";a.click();setTimeout(()=>URL.revokeObjectURL(u),1500)};
function plotSWMM(rr,caption){$("swmmStatus").textContent=caption+" · "+rr.length+" records";$("swmmStatus").className="status-box ok";$("swmmChart").classList.remove("empty-chart");chart("swmmChart",rr,"depth_cm","flow_lps",["Depth (cm)","Discharge (L/s)"])}
$("swmmFile").onchange=async e=>{const f=e.target.files[0];if(!f)return;try{if(f.size>1e6)throw Error("CSV exceeds 1 MB.");const lines=(await f.text()).trim().replace(/^\uFEFF/,"").split(/\r?\n/);if(lines[0].trim().toLowerCase()!=="time,flow_lps,depth_cm")throw Error("CSV header must be time,flow_lps,depth_cm");const a=lines.slice(1).filter(x=>x.trim()).map(l=>{const [label,q,h,...rest]=l.split(",");if(!label||!q?.trim()||!h?.trim()||rest.length||!Number.isFinite(+q)||!Number.isFinite(+h)||+h<0)throw Error("Invalid CSV row.");return{label:label.slice(0,30),flow_lps:+q,depth_cm:+h}});if(!a.length||a.length>10000)throw Error("Supply 1–10,000 results.");plotSWMM(a,"Imported user-provided SWMM result: "+f.name)}catch(err){$("swmmStatus").textContent=err.message;$("swmmStatus").className="status-box warn"}finally{e.target.value=""}};
// Map integration. Google Maps renders actual imagery; no placeholder tiles are described as satellite data.
// Weather imagery and model forecasts come directly from the provider embed.
const weatherLayers={
 radar:{id:"weatherRadar",name:"Rain radar",product:"radar",description:"Recent radar echoes. Requires WebGL; if rendering fails, use Rain forecast or IMD Mumbai radar. Coverage and update times vary."},
 rain:{id:"weatherRain",name:"Rain forecast",product:"ecmwf",description:"ECMWF model precipitation forecast. The provider timeline shows the forecast time; it is not a measured rainfall total."},
 satellite:{id:"weatherSatellite",name:"Satellite clouds",product:"satellite",description:"Satellite cloud imagery, subject to recent observation availability. Cloud color is not ground rainfall or flood depth."},
 wind:{id:"weatherWind",name:"Wind",product:"ecmwf",description:"Model-estimated surface wind. Refer to the map legend for units and forecast time."},
 temp:{id:"weatherTemp",name:"Temperature",product:"ecmwf",description:"Model-estimated near-surface temperature. Refer to the map legend for units and forecast time."}
};
const weatherOrigin="https://embed.windy.com/embed.html";
let weatherLayer="rain",weatherStarted=false;
function weatherURL(layer,zoom){
 const item=weatherLayers[layer]||weatherLayers.radar;
 const z=["7","9","11"].includes(String(zoom))?String(zoom):"9";
 const url=new URL(weatherOrigin);
 url.search=new URLSearchParams({type:"map",location:"coordinates",metricRain:"mm",metricTemp:"°C",metricWind:"km/h",zoom:z,overlay:weatherLayers[layer]?layer:"radar",product:item.product,level:"surface",lat:"18.99",lon:"73.11",message:"true"}).toString();
 return url.href;
}
function drawWeather(){
 const layer=weatherLayers[weatherLayer],url=weatherURL(weatherLayer,$("weatherZoom").value);
 for(const [key,item] of Object.entries(weatherLayers)){
  const b=$(item.id),active=key===weatherLayer;
  b.classList.toggle("active",active);b.setAttribute("aria-pressed",String(active));
 }
 $("weatherLayerName").textContent=layer.name;$("weatherLayerDescription").textContent=layer.description;
 $("weatherFrame").title="Panvel weather map — "+layer.name;$("weatherFrame").src=url;$("weatherExternal").href=url;
}
function initWeather(){
 if(weatherStarted)return;weatherStarted=true;
 drawWeather();
 const forecast=new URL(weatherOrigin);
 forecast.search=new URLSearchParams({type:"forecast",location:"coordinates",detail:"true",detailLat:"18.99",detailLon:"73.11",metricTemp:"°C",metricRain:"mm",metricWind:"km/h"}).toString();
 $("weatherForecast").src=forecast.href;
}
for(const [key,item] of Object.entries(weatherLayers))$(item.id).onclick=()=>{weatherLayer=key;drawWeather()};
$("weatherZoom").onchange=()=>drawWeather();
$("weatherRefresh").onclick=()=>{drawWeather();if($("weatherForecast").src)$("weatherForecast").src=$("weatherForecast").src;toast("Weather provider map reloaded.")};
const mapCenter={lat:18.99,lng:73.11,altitude:0};let map=null,mapLoader=null,mapsLib=null,loadedKey=null,mapAttempted=false,survey=[],overlay=[];
function mapMsg(s,ok=false){$("mapStatus").textContent=s;$("mapStatus").style.color=ok?"#19754e":""}
function mapButtons(on){["sat","hybrid","resetMap"].forEach(k=>$(k).disabled=!on)}
function loadMaps(k){if(mapLoader)return mapLoader;loadedKey=k;mapLoader=new Promise((resolve,reject)=>{
 const script=document.createElement("script"),timer=setTimeout(()=>reject(Error("Google Maps timed out. Verify API key and network.")),25000);
 window.geoNexReady=()=>{clearTimeout(timer);resolve()};
 window.gm_authFailure=()=>{clearTimeout(timer);mapMsg("Google Maps rejected the API key or its configuration.");mapButtons(false);reject(Error("Google Maps authentication failed."))};
 script.src="https://maps.googleapis.com/maps/api/js?key="+encodeURIComponent(k)+"&v=weekly&loading=async&libraries=maps3d&callback=geoNexReady&region=IN&auth_referrer_policy=origin";script.async=true;script.referrerPolicy="origin";script.onerror=()=>{clearTimeout(timer);reject(Error("Unable to load Google Maps."))};document.head.append(script)
 });return mapLoader}
async function connectMap(k){if(!k)return;if(loadedKey&&loadedKey!==k){try{sessionStorage.setItem("geonex-map-key",k)}catch{}location.assign("/?view=gis");return}
 if(map)return mapMsg("Google Maps connection already initialized.",true);
 mapMsg("Connecting to Google Maps…");try{await loadMaps(k);mapsLib=await google.maps.importLibrary("maps3d");
 map=new mapsLib.Map3DElement({center:mapCenter,mode:"SATELLITE",range:5000,tilt:57,heading:0});
 map.addEventListener("gmp-error",()=>{mapMsg("Google Maps could not render this view. Check your key, WebGL and network.");mapButtons(false)});
 $("mapHost").replaceChildren(map);mapButtons(true);try{if($("mapKey").value.trim()===k)sessionStorage.setItem("geonex-map-key",k)}catch{} mapMsg("3D map initialized. Imagery supplied by Google; coverage varies.",true);renderSurvey();
 }catch(e){mapMsg(e.message+" Use Open Google Maps if needed.")}}
async function initMap(){if(mapAttempted)return;mapAttempted=true;try{const k=sessionStorage.getItem("geonex-map-key");if(k){connectMap(k);return}const cfg=await api("/api/maps/config");if(cfg.key){connectMap(cfg.key);return}mapMsg("Enter your own browser-restricted Google Maps key.")}catch(e){mapMsg("Map not connected. Enter your own restricted key.")}}
$("mapForm").onsubmit=e=>{e.preventDefault();connectMap($("mapKey").value.trim())};
$("removeMapKey").onclick=()=>{try{sessionStorage.removeItem("geonex-map-key")}catch{}location.assign("/?view=gis")};
$("sat").onclick=()=>{if(map)map.mode="SATELLITE"};$("hybrid").onclick=()=>{if(map)map.mode="HYBRID"};$("resetMap").onclick=()=>{if(map)Object.assign(map,{center:mapCenter,range:5000,tilt:57,heading:0})};
const pos=c=>{if(!Array.isArray(c)||c.length<2||typeof c[0]!=="number"||typeof c[1]!=="number"||!Number.isFinite(c[0])||!Number.isFinite(c[1])||Math.abs(c[0])>180||Math.abs(c[1])>90)throw Error("Invalid EPSG:4326 coordinate");return{lat:c[1],lng:c[0]}};
function geometry(g,name,output){
 if(!g)return;const c=g.coordinates;
 if(g.type==="Point"){output.push({type:"point",point:pos(c),name})}
 else if(g.type==="LineString"){if(c.length<2)throw Error("Invalid line");output.push({type:"line",path:c.map(pos),name})}
 else if(g.type==="Polygon"){if(!c.length||c.some(r=>r.length<4))throw Error("Invalid polygon");output.push({type:"poly",path:c.map(r=>r.map(pos)),name})}
 else if(g.type==="MultiPoint")c.forEach(x=>geometry({type:"Point",coordinates:x},name,output));
 else if(g.type==="MultiLineString")c.forEach(x=>geometry({type:"LineString",coordinates:x},name,output));
 else if(g.type==="MultiPolygon")c.forEach(x=>geometry({type:"Polygon",coordinates:x},name,output));
 else throw Error("Unsupported geometry type: "+g.type);
}
function renderSurvey(){overlay.forEach(x=>x.remove());overlay=[];if(!map||!mapsLib)return;
 try{survey.forEach(x=>{let el;if(x.type==="point")el=new mapsLib.Marker3DElement({position:x.point,label:x.name,altitudeMode:"CLAMP_TO_GROUND"});else if(x.type==="line")el=new mapsLib.Polyline3DElement({path:x.path,strokeColor:"#00e5ff",strokeWidth:5,altitudeMode:"CLAMP_TO_GROUND"});else el=new mapsLib.Polygon3DElement({path:x.path,strokeColor:"#ffd03f",strokeWidth:3,fillColor:"#ffc43d66",altitudeMode:"CLAMP_TO_GROUND"});map.append(el);overlay.push(el)});if(survey.length)mapMsg("Survey layer drawn on Google Maps · "+survey.length+" geometries",true)}
 catch(e){mapMsg("Some survey geometries could not be rendered: "+e.message)}}
$("geoFile").onchange=async e=>{const f=e.target.files[0];if(!f)return;try{if(f.size>2e6)throw Error("GeoJSON exceeds 2 MB. Simplify the layer in QGIS.");const obj=JSON.parse(await f.text()),features=obj.type==="FeatureCollection"?obj.features:obj.type==="Feature"?[obj]:[{geometry:obj,properties:{}}];if(!Array.isArray(features)||features.length>500)throw Error("Import up to 500 features.");const o=[];features.forEach((f,i)=>geometry(f.geometry,String(f.properties?.name||f.properties?.id||"Survey "+(i+1)).slice(0,80),o));if(o.length>1000||!o.length)throw Error("Import 1–1000 supported geometries.");survey=o;$("layerSummary").textContent=f.name+" · "+o.filter(x=>x.type==="point").length+" point(s), "+o.filter(x=>x.type==="line").length+" line(s), "+o.filter(x=>x.type==="poly").length+" polygon(s)"+(map?"":" · connect map to display.");$("layerSummary").className="status-box ok";renderSurvey()}catch(err){$("layerSummary").textContent=err.message;$("layerSummary").className="status-box warn"}finally{e.target.value=""}};
$("clearLayer").onclick=()=>{survey=[];renderSurvey();$("layerSummary").textContent="No survey data supplied.";$("layerSummary").className="status-box";mapMsg(map?"Survey geometry cleared.":"Map disconnected.")};
// Background push uses service worker and server subscription. Never dispatch simulation alerts.
// Retire the legacy notification worker on devices that previously enabled it.
if("serviceWorker" in navigator){navigator.serviceWorker.getRegistration("/").then(async reg=>{if(!reg)return;const worker=reg.active||reg.waiting||reg.installing;if(worker&&new URL(worker.scriptURL).pathname==="/sw.js"){await reg.update().catch(()=>{});const sub=await reg.pushManager?.getSubscription().catch(()=>null);if(sub)await sub.unsubscribe().catch(()=>{});await reg.unregister()}}).catch(()=>{})}
let tgBusy=false,tgState=null,tgLink=null,tgTestUntil=0;
function showTelegram(s){
 const prior=tgState;tgState=s;
 const configured=!!s.configured,paired=!!s.paired;
 if($("tgUseSaved")){$("tgUseSaved").classList.toggle("hidden",!s.runtimeConfigured||s.runtimeState==="connected");$("tgUseSaved").disabled=!s.runtimeConfigured||s.runtimeState==="connected";}
 $("tgStatus").textContent=paired?"Connected · @"+s.botUsername+" · Private chat paired":configured?"Bot connected · @"+s.botUsername+" · Pair your Telegram chat":"No Telegram bot configured.";
 $("tgStatus").className="status-box"+(paired?" ok":"");
 $("tgToken").disabled=false;$("tgConnectBtn").disabled=false;$("tgConnectBtn").textContent=configured?"Replace bot":"Connect bot";
 $("tgPair").classList.toggle("hidden",!configured||paired);$("tgNewPair").disabled=!configured||paired;$("tgVerify").disabled=!configured||paired;
 const validLink=!paired&&tgLink&&s.pairingExpires>Date.now();
 $("tgPairLink").classList.toggle("hidden",!validLink);
 if(validLink)$("tgPairLink").href=tgLink;else $("tgPairLink").removeAttribute?.("href");
 $("tgTest").disabled=!paired||Date.now()<tgTestUntil;$("tgDisconnect").disabled=!configured;
 if(s.lastStatus&&(!prior||prior.lastSentAt!==s.lastSentAt||prior.lastStatus!==s.lastStatus))$("tgResult").textContent=s.lastStatus+(s.lastSentAt?" · Last accepted: "+tsFull(s.lastSentAt)+" IST":"");
}
function telegramButtonsBusy(){
 for(const id of ["tgConnectBtn","tgUseSaved","tgToken","tgNewPair","tgVerify","tgTest","tgDisconnect"]){if($(id))$(id).disabled=true;}
}
let tgRefreshing=false;
async function refreshTelegram(){
 if(tgBusy||tgRefreshing)return;
 tgRefreshing=true;
 try{const state=await api("/api/telegram/status");if(!tgBusy)showTelegram(state)}
 catch(e){if(!tgBusy){tgState=null;telegramButtonsBusy();$("tgStatus").className="status-box warn";$("tgStatus").textContent="Local Telegram status unavailable. "+e.message}}
 finally{tgRefreshing=false}
}
async function withTelegram(fn){
 if(tgBusy)return;tgBusy=true;telegramButtonsBusy();
 try{await fn()}
 catch(e){$("tgResult").textContent=e.message;toast(e.message)}
 finally{tgBusy=false;await refreshTelegram()}
}
$("tgConnect").onsubmit=e=>{e.preventDefault();const token=$("tgToken").value.trim();if(!token)return;if(tgState?.configured&&!confirm("Replace the bot and remove its existing Telegram pairing?"))return;$("tgToken").value="";withTelegram(async()=>{const s=await post("/api/telegram/connect",{token,confirmed:true});tgLink=s.pairingLink;showTelegram(s);$("tgResult").textContent="Bot validated. Open the pairing link in Telegram, press Start, then Verify pairing."})};
if($("tgUseSaved"))$("tgUseSaved").onclick=()=>{if(tgState?.configured&&!confirm("Use the supplied bot and replace the current Telegram connection?"))return;withTelegram(async()=>{const s=await post("/api/telegram/connect-configured",{confirmed:true});tgLink=s.pairingLink;showTelegram(s);$("tgResult").textContent="Configured bot validated. Open the pairing link in Telegram, press Start, then Verify pairing."})};
$("tgNewPair").onclick=()=>withTelegram(async()=>{const s=await post("/api/telegram/new-pairing",{});tgLink=s.pairingLink;showTelegram(s);$("tgResult").textContent="New 15-minute pairing link generated."});
$("tgVerify").onclick=()=>withTelegram(async()=>{const s=await post("/api/telegram/pair",{});tgLink=null;showTelegram(s);$("tgResult").textContent="Private chat paired. Send a test alert to verify delivery."});
$("tgTest").onclick=()=>{if(!confirm("Send a clearly labelled TEST ALERT to your paired private Telegram chat?"))return;withTelegram(async()=>{const r=await post("/api/telegram/test",{confirmed:true});if(r.accepted){tgTestUntil=Date.now()+30000;setTimeout(refreshTelegram,30000);$("tgResult").textContent="Telegram accepted the test message. Check your phone."}})};
$("tgDisconnect").onclick=()=>{if(!confirm("Disconnect Telegram and stop Telegram alerts?"))return;withTelegram(async()=>{await post("/api/telegram/disconnect",{confirmed:true});tgLink=null;$("tgResult").textContent="Telegram disconnected."})};
$("tgRefresh").onclick=()=>refreshTelegram();

setInterval(()=>{if(view==="alerts"&&!tgBusy)refreshTelegram()},5000);

// Web Serial: real USB firmware frames only. USB operator identity is checked server-side.
const usb={opening:false,session:null,accepted:0,last:null,message:"USB disconnected.",kind:"",diagnostic:"Waiting for USB firmware messages."};
function usbSupported(){return typeof navigator.serial?.requestPort==="function"}
function usbCanConnect(){return !usb.opening&&!usb.session}
function renderUSB(){
 const s=usb.session,active=!!s&&!s.stopped,closing=!!s&&s.stopped;
 let message=usb.message;
 if(!active&&!closing&&!usb.opening){
  if(!usbSupported())message="Direct USB is available on a laptop in desktop Chrome or Edge. Open this dashboard in its own browser tab to select a COM port.";
  else if(isDemo())message="Click Connect ESP32 to switch to Live mode and choose your real ESP32 COM port.";
  else if(usb.kind!=="error")message="Ready. Click Connect ESP32, then select the ESP32 / CP210x COM port in your browser.";
 }
 $("usbStatus").textContent=message;
 $("usbStatus").className="status-box"+(active&&s.lastFrame&&Date.now()-s.lastFrame<15000?" ok":usb.kind==="error"?" warn":"");
 $("usbState").textContent=closing?"DISCONNECTING":usb.opening?"SELECT COM PORT":active?"USB CONNECTED":"NOT CONNECTED";
 $("usbState").className="usb-indicator"+(active?" connected":"");
 $("usbConnect").disabled=closing||(!active&&usb.opening);
 $("usbConnect").innerHTML=icon("tool")+(active?" Disconnect ESP32":usb.opening?" Select COM port…":closing?" Disconnecting…":" Connect ESP32");
 $("usbBaud").disabled=usb.opening||!!s;
 $("usbLinkRate").textContent=(s?.baudRate||Number($("usbBaud").value)||115200)+" baud · 8N1";
 $("usbReceived").textContent=String(s?.received||0);$("usbAccepted").textContent=String(usb.accepted);$("usbLast").textContent=s?.lastFrame?tsFull(s.lastFrame):"—";
 $("usbDiagnostic").textContent=usb.diagnostic;
 $("usbDry").disabled=!active||!!s?.writePromise;
 $("usbWet").disabled=!active||!!s?.writePromise||!s?.latest;
 $("usbDepth").disabled=s?.latest?.source==="usb-relative"||!active;
 $("usbCalibrationHint").textContent=s?.latest?.source==="usb-relative"?"Three-sensor firmware: dry the strip, record dry level, then wet the sensing area to its maximum safe reference and record wet reference. No cm entry is needed.":"Legacy depth firmware: enter the measured immersion depth in cm; keep the electronics dry.";
}
function setUSBMessage(message,kind=""){usb.message=message;usb.kind=kind;renderUSB()}
function parseUSBFrame(line){
 if(line.length>512)return null;
 try{
  if(line.startsWith("{")){
   const d=JSON.parse(line);
   const nullable=(v,max)=>v===null||(typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=max);
   const adc=v=>Number.isInteger(v)&&v>=0&&v<=4095;
   if(d?.type!=="telemetry"||typeof d.rainDetected!=="boolean"||!adc(d.rainRaw)||!adc(d.waterLevelRaw)||!nullable(d.waterLevel,100)||!nullable(d.flowRate,1000000)||typeof d.calibrated!=="boolean"||d.calibrated!==(d.waterLevel!==null)||("station" in d))return null;
   return {station:"GN-01",water_level_cm:null,water_level_percent:d.waterLevel,water_level_raw:d.waterLevelRaw,rain_raw:d.rainRaw,flow_lpm:d.flowRate,rain_detected:d.rainDetected?1:0,source:"usb-relative"};
  }
  if(!line.startsWith("GEONEX "))return null;
  const d=JSON.parse(line.slice(7));
  if(!d||typeof d!=="object"||Array.isArray(d)||Object.keys(d).length!==4||typeof d.station!=="string"||!/^[A-Za-z0-9_-]{1,32}$/.test(d.station)||/^DEMO(?:-|_|$)/i.test(d.station))return null;
  for(const [key,max] of [["water_level_cm",10000],["flow_lpm",1000000]])if(d[key]!==null&&(!Number.isFinite(d[key])||d[key]<0||d[key]>max))return null;
  if(d.rain_detected!==null&&d.rain_detected!==0&&d.rain_detected!==1)return null;
  return {station:d.station,water_level_cm:d.water_level_cm,flow_lpm:d.flow_lpm,rain_detected:d.rain_detected};
 }catch{return null}
}
async function uploadUSB(s,d){
 if(usb.session!==s||s.stopped||isDemo()||!health?.usb_operator||s.storageDenied||d.source==="usb-relative"||s.posting||Date.now()-s.lastPost<1200)return;
 s.lastPost=Date.now();s.posting=true;
 const ctrl=new AbortController();s.abort=ctrl;
 const timeout=setTimeout(()=>ctrl.abort(),8000);
 try{
  const r=await api("/api/usb/ingest",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({station:d.station,water_level_cm:d.water_level_cm,flow_lpm:d.flow_lpm,rain_detected:d.rain_detected}),signal:ctrl.signal});
  if(usb.session!==s||s.stopped)return;
  if(r.ok!==true||!Number.isFinite(r.received_at))throw Error("Server receipt not confirmed.");
  s.lastAck=Date.now();usb.accepted++;usb.last=r.received_at;
  setUSBMessage("USB connected · live sensor readings accepted by server.","ok");
  refresh();
 }catch(e){
  if(usb.session!==s||s.stopped)return;
  if(e.status===401||e.status===403){s.storageDenied=true;setUSBMessage("USB live locally. Protected server history is unavailable.","error");return}
  setUSBMessage("USB connected, but upload failed. "+(e.name==="AbortError"?"Server timed out.":e.message)+" Retrying with the next fresh reading.","error");
 }finally{clearTimeout(timeout);s.abort=null;s.posting=false}
}
const adcDeliveryLabel={below_threshold:"ADC alert ready · threshold > 1800",queued:"ADC warning queued for Telegram relay · check your phone",accepted:"ADC warning accepted by Telegram · check your phone",delivery_failed:"ADC warning delivery failed or unconfirmed",not_configured:"ADC warning · pair Telegram to enable delivery",relay_offline:"ADC warning · Telegram relay must be online",pending:"ADC warning processing"};
async function uploadADC(s,d){
 if(usb.session!==s||s.stopped||isDemo()||!health?.usb_operator||s.storageDenied||s.posting)return;
 const level=d.water_level_raw>ADC_ALERT_THRESHOLD?1:0,now=Date.now();
 if(s.adcAckBand===level||(s.adcLastBand===level&&now-(s.adcLastPost||0)<5000))return;
 s.adcLastBand=level;s.adcLastPost=now;s.posting=true;
 const ctrl=new AbortController();s.abort=ctrl;
 const timeout=setTimeout(()=>ctrl.abort(),15000);
 try{
  const r=await api("/api/usb/adc-alert",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({station:d.station,water_level_raw:d.water_level_raw}),signal:ctrl.signal});
  if(usb.session!==s||s.stopped)return;
  if(!r.ok||r.high!==(level===1)||r.threshold!==ADC_ALERT_THRESHOLD)throw Error("ADC alert receipt not confirmed.");
  if(r.latched)s.adcAckBand=level;
  // Non-latched responses are retried only with fresh live readings.
  s.adcMessage=adcDeliveryLabel[r.delivery]||"ADC threshold status unavailable";
  if(s.latest?.source==="usb-relative"&&(s.latest.water_level_raw>ADC_ALERT_THRESHOLD?1:0)===level)setUSBMessage("USB live · "+s.adcMessage,r.delivery==="delivery_failed"?"error":"ok");
 }catch(e){
  if(usb.session!==s||s.stopped)return;
  if(e.status===401||e.status===403)s.storageDenied=true;
  s.adcMessage=e.status===401||e.status===403?"Local alert service unavailable; restart the local dashboard.":"ADC alert connection unavailable; retrying with fresh readings.";
  setUSBMessage("USB live · "+s.adcMessage,"error");
 }finally{clearTimeout(timeout);s.abort=null;s.posting=false}
}
function handleUSBLine(s,line){
 if(s.stopped||usb.session!==s)return;
 const d=parseUSBFrame(line);
 if(d){
  const now=Date.now();
  const sourceChanged=s.latest&&s.latest.source!==d.source;
  if(sourceChanged){s.rows=[];s.adcAckBand=null;s.adcLastBand=null;s.adcMessage="";}
  s.lastFrame=now;s.received++;
  s.latest={...d,ts:now,status:risk(d)};
  s.rows.push(s.latest);if(s.rows.length>300)s.rows.shift();
  const field=displayFields(s.latest)[0];
  usb.diagnostic="Station "+d.station+" · Level "+readingValue(field.key,d[field.key])+" "+field.unit+" · Flow "+readingValue("flow_lpm",d.flow_lpm)+" L/min · Rain "+readingValue("rain_detected",d.rain_detected);
  if(d.source==="usb-relative")usb.diagnostic+=" · Raw water ADC "+d.water_level_raw+" · Rain ADC "+d.rain_raw;
  if(d.source==="usb-relative") {
   const band=d.water_level_raw>ADC_ALERT_THRESHOLD?1:0;
   if(s.adcLastBand!==band)s.adcMessage="";
   usb.message="USB live · "+(!health?.usb_operator||s.storageDenied?"Direct sensor readings; waiting for the local alert service.":s.adcMessage||(band?"ADC exceeds 1800 · checking Telegram alert…":"ADC at or below 1800 · monitoring"));
   usb.kind="ok"
  }
  else if(!health?.usb_operator||s.storageDenied){usb.message="USB live · readings displayed directly in this browser.";usb.kind="ok"}
  else if(!s.lastAck){usb.message="USB live · sensor readings received. Checking server storage…";usb.kind="ok"}
  render();if(d.source==="usb-relative")void uploadADC(s,d);else void uploadUSB(s,d);
 }else if(line.startsWith("GEONEX ")){
  usb.diagnostic="Rejected invalid USB telemetry. Upload the correct USB sketch.";renderUSB();
 }else if(line.trim()){
  let message=line.slice(0,250);
  try{const d=JSON.parse(line);if(d.type==="info"&&typeof d.message==="string")message=d.message.slice(0,250);else if(d.type==="calibration")message=d.valid?"Calibration captured.":"Calibration incomplete; record dry and full points."}catch{}
  usb.diagnostic=message;renderUSB();
 }
}
async function readUSB(s){
 let reader;
 const decoder=new TextDecoder();
 let line="",overflow=false;
 try{
  if(!s.port.readable)throw Error("USB serial stream is unavailable.");
  reader=s.port.readable.getReader();s.reader=reader;
  while(!s.stopped){
   const {value,done}=await reader.read();if(done)break;
   if(s.stopped)break;
   // Handle fragmented and multiple lines, and discard any overlong frame in full.
   for(const c of decoder.decode(value,{stream:true})){
    if(c==="\n"){if(!overflow)handleUSBLine(s,line.trimEnd());line="";overflow=false;}
    else if(!overflow){if(line.length>=512){line="";overflow=true;}else line+=c;}
   }
  }
 }catch(e){if(!s.stopped)s.closeMessage="USB connection lost. Check the cable and connect again."}
 finally{
  s.stopped=true;s.abort?.abort();
  if(reader){try{reader.releaseLock()}catch{}}
  s.reader=null;
  if(s.writePromise)await s.writePromise.catch(()=>{});
  try{await s.port.close()}catch{}
  if(usb.session===s){usb.session=null;setUSBMessage(s.closeMessage||"USB disconnected. Reconnect to resume.","");render();}
 }
}
function stopUSB(message="USB disconnected."){
 const s=usb.session;if(!s)return;
 s.stopped=true;s.closeMessage=message;s.abort?.abort();
 setUSBMessage("Closing USB port…");
 if(s.reader)void s.reader.cancel().catch(()=>{});
}
async function connectUSB(){
 if(!usbCanConnect())return;
 if(!usbSupported()){
  setUSBMessage("Direct USB requires desktop Chrome or Edge in its own HTTPS tab. Open the dashboard on your laptop.","error");
  toast("Open this dashboard in laptop Chrome or Edge to select a COM port.");
  return;
 }
 if(isDemo())setMode("live");
 const baudRate=Number($("usbBaud").value)||115200;
 usb.opening=true;setUSBMessage("Choose your ESP32 / CP210x serial port in the browser dialog.");
 let port,opened=false;
 try{
  // Must be called directly from the user's click to satisfy Web Serial permission.
  port=await navigator.serial.requestPort();
  if(isDemo()){setUSBMessage("Switch to Live mode before connecting.");return}
  await port.open({baudRate,dataBits:8,stopBits:1,parity:"none",flowControl:"none"});opened=true;
  if(isDemo()){await port.close();opened=false;return}
  const s={port,baudRate,reader:null,stopped:false,posting:false,abort:null,lastPost:0,lastFrame:0,lastAck:0,openedAt:Date.now(),writePromise:null,received:0,latest:null,rows:[],storageDenied:false};
  usb.session=s;usb.accepted=0;usb.last=null;usb.diagnostic="Waiting for GEONEX serial firmware frames…";
  setUSBMessage("USB port open · waiting for actual sensor readings.");render();
  void readUSB(s);
 }catch(e){
  if(opened&&!usb.session)try{await port.close()}catch{}
  const msg=e.name==="NotFoundError"?"No COM port selected. Plug in your ESP32 USB data cable and click Connect ESP32 again.":e.name==="SecurityError"?"USB permission blocked. Open this dashboard in a separate Chrome/Edge tab and allow the port.":"Unable to open serial port. Close Arduino Serial Monitor or Python bridge, check the USB cable, then retry.";
  setUSBMessage(msg,"error");
 }finally{usb.opening=false;renderUSB()}
}
async function sendUSBCommand(command){
 const s=usb.session;if(!s||s.stopped||s.writePromise||!s.port.writable)return;
 let writer;
 const task=(async()=>{try{writer=s.port.writable.getWriter();await writer.write(new TextEncoder().encode(command+"\n"));usb.diagnostic="Calibration command sent; waiting for ESP32 response."}catch{usb.diagnostic="Unable to send command; check USB connection."}finally{if(writer)try{writer.releaseLock()}catch{}}})();
 s.writePromise=task;renderUSB();await task;s.writePromise=null;renderUSB();
}
$("usbConnect").onclick=()=>usb.session&&!usb.session.stopped?stopUSB():connectUSB();
$("usbBaud").onchange=renderUSB;
$("usbDry").onclick=()=>{if(confirm("The water level strip must be completely dry. Record its dry calibration now?"))void sendUSBCommand("d")};
$("usbWet").onclick=()=>{if(usb.session?.latest?.source==="usb-relative"){if(confirm("Immerse only the sensing strip to its maximum safe reference level. Record this relative calibration?"))void sendUSBCommand("f");return}const v=Number($("usbDepth").value);if(!Number.isFinite(v)||v<=0||v>100||!$("usbDepth").validity.valid){toast("Enter the actual measured depth in cm.");return}if(confirm("Confirm the sensing strip is at "+v+" cm measured depth."))void sendUSBCommand("f "+v)};
if(usbSupported()&&navigator.serial.addEventListener)navigator.serial.addEventListener("disconnect",e=>{if(usb.session&&(e.target===usb.session.port||e.port===usb.session.port))stopUSB("USB cable disconnected. Reconnect when ready.")});
setInterval(()=>{
 const s=usb.session;if(!s||s.stopped)return;
 if(Date.now()-(s.lastFrame||s.openedAt)>15000){setUSBMessage("USB port open, but no valid readings. Upload the USB firmware and check the cable.","error");render()}
 else if(s.latest?.source!=="usb-relative"&&s.lastAck&&Date.now()-s.lastAck>20000)setUSBMessage("Server history is temporarily unavailable; direct USB remains connected.","error");
},5000);

function tick(){$("clock").textContent=new Date().toLocaleTimeString("en-IN",{timeZone:"Asia/Kolkata",hour12:false})}
tick();setInterval(tick,1000);const params=new URLSearchParams(location.search);let initialMode=params.get("mode");if(!initialMode)try{initialMode=sessionStorage.getItem("geonex-data-mode")}catch{}setMode(initialMode==="demo"?"demo":"live");updateSim();if(titles[params.get("view")])go(params.get("view"));refresh();setInterval(refresh,5000);
