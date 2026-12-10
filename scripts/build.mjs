import fs from 'node:fs';
fs.rmSync('dist',{recursive:true,force:true});fs.mkdirSync('dist/server',{recursive:true});
const fileMap={page:'app/index.html',script:'app/main.js',styles:'app/style.css',serviceWorker:'app/sw.js',firmware:'firmware/GeoNex.ino',usbFirmware:'firmware/GeoNex_USB.ino',threeSensorFirmware:'firmware/GeoNex_Three_Sensors.ino',configExample:'firmware/config.example.h',analysisPy:'integrations/geonex_analysis.py',relayPy:'integrations/geonex_telegram_relay.py',relayWindowsPy:'integrations/geonex_relay_windows.py',guide:'README.md'};
let source='const ASSETS='+JSON.stringify(Object.fromEntries(Object.entries(fileMap).map(([k,v])=>[k,fs.readFileSync(v,'utf8')])))+';\n';
source+=fs.readFileSync('worker/telegram.js','utf8')+'\n'+fs.readFileSync('worker/relay.js','utf8')+'\n'+fs.readFileSync('worker/index.js','utf8');
fs.writeFileSync('dist/server/index.js',source);
