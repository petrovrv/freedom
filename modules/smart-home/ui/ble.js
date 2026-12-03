// SPDX-License-Identifier: AGPL-3.0-or-later
(function(root){
  function lamp(row, now) {
    var fresh = row && Number.isFinite(row.updated) && now-row.updated<=30 && row.updated<=now+5;
    var valid = fresh && row.state==='seen' && Number.isFinite(row.rssi) && row.rssi>=-126 && row.rssi<=0 && Number.isFinite(row.lastSeen) && now-row.lastSeen<=180 && row.lastSeen<=now+5;
    if (!valid) return {color:'#87909d',text:fresh && row.state==='not_seen'?'нет сигнала':'нет свежих данных'};
    // Thermal palette: red -> orange -> warm white -> blue; -100 to -45 dBm.
    var stops=[[239,75,60],[255,166,80],[255,242,216],[80,150,255]];
    var x=Math.max(0,Math.min(1,(row.rssi+100)/55))*3, i=Math.min(2,Math.floor(x)), f=x-i;
    return {color:'rgb('+stops[i].map(function(v,k){return Math.round(v+(stops[i+1][k]-v)*f);}).join(',')+')',text:row.rssi+' dBm'};
  }
  root.bleLamp=lamp;
})(typeof window==='undefined'?globalThis:window);
