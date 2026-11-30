// SPDX-License-Identifier: AGPL-3.0-or-later
// 0.154.0: finding and making Drive folders by path, over a small backend (drive.ts gives the real one, the selftest a fake). Every
// helper takes the guard of the operation that calls it (`guard`) and checks it right after each await and before it asks Drive for
// more, writes the cache or makes a folder; none starts a guard of its own when it is given one, so a nested step can never adopt the
// account that happens to be signed in midway. Called without a guard (the top-level entry) a helper takes `newGuard()` at its start.

export interface FolderRef { id: string; createdTime?: string }

export interface FolderBackend {
  getCached(key: string): string | undefined;
  remember(key: string, id: string, chk: () => void): void;
  findFolder(parent: string, name: string): Promise<FolderRef | null>;
  listFolders(parent: string, name: string): Promise<FolderRef[]>;
  createFolder(parent: string, name: string): Promise<string>;
  newGuard(): () => void;
  gen(): number;
}

export function makeFolderOps(b: FolderBackend) {
  const inflight = new Map<string, Promise<string>>();

  async function resolveFolder(parentId: string, name: string, guard?: () => void): Promise<string | null> {
    const chk = guard ?? b.newGuard();
    chk();
    const key = `${parentId}/${name}`;
    const cached = b.getCached(key);
    if (cached) return cached;
    const f = await b.findFolder(parentId, name);
    chk();
    if (f) b.remember(key, f.id, chk);
    return f ? f.id : null;
  }

  // 0.59.0: same-named sibling folders (CO Web and Bridge creating one chat folder at once, 29.10) — every one is tried,
  // oldest first, and the branch where the rest of the path (and the leaf, for a file) exists wins; the cache keeps it.
  async function walk<T>(rootId: string, parts: string[], leaf: (dirId: string) => Promise<T | null>, guard?: () => void): Promise<T | null> {
    const chk = guard ?? b.newGuard();
    chk();
    if (!parts.length) return leaf(rootId);
    const [head, ...rest] = parts;
    const key = `${rootId}/${head}`;
    const cached = b.getCached(key);
    if (cached) {
      const hit = await walk(cached, rest, leaf, chk);
      chk();
      if (hit) return hit;
    }
    const res = await b.listFolders(rootId, head);
    chk();
    res.sort((x, y) => (x.createdTime || '').localeCompare(y.createdTime || ''));
    for (const f of res) {
      if (f.id === cached) continue;
      const hit = await walk(f.id, rest, leaf, chk);
      chk();
      if (hit) {
        b.remember(key, f.id, chk);
        return hit;
      }
    }
    return null;
  }

  async function ensureFolder(parentId: string, name: string, guard?: () => void): Promise<string> {
    const chk = guard ?? b.newGuard();
    chk();
    const key = `${parentId}/${name}`;
    const cached = b.getCached(key);
    if (cached) return cached;
    const flight = `${b.gen()}|${key}`; // one flight per account session
    const running = inflight.get(flight);
    if (running) return running;
    const p = (async () => {
      const existing = await b.findFolder(parentId, name);
      chk();
      if (existing) {
        b.remember(key, existing.id, chk);
        return existing.id;
      }
      const id = await b.createFolder(parentId, name);
      b.remember(key, id, chk);
      return id;
    })();
    inflight.set(flight, p);
    try {
      return await p;
    } finally {
      inflight.delete(flight);
    }
  }

  async function ensurePath(rootId: string, parts: string[], guard?: () => void): Promise<string> {
    const chk = guard ?? b.newGuard();
    let id = rootId;
    for (const p of parts) {
      id = await ensureFolder(id, p, chk);
      chk();
    }
    return id;
  }

  return { resolveFolder, walk, ensureFolder, ensurePath };
}
