// SPDX-License-Identifier: AGPL-3.0-or-later
// Track this tab's shell entries, including raw history entries used by overlays.
// Store only URLs already visited in this tab; never navigate outside its known history.
export function trackPageHistory(win: Window, changed: () => void) {
  const field = 'coPageIndex';
  const history = win.history;
  const push = history.pushState.bind(history), replace = history.replaceState.bind(history);
  let entries: string[] = [win.location.href];
  let cursor = 0;
  let token = history.state?.coPageToken;
  if (typeof token !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(token)) token = win.crypto.randomUUID();
  const storageKey = `co.pageHistory.${token}`;
  try {
    const saved: unknown = JSON.parse(win.sessionStorage.getItem(storageKey) || 'null');
    const i = history.state?.[field];
    if (Array.isArray(saved) && saved.every((s) => typeof s === 'string') && Number.isInteger(i) && i >= 0 && saved[i] === win.location.href) {
      entries = saved; cursor = i;
    }
  } catch { /* private mode: history still works for this mount */ }
  replace({ ...history.state, [field]: cursor, coPageToken: token }, '');
  const notify = () => {
    try { win.sessionStorage.setItem(storageKey, JSON.stringify(entries)); } catch { /* storage unavailable */ }
    changed();
  };
  history.pushState = (state, unused, url) => {
    const next = cursor + 1;
    push({ ...state, [field]: next, coPageToken: token }, unused, url);
    entries = entries.slice(0, next);
    entries.push(win.location.href);
    cursor = next;
    notify();
  };
  history.replaceState = (state, unused, url) => {
    replace({ ...state, [field]: cursor, coPageToken: token }, unused, url);
    entries[cursor] = win.location.href;
    notify();
  };
  const pop = () => {
    const i = history.state?.[field];
    if (history.state?.coPageToken === token && Number.isInteger(i) && i >= 0 && i < entries.length && entries[i] === win.location.href) cursor = i;
    else {
      entries = [win.location.href]; cursor = 0;
      replace({ ...history.state, [field]: cursor, coPageToken: token }, '');
    }
    notify();
  };
  win.addEventListener('popstate', pop);
  return {
    delta(direction: -1 | 1): number {
      for (let i = cursor + direction; i >= 0 && i < entries.length; i += direction) {
        if (entries[i] !== entries[cursor]) return i - cursor;
      }
      return 0;
    },
    dispose() {
      history.pushState = push; history.replaceState = replace;
      win.removeEventListener('popstate', pop);
    },
  };
}
