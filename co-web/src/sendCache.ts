// SPDX-License-Identifier: AGPL-3.0-or-later
// vNEXT: bounded stale-while-revalidate context cache; failures are never cached.
type Entry = { value?: unknown; at: number; pending?: Promise<unknown> };
const entries = new Map<string, Entry>();
const TTL = 5 * 60_000;
export function clearSendCache(): void { entries.clear(); }
export function sendCached<T>(key: string, load: () => Promise<T>, now = Date.now()): Promise<T> {
  let e = entries.get(key);
  if (!e) {
    if (entries.size >= 128) entries.delete(entries.keys().next().value!);
    e = { at: 0 };
    entries.set(key, e);
  }
  if (!e.pending && (!('value' in e) || now - e.at >= TTL)) {
    const entry = e;
    entry.pending = Promise.resolve().then(load).then((value) => {
      entry.value = value; entry.at = Date.now(); return value;
    }).finally(() => { entry.pending = undefined; });
  }
  if ('value' in e && now - e.at < 2 * TTL) {
    void e.pending?.catch(() => undefined);
    return Promise.resolve(e.value as T);
  }
  return e.pending as Promise<T>;
}

export function autoEffortEnabled(env: string): boolean {
  try { return localStorage.getItem(`co-auto-effort:${env}`) !== 'off'; } catch { return true; }
}
export function shortEffort(agent: string, explicit: string | null | undefined, text: string, files: number, enabled: boolean): string | null {
  return explicit || (enabled && agent === 'claude' && files === 0 && !text.trimStart().startsWith('🎙')
    && Array.from(text.trim()).length <= 280 ? 'medium' : null);
}
