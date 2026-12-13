// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBatchFetch, DB_BATCH_READ_OPS, DB_BATCHABLE_READ_OPS, DB_PROGRESS_READ_OPS, setBatchModuleReads, batchReadAllowed } from '../src/dbBatch.ts';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const init = (op = 'projects', n = 0): RequestInit => ({ method: 'POST', body: JSON.stringify({ op, n }) });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const sent: Record<string, any>[] = [];
let failed = false;
const fetcher = createBatchFetch(async (_url, req) => {
  const body = JSON.parse(String(req.body)); sent.push(body);
  return response({ results: body.calls.map((c: { n: number }) => {
    const status = c.n === 7 && !failed ? 500 : 200;
    if (status === 500) failed = true;
    return { status, body: { n: c.n } };
  }) });
}, undefined, 25, 0);
const first = fetcher('/db', init('projects', 1));
const second = fetcher('/db', init('projects', 2));
assert.equal(sent.length, 0);
await pause(5); assert.equal(sent.length, 0);
assert.deepEqual(await (await first).json(), { n: 1 });
assert.deepEqual(await (await second).json(), { n: 2 });
assert.equal(sent.length, 1); assert.equal(sent[0].calls.length, 2);
const many = Array.from({ length: 26 }, (_, n) => fetcher('/db', init('projects', n)));
assert.equal(sent[1].calls.length, 25);
const results = await Promise.all(many);
assert.equal(sent[2].calls.length, 1);
assert.equal(results[7].status, 500); assert.equal(results[8].status, 200);
const retry = await fetcher('/db', init('projects', 7));
assert.equal(retry.status, 200); assert.equal(sent[3].calls.length, 1);
assert.equal(sent[3].calls[0].n, 7);
const oldSent: string[] = [];
const old = createBatchFetch(async (_url, req) => {
  const body = JSON.parse(String(req.body)); oldSent.push(body.op);
  return body.op === 'batch' ? response({ error: 'unknown_op' }, 400) : response({ ok: true });
}, undefined, 1, 0);
await Promise.all([old('/db', init()), old('/db', init())]);
await old('/db', init());
assert.deepEqual(oldSent, ['batch', 'projects', 'projects', 'projects']);
const passthrough: string[] = [];
const direct = createBatchFetch(async (_url, req) => { passthrough.push(String(req.body)); return response({}); });
await direct('/db', init('job_submit'));
await direct('/db', { method: 'POST', body: JSON.stringify({ gz: 'opaque' }) });
assert.equal(passthrough.length, 2);
const ctrl = new AbortController();
const aborted = fetcher('/db', { ...init(), signal: ctrl.signal }); ctrl.abort();
await assert.rejects(aborted, { name: 'AbortError' });
await pause(30); assert.equal(sent.length, 4);
const authSent: unknown[] = [];
const auth = createBatchFetch(async (_url, req) => {
  authSent.push(req.headers); return response({ results: [{ status: 200, body: {} }] });
}, undefined, 1, 0);
await Promise.all(['one', 'two'].map((token) => auth('/db', { ...init(), headers: { Authorization: token } })));
assert.equal(authSent.length, 2);
const php = readFileSync(new URL('../../co-agent/web/agent/batch-lib.php', import.meta.url), 'utf8');
const server = [...php.match(/const CO_BATCH_READ_OPS = \[([^;]+)\];/)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
assert.deepEqual([...DB_BATCH_READ_OPS], server);
setBatchModuleReads([{ enabled: true, batchReads: ['sample_read'] }, { enabled: false, batchReads: ['disabled_read'] }]);
assert.equal(batchReadAllowed('sample_read'), true); assert.equal(batchReadAllowed('disabled_read'), false);
setBatchModuleReads([]); assert.equal(batchReadAllowed('sample_read'), false);
const starts: number[] = [];
const paced = createBatchFetch(async (_url, req) => {
  starts.push(Date.now()); const body = JSON.parse(String(req.body));
  return response({ results: body.calls.map(() => ({ status: 200, body: {} })) });
}, undefined, 1, 25);
await Promise.all(Array.from({ length: 51 }, () => paced('/db', init())));
assert.equal(starts.length, 3);
assert.ok(starts[1] - starts[0] >= 20 && starts[2] - starts[1] >= 20);
// A blocked event loop must not collapse previously queued batches into one burst.
const delayedStarts: number[] = [];
const delayed = createBatchFetch(async (_url, req) => {
  delayedStarts.push(Date.now()); const body = JSON.parse(String(req.body));
  return response({ results: body.calls.map(() => ({ status: 200, body: {} })) });
}, undefined, 1, 25);
const delayedCalls = Array.from({ length: 75 }, () => delayed('/db', init()));
const blockedUntil = Date.now() + 100;
while (Date.now() < blockedUntil) { /* simulate synchronous rendering work */ }
await Promise.all(delayedCalls);
assert.equal(delayedStarts.length, 3);
assert.ok(delayedStarts[1] - delayedStarts[0] >= 25 && delayedStarts[2] - delayedStarts[1] >= 25);
const denied = createBatchFetch(async () => response({ error: 'forbidden' }, 403), undefined, 1, 0);
const deniedItems = await Promise.all([denied('/db', init()), denied('/db', init())]);
assert.deepEqual(deniedItems.map((r) => r.status), [403, 403]);
const broken = createBatchFetch(async () => response({ results: [] }), undefined, 1, 0);
await assert.rejects(broken('/db', init()), /invalid batch response/);
assert.deepEqual(DB_BATCHABLE_READ_OPS, server.filter((op) => !DB_PROGRESS_READ_OPS.includes(op)));
// An unresolved history batch and a second batch waiting on pacing must not block progress.
let releaseHistory!: () => void;
const historyGate = new Promise<void>((resolve) => { releaseHistory = resolve; });
const progressSent: string[] = [];
let historyDone = false;
const progress = createBatchFetch(async (_url, req) => {
  const body = JSON.parse(String(req.body));
  progressSent.push(body.op);
  if (body.op === 'batch') {
    await historyGate;
    return response({ results: body.calls.map(() => ({ status: 200, body: {} })) });
  }
  return response({ op: body.op });
});
const history = progress('/db', init('projects')).then(() => { historyDone = true; });
await pause(40);
assert.deepEqual(progressSent, ['batch']);
const queued = progress('/db', init('chats'));
await pause(40);
setBatchModuleReads([{ enabled: true, batchReads: [...DB_PROGRESS_READ_OPS] }]);
for (const op of DB_PROGRESS_READ_OPS) {
  assert.equal(batchReadAllowed(op), false);
  const result = progress('/db', init(op));
  assert.equal(progressSent.at(-1), op); // dispatched synchronously, with no window or pacing
  assert.deepEqual(await (await result).json(), { op });
  assert.equal(historyDone, false);
}
setBatchModuleReads([]);
releaseHistory();
await Promise.all([history, queued]);
console.log('dbBatch: batching, compatibility, and 3 immediate progress reads passed');
