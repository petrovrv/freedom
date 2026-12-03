const assert=require('node:assert/strict');require('../ui/ble.js');
const now=1000,row={state:'seen',updated:now,lastSeen:now,rssi:-100};
assert.equal(bleLamp(row,now).color,'rgb(239,75,60)');
assert.equal(bleLamp({...row,rssi:-45},now).color,'rgb(80,150,255)');
for(const r of [{...row,updated:969},{...row,lastSeen:819},{...row,rssi:-127},{...row,rssi:NaN},{...row,state:'unknown'}])assert.equal(bleLamp(r,now).color,'#87909d');
assert.equal(bleLamp({...row,state:'not_seen'},now).text,'нет сигнала');
console.log('PASS BLE lamp thermal palette and unavailable states');
