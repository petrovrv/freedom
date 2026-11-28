// SPDX-License-Identifier: AGPL-3.0-or-later
// F16a: self-check of object addresses against objAddr.cases.json (run: npm test, or node src/objAddr.selftest.ts).
import { coAddr, formatAddr, normalizeAddr, parseAddr, type ObjAddr } from './objAddr.ts';
import data from './objAddr.cases.json' with { type: 'json' };

declare const process: { exitCode?: number };
const failures: string[] = [];
const equal = (a: unknown, b: unknown, what: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) failures.push(what + ': ' + JSON.stringify(a)); };
const cases = data as unknown as {
  self: string; format: { parts: ObjAddr; addr: string }[]; normalize: [string, string][]; parse: [string, ObjAddr][]; invalid: string[];
};

for (const c of cases.format) {
  equal(formatAddr(c.parts), c.addr, 'format ' + c.addr);
  equal(normalizeAddr(c.addr, cases.self), c.addr, 'formatted is normal ' + c.addr);
  equal(parseAddr(c.addr), c.parts, 'round trip ' + c.addr);
}
for (const [inp, out] of cases.normalize) {
  try { equal(normalizeAddr(inp, cases.self), out, 'normalize ' + inp); } catch (e) { failures.push('normalize threw ' + inp + ': ' + String(e)); }
}
for (const [inp, out] of cases.parse) equal(parseAddr(inp, cases.self), out, 'parse ' + inp);
for (const bad of cases.invalid) {
  let threw = 0;
  try { parseAddr(bad); } catch { threw++; }
  try { normalizeAddr(bad); } catch { threw++; }
  if (threw !== 2) failures.push('accepted invalid ' + bad);
}
for (const bad of ['aiwb://owner/co/chat/' + 'x'.repeat(2100)]) {
  let threw = 0;
  try { normalizeAddr(bad); } catch { threw++; }
  try { formatAddr(parseAddr(bad)); } catch { threw++; }
  if (threw !== 2) failures.push('accepted too long');
}
equal(coAddr.chat('', 'CHAT-1'), undefined, 'no env, no address');
equal(coAddr.msg('owner', 'CHAT-1', 26), 'aiwb://owner/co/chat/CHAT-1/msg/26', 'message helper');
equal(coAddr.project('owner', 'Freedom'), 'aiwb://owner/co/project/Freedom', 'project helper');

if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; } else console.log('objAddr selftest: ok');
