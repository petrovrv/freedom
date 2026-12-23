// SPDX-License-Identifier: AGPL-3.0-or-later
// vNEXT: self-check of streamed Claude text (Bridge text_delta events) in the live bubble (run: npm test).
import { applyBridgeEvents, emptyActivity, liveText } from './activity.ts';
import type { BridgeEvent } from './types.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const equal = (a: unknown, b: unknown, what: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) failures.push(what + ': ' + JSON.stringify(a)); };
let seq = 0;
const out = (o: unknown) => ({ sequence: ++seq, source: 'agent', type: 'stdout', content: JSON.stringify(o) }) as unknown as BridgeEvent;

let st = applyBridgeEvents(emptyActivity(), [out({ type: 'text_delta', msgId: 'm1', index: 0, text: 'Hel' })]);
st = applyBridgeEvents(st, [out({ type: 'text_delta', msgId: 'm1', index: 0, text: 'lo' })]);
equal(liveText(st), ['Hello'], 'deltas accumulate');
st = applyBridgeEvents(st, [out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Hello.' }] } })]);
equal(liveText(st), ['Hello.'], 'full message replaces the draft');
st = applyBridgeEvents(st, [out({ type: 'text_delta', msgId: 'm2', index: 1, text: 'Next' })]);
equal(liveText(st), ['Hello.', 'Next'], 'next block streams after the finished one');
st = applyBridgeEvents(st, [out({ type: 'result', subtype: 'success', result: 'x' })]);
equal(liveText(st), ['Hello.'], 'result clears unfinished deltas');

if (failures.length) { console.error('activityStream selftest FAILED\n' + failures.join('\n')); process.exitCode = 1; }
else console.log('activityStream selftest ok');
