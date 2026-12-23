// SPDX-License-Identifier: AGPL-3.0-or-later
// CO service worker: caches the app shell only. Google APIs and Drive data are never cached.
const CACHE = 'co-shell-v11'; // v11 (vNEXT): v10 may hold an index.html stored under a /assets/ address
// 0.157.1: the imported script is versioned by the build (= APP_VERSION, pushOpen.selftest checks it) and the server serves it with
// no-cache. Before, /push-open.js was cached by the browser for 7 days: a phone that had fetched an older copy ran the new
// sw.js on it, coPushOpen.entryPath was not there and a tap on a push did nothing at all (the exception was swallowed).
const SW_VERSION = '0.173.2';
importScripts('/push-open.js?v=' + SW_VERSION); // 10f: coPushOpen (path checks, the pending record of a tap)

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/favicon.ico'])));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== coPushOpen.CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Sign-in endpoints carry cookies and redirects; they must never be cached as the shell.
  if (url.pathname.startsWith('/auth/')) return;
  // vNEXT: only the SPA's own routes get the cached shell; /agent/*.php, downloads, lab pages and the rest go to the network.
  const spa = url.pathname === '/' || url.pathname === '/o' || url.pathname.startsWith('/e/') || url.pathname.startsWith('/o/') || url.pathname.startsWith('/x/');
  if (e.request.mode === 'navigate' && spa) {
    // vNEXT: cached shell first; only successful HTML may replace it in the background.
    const update = fetch(e.request).then(async (r) => {
      if (r.ok && !r.redirected && (r.headers.get('content-type') || '').includes('text/html')) {
        // a failed cache write must not lose the page that did arrive
        try { await (await caches.open(CACHE)).put('/', r.clone()); } catch { /* quota or storage off */ }
      }
      return r;
    });
    e.waitUntil(update.catch(() => undefined));
    e.respondWith(caches.match('/').then((hit) => hit || update));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    // Hashed, immutable build assets.
    e.respondWith(
      caches.match(e.request).then(
        (hit) => hit || fetch(e.request).then((r) => {
          // vNEXT: a missing chunk is answered with index.html (200, text/html) by the site: never keep it under the chunk's address
          if (r.ok && !(r.headers.get('content-type') || '').includes('text/html')) {
            const copy = r.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return r;
        }),
      ),
    );
  }
});

// --- Web Push (CO Web 0.13.0) ---

self.addEventListener('push', (e) => {
  let data;
  try {
    data = e.data?.json();
  } catch (err) {
    data = { title: 'CO', body: e.data?.text() };
  }
  data = data || {};

  e.waitUntil((async () => {
    // Skip if the user is already looking at CO (test pushes and, 0.81.0, confirmations of risky actions always show).
    // 0.101.1: a push of a chat (tag = chat id) is skipped only while that same chat is on screen; 11.11 the answers of
    // three subchats were dropped because another CO chat was open on the phone.
    const chatTag = /^CHAT-/.test(String(data.tag || '')) ? String(data.tag) : '';
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const active = list.some((c) => {
      try {
        const u = new URL(c.url);
        if (u.origin !== self.location.origin || c.visibilityState !== 'visible' || !c.focused) return false;
        return !chatTag || u.pathname.includes('/c/' + chatTag);
      } catch (err) {
        return false;
      }
    });
    // 0.157.2: each push also reports the worker's version (push:shown / push:skipped), so the site sees which sw.js a phone runs
    if (active && data.tag !== 'co-test' && !String(data.tag || '').startsWith('action-')) { await reportOpen('push:skipped'); return; }

    try {
      await self.registration.showNotification(data.title || 'CO', {
        body: data.body,
        tag: data.tag || undefined,
        renotify: !!data.tag,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        data: { url: data.url || '/', env: typeof data.env === 'string' ? data.env : '' },
      });
    } catch (err) {
      await reportOpen('push:error');
      throw err;
    }
    await reportOpen('push:shown');
  })());
});

// 0.83.1: ask an open CO window to route to the chat in place (App.tsx answers on the port); false if it does not answer in time.
// 0.150.0 (10f): the answer may be slow (a frozen window of an Android PWA wakes up after focus()), so the wait is longer; the
// window that wakes up late finds the pending record (below) and routes by itself.
function askAppToOpen(client, rec, waitMs) {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(false), waitMs);
    ch.port1.onmessage = () => {
      clearTimeout(timer);
      resolve(true);
    };
    try {
      client.postMessage({ type: 'co-open', id: rec.id, path: rec.path, t: rec.t, env: rec.env }, [ch.port2]);
    } catch (err) {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

// 0.150.0 (10f): the tap's target as a record the window can take whenever it is ready (push-open.js): a message to a frozen,
// reloading or still loading window is lost, a record in the Cache storage is not.
async function putPending(rec) {
  try {
    const c = await caches.open(coPushOpen.CACHE);
    await c.put(coPushOpen.keyOf(rec.id), new Response(JSON.stringify(rec), { headers: { 'Content-Type': 'application/json' } }));
    return true;
  } catch (err) {
    return false;   // no cache storage: the message and openWindow still work, but a missing record means nothing
  }
}
async function pendingTaken(rec) {
  try {
    const c = await caches.open(coPushOpen.CACHE);
    return !(await c.match(coPushOpen.keyOf(rec.id)));
  } catch (err) {
    return false;
  }
}
// K7b: the branch the tap took, for the next test on a phone (the page prints it: [co-push-open]); branch and time only, no path;
// the page ignores and deletes it after the record's lifetime and on sign-out
async function putDiagCache(branch) {
  try {
    const c = await caches.open(coPushOpen.CACHE);
    await c.put(coPushOpen.DIAG_KEY, new Response(JSON.stringify({ branch, t: Date.now() }), { headers: { 'Content-Type': 'application/json' } }));
  } catch (err) { /* diagnostics only */ }
}
// the branch goes to the cache (the page prints it) and to the site; the request is not waited for here (openWindow must not be delayed)
async function putDiag(branch) {
  reports.push(reportOpen(branch));
  await putDiagCache(branch);
}
// 0.157.1: the worker's side of the tap goes to the site as one short line (push.php op open_diag: which branch ran or which error
// stopped it; no path, no chat id), so that a test on a phone is visible to the agent. Never throws, never waits long.
const reports = [];
async function reportOpen(branch) {
  try {
    await fetch('/agent/push.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CO-Auth': '1' },
      credentials: 'same-origin',
      body: JSON.stringify({ op: 'open_diag', side: 'worker', swv: SW_VERSION, branch, lib: typeof coPushOpen === 'object' && typeof coPushOpen.entryPath === 'function' ? 'ok' : 'stale' }),
    });
  } catch (e2) { /* diagnostics only */ }
}
// The last resort when the branches below threw (a stale or broken coPushOpen): written WITHOUT the library, and under the same rule
// (K7b round 3): a window is never sent to the destination url. The intent is kept as a record in the Cache storage (the same key
// format as push-open.js, the page validates account, environment and lifetime) and a window opened by the worker gets the neutral
// entry "/?push=<id>"; when the record cannot be kept the entry is "/". An activation (focus / openWindow / navigate) that was
// already tried in `st` is never repeated: Chromium may have used up the right to it, and a second window would only hide the first.
async function fallbackOpen(url, env, st) {
  if (st.activated) { await putDiag('fallback:skipped-activated'); return; }
  let path = '';
  try {
    const u = new URL(String(url || '/'), self.location.origin);
    const p = u.pathname + u.search + u.hash;
    if (u.origin === self.location.origin && p.length <= 1000 && p.charAt(1) !== '/' && p.indexOf('\\') < 0 && !/[\u0000-\u001f\u007f]/.test(p)) path = p;
  } catch (e2) { /* no usable path */ }
  const now = Date.now();
  const id = 'f' + now.toString(36) + Math.random().toString(36).slice(2, 10);
  let stored = false;
  if (path && path !== '/') {
    try {
      const c = await caches.open('co-pending-open');
      await c.put('/__co_open/' + id, new Response(JSON.stringify({ id, path, t: now, env: typeof env === 'string' ? env : '' }), { headers: { 'Content-Type': 'application/json' } }));
      stored = true;
    } catch (e2) { /* the entry is then "/" */ }
  }
  const entry = new URL(stored ? '/?push=' + encodeURIComponent(id) : '/', self.location.origin).href;
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const c = list.find((x) => x.focused) || list.find((x) => x.visibilityState === 'visible') || list[0];
  st.activated = true;
  if (c) {
    try {
      await c.focus();
    } catch (e2) {
      await putDiag('fallback:focus-failed');
      return;
    }
    // a focused window is not navigated and no second one is opened: the record is taken by the page (message best effort)
    try { if (stored) c.postMessage({ type: 'co-open', id, path, t: now, env: typeof env === 'string' ? env : '' }); } catch (e2) { /* the record stays */ }
    await putDiag(stored ? 'fallback:focus-record' : 'fallback:focus-only');
    return;
  }
  try {
    await self.clients.openWindow(entry);
    await putDiag(stored ? 'fallback:open-entry' : 'fallback:open-root');
  } catch (e2) {
    await putDiag('fallback:open-failed');
  }
}
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  const st = { activated: false };
  e.waitUntil(clickBranches(e, url, st).catch(async (err) => {
    await putDiag('error:' + String(err && err.name || 'Error'));
    await fallbackOpen(url, e.notification.data?.env, st);
  }).then(() => Promise.all(reports)));
});
async function clickBranches(e, url, st) {
  const path = coPushOpen.pathOf(url, self.location.origin);
  await (async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = list.filter((c) => {
      try {
        return new URL(c.url).origin === self.location.origin;
      } catch (err) {
        return false;
      }
    });
    const c = same.find((x) => x.focused) || same.find((x) => x.visibilityState === 'visible') || same[0];
    // 0.154.0 (K7b): the record is written in every branch: a cold start (openWindow) may land on the start_url "/" of the
    // installed app instead of the url, and the page then finds the record and goes where the tap meant
    // K7b round 2: one intent (id, time of the tap, environment of the push) in the record and in the message
    const rec = coPushOpen.makeRecord(path, Date.now(), e.notification.data?.env);
    // K7b round 3: a window opened or navigated by the worker itself never gets the destination url (it could be another account's
    // page): it gets the neutral entry with the intent's id, and the page validates the intent before it goes anywhere
    // if the record could not be stored (Cache storage write failed) the entry carries the intent itself in its query
    const stored = await putPending(rec);
    const entry = new URL(coPushOpen.entryPath(rec.id, stored ? null : rec), self.location.origin).href;
    if (!c) {
      await putDiag('no-window:openWindow');
      st.activated = true;
      return self.clients.openWindow(entry);
    }
    // 0.83.1: focus first, while the click still allows it. Android Chrome (PWA) drops that right during an awaited
    // navigate() of a frozen background window, so the old order brought CO forward on its previous page.
    st.activated = true;
    try {
      await c.focus();
    } catch (err) {
      // 0.157.1: no openWindow after a failed focus (Chromium may have spent the tap's right to activate a window, and a
      // second window is never opened); the record stays and the page takes it when the person brings CO forward
      await putDiag('focus-failed:record-kept');
      return;
    }
    // 0.154.0 (K7b): from here the window is focused: no second window, and the record is NOT erased (a swiped-away PWA stays
    // a client that reloads on its last page and reaches the sign-in check later than the 5.5 s the old code waited): it
    // is taken by the page, or expires (TTL 90 s).
    // 0.150.0: no "already there" shortcut: the same page may hide behind an open panel or overlay, the window closes them
    if (await askAppToOpen(c, rec, 4000)) { await putDiag('focus:message-ok'); return; }
    // the window did not answer; if it took the record by itself (it woke up and started) all is done
    if (stored && await pendingTaken(rec)) { await putDiag('focus:taken-by-page'); return; }
    if ('navigate' in c) {
      try {
        if (await c.navigate(entry)) { await putDiag('focus:navigate-ok'); return; }
      } catch (err) { /* uncontrolled client */ }
    }
    await putDiag('focus:no-answer-record-kept');
  })();
}

self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const key = e.oldSubscription?.options.applicationServerKey;
    let sub = e.newSubscription;
    if (!sub) {
      if (!key) return;
      sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    // No bearer token in the SW; the CO Web session cookie identifies the user
    await fetch('/agent/push.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CO-Auth': '1' },
      credentials: 'same-origin',
      body: JSON.stringify({ op: 'subscribe', subscription: sub.toJSON() }),
    });
  })());
});

// --- Web Share Target (CO Web 0.14.0): stash POST /share-target in IndexedDB, then open the app ---
(() => {
  const DB_NAME = 'co-share';
  const STORE = 'shares';

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function put(db, record) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function handleShare(request) {
    try {
      const form = await request.formData();
      const str = (key) => {
        const v = form.get(key);
        return typeof v === 'string' && v.trim() ? v.trim() : undefined;
      };
      const files = form.getAll('files').filter((f) => f instanceof File && f.size > 0);
      const record = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
        createdUtc: new Date().toISOString(),
        title: str('title'),
        text: str('text'),
        url: str('url'),
        files,
      };
      const db = await openDb();
      try {
        await put(db, record);
      } finally {
        db.close();
      }
    } catch (err) {
      // Always land the user in the app
    }
    return Response.redirect(new URL('/', self.location.origin).href, 303);
  }

  self.addEventListener('fetch', (e) => {
    if (e.request.method !== 'POST') return;
    const url = new URL(e.request.url);
    if (url.origin !== self.location.origin || url.pathname !== '/share-target') return;
    e.respondWith(handleShare(e.request));
  });
})();
