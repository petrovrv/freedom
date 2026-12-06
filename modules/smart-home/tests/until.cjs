// SPDX-License-Identifier: AGPL-3.0-or-later
// untilAt of home.js (0.15.0): «до времени» lands on the next HH:MM, also across DST. Run: TZ=Europe/Brussels node tests/until.cjs
const fs=require('fs');const src=fs.readFileSync(require('path').join(__dirname,'..','ui','home.js'),'utf8');
const fn=src.match(/function untilAt\(t\)\{[\s\S]*?return Math\.floor\(d\/1000\);\}/)[0];
const Real=Date;
function at(iso){const fixed=new Real(iso).getTime();
 class D extends Real{constructor(...a){a.length?super(...a):super(fixed);}static now(){return fixed;}}
 return new Function('Date',fn+';return untilAt;')(D);}
const fmt=s=>new Real(s*1000).toLocaleString('sv-SE',{timeZone:'Europe/Brussels'});
const cases=[['2027-03-28T12:00:00+02:00','02:30','2027-03-29 02:30:00'],['2027-03-27T12:00:00+01:00','02:30','2027-03-28 03:30:00'],
 ['2026-12-06T23:30:00+01:00','00:30','2026-12-07 00:30:00'],['2026-12-06T17:00:00+01:00','18:00','2026-12-06 18:00:00'],
 ['2026-12-06T17:00:00+01:00','17:00','2026-12-07 17:00:00'],['2027-10-31T12:00:00+01:00','02:30','2027-11-01 02:30:00']];
let ok=true;for(const [now,t,want] of cases){const got=fmt(at(now)(t));console.log(now,t,'->',got,got===want?'ok':'WANT '+want);ok&&=got===want;}
process.exit(ok?0:1);
