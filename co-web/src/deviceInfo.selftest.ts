// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.4: self-check of the "This computer" helpers (run: npm test, or node src/deviceInfo.selftest.ts).
import { doctorTone, grantsLine, parseDeviceInfo, subscriptionLine } from './deviceInfo.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const assert = {
  ok: (v: unknown, what: string) => { if (!v) failures.push(what); },
  equal: (a: unknown, b: unknown, what = 'equal') => { if (a !== b) failures.push(`${what}: ${String(a)} != ${String(b)}`); },
};

assert.equal(parseDeviceInfo(null), null, 'nothing');
assert.equal(parseDeviceInfo({ version: '1' }), null, 'no name');
assert.equal(parseDeviceInfo([]), null, 'an array');
const i = parseDeviceInfo({
  name: 'PC', version: '0.17.0', paired: true, folders: [{ id: 'docs', rights: 'Read', rules: 2 }, { rights: 'x' }, 5],
  grants: { W: 2, R: 0, X: 'many' }, subscriptions: [{ id: 'claude', installed: true, loggedIn: true, plan: 'max', version: '2.1' }, { installed: true }],
  doctor: { level: 'Warn', summary: '1 warning' }, browser: { edge: true },
});
assert.ok(i !== null, 'parsed');
assert.equal(i?.folders.length, 1, 'bad folder rows are dropped');
assert.equal(i?.folders[0].rules, 2, 'rules kept');
assert.equal(i?.subscriptions.length, 1, 'bad subscription rows are dropped');
assert.equal(i ? grantsLine(i.grants) : '', 'W 2', 'zero and non-numbers are not shown');
assert.equal(i?.doctor?.summary, '1 warning', 'doctor');
assert.equal(i?.signedIn, false, 'missing booleans are false');
assert.equal(parseDeviceInfo({ name: 'PC' })?.doctor, null, 'no doctor on a computer without Bridge');
assert.equal(grantsLine({}), 'none', 'no grants');
assert.equal(doctorTone('Fail'), 'fail', 'fail');
assert.equal(doctorTone('Warn'), 'warn', 'warn');
assert.equal(doctorTone('Ok'), 'ok', 'ok');
assert.equal(doctorTone(undefined), 'none', 'none');
assert.equal(subscriptionLine({ id: 'codex', installed: false, loggedIn: null, plan: '', version: '' }), 'codex: not installed', 'not installed');
assert.equal(subscriptionLine({ id: 'claude', installed: true, loggedIn: true, plan: 'max', version: '2.1' }), 'claude 2.1: signed in, max', 'signed in');
assert.equal(subscriptionLine({ id: 'claude', installed: true, loggedIn: null, plan: '', version: '' }), 'claude: sign-in unknown', 'unknown');

if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; } else console.log('deviceInfo selftest ok');
