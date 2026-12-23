// SPDX-License-Identifier: AGPL-3.0-or-later
// vNEXT: bounded context cache; failures are never cached. A value older than TTL is refreshed on use: the caller waits
// for the fresh one up to maxWait ms and gets the old one after that (or when the refresh fails).
type Entry = { value?: unknown; at: number; pending?: Promise<unknown> };
const entries = new Map<string, Entry>();
const TTL = 60_000;
const MAX_WAIT = 1500;
// vNEXT: no argument = everything; with `part` only the keys that contain it (e.g. ':protocol:<chatId>:')
export function clearSendCache(part?: string): void {
  if (!part) { entries.clear(); return; }
  for (const k of [...entries.keys()]) if (k.includes(part)) entries.delete(k);
}
export function sendCached<T>(key: string, load: () => Promise<T>, now = Date.now(), maxWait = MAX_WAIT): Promise<T> {
  let e = entries.get(key);
  if (!e) {
    if (entries.size >= 128) entries.delete(entries.keys().next().value!);
    e = { at: 0 };
    entries.set(key, e);
  }
  const has = 'value' in e;
  if (has && now - e.at < TTL) return Promise.resolve(e.value as T);
  if (!e.pending) {
    const entry = e;
    entry.pending = Promise.resolve().then(load).then((value) => {
      entry.value = value; entry.at = Date.now(); return value;
    }).finally(() => { entry.pending = undefined; });
  }
  const fresh = e.pending as Promise<T>;
  if (!has) return fresh;
  const old = e.value as T;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([fresh.catch(() => old), new Promise<T>((r) => { timer = setTimeout(() => r(old), maxWait); })])
    .finally(() => clearTimeout(timer));
}

export function autoEffortEnabled(env: string): boolean {
  try { return localStorage.getItem(`co-auto-effort:${env}`) !== 'off'; } catch { return true; }
}
// vNEXT: Bridge rejects an effort the model does not list, and a default below medium must not be raised:
// medium qualifies only when it is listed and sits below the model's default level.
export function mediumEffortOk(efforts: string[], defaultEffort: string | null | undefined): boolean {
  const m = efforts.indexOf('medium');
  const d = defaultEffort ? efforts.indexOf(defaultEffort) : -1;
  return m >= 0 && d >= 0 && m < d;
}
// vNEXT: the same check against a catalog entry of an executor (owner.json agents[agent]) for the model picked
export function mediumOkFor(cat: { efforts?: string[] | null; defaultEffort?: string | null; models?: { id: string; efforts?: string[] | null; defaultEffort?: string | null }[] } | undefined, model: string | null | undefined): boolean {
  if (!cat) return false;
  const m = model ? (cat.models || []).find((x) => x.id === model) : undefined;
  const efforts = (m?.efforts?.length ? m.efforts : cat.efforts) || [];
  return mediumEffortOk(efforts, m?.defaultEffort || (model ? null : cat.defaultEffort));
}
export function shortEffort(agent: string, explicit: string | null | undefined, text: string, files: number, enabled: boolean): string | null {
  return explicit || (enabled && agent === 'claude' && files === 0 && !text.trimStart().startsWith('🎙')
    && Array.from(text.trim()).length <= 280 ? 'medium' : null);
}
