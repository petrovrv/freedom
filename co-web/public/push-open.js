// SPDX-License-Identifier: AGPL-3.0-or-later
// 10f (CO Web 0.150.0): what a tap on a push does, shared by sw.js (importScripts) and the selftest (node). Plain script, no modules.
// A tap on Android PWA can reach a window that is frozen, being reloaded or not loaded yet, so a message to the window alone is
// lost (the old behaviour: CO came forward on the page it was on). The service worker therefore also writes a pending record
// into the Cache storage (same origin, readable by the page) and the page takes it when it starts, shows itself or hears the message.
(function (g) {
  var CACHE = 'co-pending-open';
  // K7b round 3: one cache key per intent (prefix + id): a write of another tap can never be erased by the handling of this one
  var KEY_PREFIX = '/__co_open/';
  var LEGACY_KEY = '/__co_open';   // the single key of 0.150-0.153, ignored (and deleted) by the page
  // 0.154.0 (K7b): 90 s, a swiped-away PWA of Android needs ~10 s to reach the shell (and the sign-in check) after a cold start
  var TTL_MS = 90 * 1000;
  var DIAG_KEY = '/__co_open_diag';   // which branch of notificationclick ran: {branch, t, path}

  // A path of this origin: starts with one "/", no "//", no backslash, no control characters, at most 1000 characters.
  function safePath(p) {
    if (typeof p !== 'string' || p.length === 0 || p.length > 1000) return '';
    if (p.charAt(0) !== '/' || p.charAt(1) === '/' || p.indexOf('\\') >= 0 || /[\u0000-\u001f\u007f]/.test(p)) return '';
    return p;
  }

  // The path of a notification url ('/' when the url is none of ours); the origin is the page's.
  function pathOf(url, origin) {
    try {
      var u = new URL(String(url || '/'), origin);
      if (u.origin !== origin) return '/';
      return safePath(u.pathname + u.search + u.hash) || '/';
    } catch (err) {
      return '/';
    }
  }

  // K7b round 2: an intent has a unique id (consumed and cancelled ones are refused by the page), the time of the tap (the
  // lifetime never restarts when the record or a message is read later) and the environment the push was sent for.
  function newId() {
    try {
      if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    } catch (err) { /* fall through */ }
    return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  function keyOf(id) {
    return KEY_PREFIX + id;
  }
  // The neutral entry the worker opens when it has no live window to ask: it carries only the intent's id, the page validates the
  // intent (account, environment, lifetime) and goes to the destination itself.
  // When the record could not be stored (rec given) the entry carries the intent itself: destination path (a chat or a module page of
  // the push data), environment and time of the tap; the page validates all of it like a record.
  function entryPath(id, rec) {
    var q = '/?push=' + encodeURIComponent(id);
    if (rec) q += '&to=' + encodeURIComponent(rec.path) + '&env=' + encodeURIComponent(rec.env || '') + '&t=' + encodeURIComponent(String(rec.t));
    return q;
  }
  function makeRecord(path, now, env, id) {
    return { id: id || newId(), path: safePath(path) || '/', t: now, env: typeof env === 'string' ? env : '' };
  }

  // The record's path when it is fresh and valid, else ''.
  function freshPath(rec, now) {
    if (!rec || typeof rec !== 'object' || typeof rec.t !== 'number') return '';
    if (now - rec.t > TTL_MS || rec.t - now > 60 * 1000) return '';
    return safePath(rec.path);
  }

  // Is the page already there (same path and query; the hash of a card is a different place)?
  function samePlace(currentPath, wanted) {
    return currentPath === wanted;
  }

  var api = { CACHE: CACHE, KEY_PREFIX: KEY_PREFIX, LEGACY_KEY: LEGACY_KEY, keyOf: keyOf, entryPath: entryPath, DIAG_KEY: DIAG_KEY, TTL_MS: TTL_MS, safePath: safePath, pathOf: pathOf, makeRecord: makeRecord, freshPath: freshPath, samePlace: samePlace };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else g.coPushOpen = api;
})(typeof self !== 'undefined' ? self : globalThis);
