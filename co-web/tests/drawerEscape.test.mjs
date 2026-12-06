import assert from 'node:assert/strict';
import { dismissDrawer, drawerOverlays, drawerEscapeBlocked } from '../src/drawerEscape.ts';
let closed = 0, focused = 0, prevented = 0;
const event = { key: 'Escape', defaultPrevented: false, preventDefault() { prevented++; } };
for (const [overlay, typing, modal, handled] of [[false,false,false,false],[true,true,false,false],[true,false,true,false],[true,false,false,true]]) {
  dismissDrawer({...event, defaultPrevented: handled}, overlay, typing, modal, () => { closed++; return true; }, () => { focused++; });
}
assert.deepEqual([closed, focused, prevented], [0,0,0]);
// Mobile, desktop skin overlay, and a pinned panel rendered as an overlay use the same visibility rule.
for (let i=0;i<3;i++) dismissDrawer(event, true, false, false, () => { closed++; return true; }, () => { focused++; });
assert.deepEqual([closed, focused, prevented], [3,3,3]);
dismissDrawer(event, true, false, false, () => false, () => { focused++; });
assert.equal(focused, 3);
console.log('drawerEscape: 8 scenarios passed');

// Actual computed-layout inputs: desktop column, Amber drawer, mobile pinned sheet, hidden drawer.
let layout = {};
globalThis.document = { querySelector: selector => layout[selector] ?? null };
globalThis.getComputedStyle = el => ({position: el.position});
const pane = (position, visible = true) => ({position, getClientRects: () => visible ? [{}] : []});
layout = {'aside.left.open': pane('relative'), 'aside.right.side': pane('relative')};
assert.deepEqual(drawerOverlays(), {left:false,side:false});
layout = {'aside.left.open': pane('absolute'), 'aside.right.side': pane('relative')};
assert.deepEqual(drawerOverlays(), {left:true,side:false});
layout = {'aside.right.side': pane('absolute')};
assert.deepEqual(drawerOverlays(), {left:false,side:true});
layout = {'aside.left.open': pane('absolute',false)};
assert.deepEqual(drawerOverlays(), {left:false,side:false});
console.log('drawer layout: 4 checks passed');

const overlay = {};
const ownDialog = { parentElement: overlay, matches: s => s === '.side-panel' };
const nested = { parentElement: ownDialog, matches: () => false };
const outside = { parentElement: null, matches: () => false };
assert.equal(drawerEscapeBlocked([overlay, ownDialog], overlay), false);
assert.equal(drawerEscapeBlocked([ownDialog, nested], overlay), true);
assert.equal(drawerEscapeBlocked([ownDialog, outside], overlay), true);
let restored = false;
dismissDrawer(event, true, false, drawerEscapeBlocked([ownDialog], overlay), () => true, () => { restored = true; });
assert.equal(restored, true);
console.log('panel dialog exclusion and focus: 4 checks passed');
