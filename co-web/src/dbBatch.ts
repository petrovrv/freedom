// SPDX-License-Identifier: AGPL-3.0-or-later
import coreOps from './dbBatchOps.json' with { type: 'json' };

// Server compatibility allow-list; progress reads remain valid for older clients.
export const DB_BATCH_READ_OPS: readonly string[] = coreOps;
export const DB_PROGRESS_READ_OPS: readonly string[] = ['events', 'job_events', 'job_get'];
export const DB_BATCHABLE_READ_OPS = DB_BATCH_READ_OPS.filter((op) => !DB_PROGRESS_READ_OPS.includes(op));
const moduleReads = new Set<string>();
export function setBatchModuleReads(rows: unknown): void {
  moduleReads.clear();
  if (!Array.isArray(rows)) return;
  for (const row of rows) if (row?.enabled && Array.isArray(row.batchReads)) {
    for (const op of row.batchReads) if (typeof op === 'string') moduleReads.add(op);
  }
}
export function batchReadAllowed(op: string): boolean {
  return !DB_PROGRESS_READ_OPS.includes(op) && (DB_BATCHABLE_READ_OPS.includes(op) || moduleReads.has(op));
}

type Send = (url: string, init: RequestInit) => Promise<Response>;
type Item = { body: Record<string, unknown>; init: RequestInit; resolve: (r: Response) => void; reject: (e: unknown) => void };

/** Preserve fetch responses so existing callers retain their status handling and per-read retry policy. */
export function createBatchFetch(send: Send, allowed = batchReadAllowed, windowMs = 25, gapMs = 200): Send {
  let disabled = false;
  let nextStart = 0;
  const queues = new Map<string, { items: Item[]; timer: ReturnType<typeof setTimeout> }>();
  async function paced(url: string, init: RequestInit): Promise<Response> {
    // Recheck after waking: a busy event loop can release several timers at once.
    while (Date.now() < nextStart) {
      await new Promise((r) => setTimeout(r, nextStart - Date.now()));
    }
    nextStart = Date.now() + gapMs;
    return send(url, init);
  }
  async function flush(key: string, url: string): Promise<void> {
    const q = queues.get(key);
    if (!q) return;
    clearTimeout(q.timer);
    queues.delete(key);
    const items = q.items.filter((item) => !item.init.signal?.aborted);
    if (!items.length) return;
    const singles = () => Promise.all(items.map(async (item) => {
      try { item.resolve(await paced(url, item.init)); } catch (e) { item.reject(e); }
    }));
    if (disabled) { await singles(); return; }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await paced(url, { ...items[0].init, signal: ctrl.signal,
        body: JSON.stringify({ op: 'batch', calls: items.map((i) => i.body) }) });
      if (res.status === 400) {
        const body = await res.clone().json().catch(() => null);
        if (body?.error === 'unknown_op' || body?.error === 'unknown op') {
          disabled = true;
          await singles();
          return;
        }
      }
      if (!res.ok) { for (const item of items) item.resolve(res.clone()); return; }
      const data = await res.json();
      if (!Array.isArray(data?.results) || data.results.length !== items.length
          || data.results.some((r: { status?: number; body?: unknown }) => !Number.isInteger(r?.status)
            || r.status! < 200 || r.status! > 599 || !r.body || typeof r.body !== 'object')) {
        throw new Error('invalid batch response');
      }
      data.results.forEach((r: { status: number; body: object }, index: number) => {
        items[index].resolve(new Response(JSON.stringify(r.body), { status: r.status,
          headers: { 'Content-Type': 'application/json' } }));
      });
    } catch (e) { for (const item of items) item.reject(e); }
    finally { clearTimeout(timer); }
  }
  return (url, init) => {
    let body: Record<string, unknown>;
    try { body = JSON.parse(typeof init.body === 'string' ? init.body : 'null'); }
    catch { return send(url, init); }
    if (!body || body.gz || typeof body.op !== 'string' || !allowed(body.op) || init.method !== 'POST') return send(url, init);
    if (disabled) return paced(url, init);
    if (init.signal?.aborted) return Promise.reject(init.signal.reason);
    const key = JSON.stringify([url, Array.from(new Headers(init.headers).entries()), init.credentials, init.cache]);
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      const done = (r: Response) => { init.signal?.removeEventListener('abort', abort); resolve(r); };
      const failed = (e: unknown) => { init.signal?.removeEventListener('abort', abort); reject(e); };
      init.signal?.addEventListener('abort', abort, { once: true });
      let q = queues.get(key);
      if (!q) {
        q = { items: [], timer: setTimeout(() => void flush(key, url), windowMs) };
        queues.set(key, q);
      }
      q.items.push({ body, init, resolve: done, reject: failed });
      if (q.items.length === 25) void flush(key, url);
    });
  };
}
