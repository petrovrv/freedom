// SPDX-License-Identifier: AGPL-3.0-or-later
// 10f (CO Web 0.150.0): what a tap on a push does, shared by sw.js (importScripts) and the selftest (node). Plain script, no modules.
// A tap on Android PWA can reach a window that is frozen, being reloaded or not loaded yet, so a message to the window alone is
// lost (the old behaviour: CO came forward on the page it was on). The service worker therefore also writes a pending record
// into the Cache storage (same origin, readable by the page) and the page takes it when it starts, shows itself or hears the message.
(function (g) {
  var CACHE = 'co-pending-open';
  var KEY = '/__co_open';
  var TTL_MS = 2 * 60 * 1000;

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

  function makeRecord(path, now) {
    return { path: safePath(path) || '/', t: now };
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

  var api = { CACHE: CACHE, KEY: KEY, TTL_MS: TTL_MS, safePath: safePath, pathOf: pathOf, makeRecord: makeRecord, freshPath: freshPath, samePlace: samePlace };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else g.coPushOpen = api;
})(typeof self !== 'undefined' ? self : globalThis);
