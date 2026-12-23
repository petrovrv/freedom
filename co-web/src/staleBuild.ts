// SPDX-License-Identifier: AGPL-3.0-or-later
// vNEXT: a page that runs an older build than the server's (chunks of the old build are gone after a deploy).

const FLAG = 'co.chunkReload.v1';
const ONCE_MS = 60_000;

/** Drop the cached shell of the service worker and ask it to look for a new worker, so that the next navigation hits the network. */
export async function dropShellCache(): Promise<void> {
  try {
    if ('caches' in window) {
      for (const k of await caches.keys()) {
        if (k.startsWith('co-shell-')) await (await caches.open(k)).delete('/');
      }
    }
    await (await navigator.serviceWorker?.getRegistration())?.update();
  } catch { /* no service worker or cache storage: a plain reload is all there is */ }
}

/** One reload per minute for a failed chunk import; false = already tried (the caller shows the error instead). */
export function reloadOnceForNewBuild(store: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage, now = Date.now()): boolean {
  try {
    const t = Number(store.getItem(FLAG));
    if (t && now - t < ONCE_MS) return false;
    store.setItem(FLAG, String(now));
  } catch { return false; }
  void dropShellCache().finally(() => window.location.reload());
  return true;
}

/** A chunk loaded: the next failure may reload again. */
export function chunkLoaded(store: Pick<Storage, 'removeItem'> = sessionStorage) {
  try { store.removeItem(FLAG); } catch { /* private mode */ }
}
