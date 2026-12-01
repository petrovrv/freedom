// SPDX-License-Identifier: AGPL-3.0-or-later
// CO service worker: caches the app shell only. Google APIs and Drive data are never cached.
const CACHE = 'co-shell-v10';
// 0.157.1: the imported script is versioned by the build (= APP_VERSION, pushOpen.selftest checks it) and the server serves it with
// no-cache. Before, /push-open.js was cached by the browser for 7 days: a phone that had fetched an older copy ran the new
// sw.js on it, coPushOpen.entryPath was not there and a tap on a push did nothing at all (the exception was swallowed).
const SW_VERSION = '0.157.1';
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
  if (e.request.mode === 'navigate') {
    // Network first for the shell, cached copy when offline.
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put('/', copy));
          return r;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    // Hashed, immutable build assets.
    e.respondWith(
      caches.match(e.request).then(
        (hit) => hit || fetch(e.request).then((r) => {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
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
    if (active && data.tag !== 'co-test' && !String(data.tag || '').startsWith('action-')) return;

    await self.registration.showNotification(data.title || 'CO', {
      body: data.body,
      tag: data.tag || undefined,
      renotify: !!data.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: data.url || '/', env: typeof data.env === 'string' ? data.env : '' },
    });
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
// the last resort when the branches below threw: bring a window forward, or open the target itself
async function plainOpen(url) {
  let path = '/';
  try {
    const u = new URL(String(url || '/'), self.location.origin);
    if (u.origin === self.location.origin) path = u.pathname + u.search + u.hash;
  } catch (e2) { /* stay on "/" */ }
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const c = list.find((x) => x.focused) || list.find((x) => x.visibilityState === 'visible') || list[0];
  if (c) {
    try { await c.focus(); } catch (e2) { /* fall through to openWindow */ }
    try { if ('navigate' in c && await c.navigate(path)) return; } catch (e2) { /* uncontrolled client */ }
  }
  return self.clients.openWindow(path);
}
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(clickBranches(e, url).catch(async (err) => {
    await putDiag('error:' + String(err && err.name || 'Error'));
    await plainOpen(url);
  }).then(() => Promise.all(reports)));
});
async function clickBranches(e, url) {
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
      return self.clients.openWindow(entry);
    }
    // 0.83.1: focus first, while the click still allows it. Android Chrome (PWA) drops that right during an awaited
    // navigate() of a frozen background window, so the old order brought CO forward on its previous page.
    try {
      await c.focus();
    } catch (err) {
      await putDiag('focus-failed:openWindow');   // the record stays: openWindow may start on "/"
      return self.clients.openWindow(entry);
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
