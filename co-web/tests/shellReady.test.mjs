import assert from 'node:assert/strict';
import { waitForReady } from '../src/shellReady.ts';
assert.equal(await waitForReady(() => 'ready'), 'ready');
let root = null;
setTimeout(() => { root = 'loaded'; }, 5);
assert.equal(await waitForReady(() => root, 200), 'loaded');
await assert.rejects(waitForReady(() => null, 5), /not loaded yet/);
await assert.rejects(waitForReady(() => 'other account', 100, () => { throw Error('session changed'); }), /session changed/);
console.log('shellReady: 4 checks passed');
