// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/taskbarPlan.selftest.ts - the taskbar of F17a.2: the form by width, what the bar holds, Alt+1...9, the setting of the
// width, and that a window made narrow and wide again shows the same bar (nothing of it lives in the form).
import { addPin, blankDesk, deskAddr, isOnTaskbar, pinTaskbar, TASKBAR_MAX, type Desk } from './desk.ts';
import { touchRecent, type RecentItem } from './recent.ts';
import { altSlot, altTargets, isMacPlatform, moveInList, parseTaskbarMin, taskbarEntries, taskbarMode, TASKBAR_MIN_DEFAULT } from './taskbarPlan.ts';

let fail = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) fail++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
}
const E = 'env-a';
const C = (n: number) => deskAddr.chat(E, `CHAT-${n}`);
const key = (o: Partial<Parameters<typeof altSlot>[0]>) => ({ altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, ...o });
const recents = (n: number): RecentItem[] => {
  let l: RecentItem[] = [];
  for (let i = 1; i <= n; i++) l = touchRecent(l, { addr: C(i), kind: 'chat', title: `c${i}`, t: i });
  return l;
};

// ---- the form by width ----
ok('width: from 1200 full, 900-1199 icons, below 900 none', taskbarMode(1200) === 'full' && taskbarMode(1920) === 'full' && taskbarMode(1199) === 'icons'
  && taskbarMode(900) === 'icons' && taskbarMode(899) === 'none' && taskbarMode(375) === 'none');
ok('the border is a setting; a wrong one is the default', taskbarMode(1000, 1000) === 'full' && taskbarMode(1000, 1400) === 'icons'
  && parseTaskbarMin('1400') === 1400 && parseTaskbarMin('900') === 900 && parseTaskbarMin('800') === TASKBAR_MIN_DEFAULT
  && parseTaskbarMin('99999') === TASKBAR_MIN_DEFAULT && parseTaskbarMin('wide') === TASKBAR_MIN_DEFAULT && parseTaskbarMin(null) === TASKBAR_MIN_DEFAULT);

// ---- what the bar holds ----
const pins = [C(1), deskAddr.app(E, 'smart-home', 'home'), deskAddr.coreApp(E, 'explorer')];
const full = taskbarEntries(pins, recents(9), 'full');
ok('pinned first in their order, then up to 5 recent that are not pinned (newest first)', full.pinned.map((e) => e.addr).join() === pins.join()
  && full.recent.length === 5 && full.recent.every((e) => !e.pinned) && !full.recent.some((e) => pins.includes(e.addr)) && full.recent[0].addr === C(9));
ok('icons form: 3 recent', taskbarEntries(pins, recents(9), 'icons').recent.length === 3);
ok('a pinned address is not shown twice as a recent one', !taskbarEntries([C(9)], recents(9), 'full').recent.some((e) => e.addr === C(9)));
ok('no taskbar: nothing, and the lists themselves are untouched', taskbarEntries(pins, recents(3), 'none').pinned.length === 0 && pins.length === 3);
ok('the same address in another spelling is the same entry', taskbarEntries(['AIWB://env-a/co/chat/CHAT-9'], recents(9), 'full').recent.every((e) => e.addr !== C(9)));

// ---- Alt+1...9 ----
const t = altTargets(taskbarEntries(pins, recents(9), 'full'));
ok('Alt+1...9 reach the first nine in the order of the bar', t.length === 8 && t[0].addr === pins[0] && t[2].addr === pins[2] && t[3].pinned === false);
const many = altTargets(taskbarEntries(Array.from({ length: 12 }, (_, i) => C(100 + i)), recents(5), 'full'));
ok('at most nine', many.length === 9 && many[8].addr === C(108));
ok('the digit row, by the physical key', altSlot(key({ code: 'Digit1' })) === 0 && altSlot(key({ code: 'Digit9' })) === 8 && altSlot(key({ key: '5' })) === 4
  && altSlot(key({ code: 'Digit4', key: '¢' })) === 3);
ok('not the keypad: Alt+digits there type a character by its code on Windows', altSlot(key({ code: 'Numpad1' })) === -1 && altSlot(key({ code: 'Numpad3', key: '3' })) === -1);
ok('not while typing (SPEC §3.6c п. 4.5: in a field the core takes only Esc)', altSlot(key({ code: 'Digit2' }), { typing: true }) === -1 && altSlot(key({ code: 'Digit2' }), { typing: false }) === 1);
ok('Option+digit on a Mac types a character: not taken, except by CO Desktop', altSlot(key({ code: 'Digit1' }), { mac: true }) === -1 && altSlot(key({ code: 'Digit1' }), { mac: true, desktop: true }) === 0
  && altSlot(key({ code: 'Digit1' }), { mac: false }) === 0);
ok('which platform is a Mac', isMacPlatform({ platform: 'MacIntel' }) && isMacPlatform({ userAgentData: { platform: 'macOS' }, platform: 'x' }) && !isMacPlatform({ platform: 'Win32' }) && !isMacPlatform({}));
ok('not with Ctrl, Shift or Meta, not without Alt, not 0, not letters', altSlot(key({ code: 'Digit1', ctrlKey: true })) === -1 && altSlot(key({ code: 'Digit1', shiftKey: true })) === -1
  && altSlot(key({ code: 'Digit1', metaKey: true })) === -1 && altSlot(key({ code: 'Digit1', altKey: false })) === -1 && altSlot(key({ code: 'Digit0' })) === -1
  && altSlot(key({ code: 'KeyD', key: 'd' })) === -1);
ok('no taskbar, no Alt targets (the key stays the browser\'s)', altTargets(taskbarEntries(pins, recents(3), 'none')).length === 0);

// ---- the record of the desk ----
let d: Desk = blankDesk();
for (const n of [1, 2, 3]) d = (pinTaskbar(d, C(n), true) as { desk: Desk }).desk;
ok('pin on the taskbar: in the list, on the bar, not on the desk', isOnTaskbar(d, C(2)) && d.taskbar.length === 3 && d.pins.length === 0);
ok('the same shortcut may be on the desk and on the taskbar', (() => { const x = (addPin(d, C(2)) as { desk: Desk }).desk; return isOnTaskbar(x, C(2)) && x.pins.length === 1; })());
ok('unpin', !isOnTaskbar((pinTaskbar(d, C(2), false) as { desk: Desk }).desk, C(2)) && (pinTaskbar(d, C(2), false) as { desk: Desk }).desk.taskbar.length === 2);
let full12 = blankDesk();
for (let i = 0; i < TASKBAR_MAX; i++) full12 = (pinTaskbar(full12, C(i), true) as { desk: Desk }).desk;
ok('12 at most, then a message', 'error' in pinTaskbar(full12, C(99), true) && full12.taskbar.length === 12);
ok('move within the bar', moveInList(d.taskbar, C(3), 0).join() === [C(3), C(1), C(2)].join() && moveInList(d.taskbar, C(1), 9).join() === [C(2), C(3), C(1)].join()
  && moveInList(d.taskbar, C(77), 0) === d.taskbar);

// ---- a narrow window and a wide one again ----
const before = taskbarEntries(d.taskbar, recents(6), taskbarMode(1500));
const middle = taskbarEntries(d.taskbar, recents(6), taskbarMode(700));
const after = taskbarEntries(d.taskbar, recents(6), taskbarMode(1500));
ok('narrow: no bar; wide again: the same bar, the pinned list untouched', middle.pinned.length === 0 && JSON.stringify(before) === JSON.stringify(after) && d.taskbar.length === 3);

if (fail) throw new Error(`taskbar selftest: ${fail} failed`);
console.log('ALL OK');
