// SPDX-License-Identifier: AGPL-3.0-or-later
// 0.154.0: owner.json / limits.json of a host are read by the file id seen in the host folder's listing. A trashed file can still be
// read by id (Drive answers 200), and Bridge may trash and recreate the file, so the id is not trusted for ever: every read asks
// whether the file is trashed (in parallel with the read) and, every `ttlMs`, the name is looked up again.

export interface HostFileState {
  files?: Record<string, string>; // name -> file id
  resolvedAt?: Record<string, number>; // name -> when the id was last taken from a listing or a name lookup
}

export interface HostFileOps<T> {
  now(): number;
  trashed(id: string): Promise<boolean>;
  json(id: string): Promise<T>;
  find(name: string): Promise<{ id: string } | null>;
  gone(e: unknown): boolean; // the file is not found any more
}

export const RESOLVE_EVERY_MS = 10 * 60_000;

export async function readHostFile<T>(st: HostFileState, name: string, ops: HostFileOps<T>, ttlMs = RESOLVE_EVERY_MS): Promise<T | null> {
  const files = (st.files ||= {});
  const at = (st.resolvedAt ||= {});
  const id = files[name];
  if (id && ops.now() - (at[name] ?? 0) < ttlMs) {
    try {
      const [gone, data] = await Promise.all([ops.trashed(id), ops.json(id)]);
      if (!gone) return data;
    } catch (e) {
      if (!ops.gone(e)) throw e;
    }
    delete files[name]; // trashed or gone: search again by name
  }
  const f = await ops.find(name);
  if (!f) { delete files[name]; return null; }
  files[name] = f.id;
  at[name] = ops.now();
  return ops.json(f.id);
}
