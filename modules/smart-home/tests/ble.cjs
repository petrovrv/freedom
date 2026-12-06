const assert=require('node:assert/strict');require('../ui/ble.js');
const now=1000,row={state:'seen',updated:now,lastSeen:now,rssi:-100};
assert.equal(bleLamp(row,now).color,'rgb(239,75,60)');
assert.equal(bleLamp({...row,rssi:-45},now).color,'rgb(80,150,255)');
for(const r of [{...row,updated:969},{...row,lastSeen:819},{...row,rssi:-127},{...row,rssi:NaN},{...row,state:'unknown'}])assert.equal(bleLamp(r,now).color,'#87909d');
assert.equal(bleLamp({...row,state:'not_seen'},now).text,'нет сигнала');
console.log('PASS BLE lamp thermal palette and unavailable states');

// The legacy tray renderer needs the helper in the same frame, before header.js.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../ui/header.html'),'utf8');
const scripts=[...html.matchAll(/<script src="([^"]+)"/g)].map(m=>m[1]);
assert(scripts.findIndex(s=>s.includes('ui/ble.js'))<scripts.findIndex(s=>s.includes('ui/header.js')));
assert(scripts.filter(s=>s.includes('f=ui/')).every(s=>s.includes('v=0.14.1')));
const frame={window:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../ui/ble.js'),'utf8'),frame);
assert.equal(typeof frame.window.bleLamp,'function');
assert.equal(frame.window.bleLamp(row,now).color,'rgb(239,75,60)');
console.log('BLE frame/load-order: 4 checks passed');
