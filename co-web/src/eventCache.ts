// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.106.0: the last messages of recently opened chats, kept in this browser (IndexedDB), so a chat stays
// readable while the CO database does not answer. Per signed-in account, wiped on sign-out.
// 0.161.0: the copy is also the start of every load - the chat is shown from it at once and only the changes since its
// meta (count, newest seq, last change) come from the database. It holds all rows of the chat, hidden ones too (the
// caller splits them). Bounded: 100 chats, 60 M characters, 30 days since last opened (chatDelta.ts evictions); a small
// index store keeps the sizes so pruning never reads the messages. Never a source of truth.
import { getAuth, onAuth } from './auth';
import { evictions, type EventsMeta } from './chatDelta';
import type { ChatEvent } from './types';

const DB_NAME = 'co-cache';
const STORE = 'events';
const INDEX = 'idx'; // 0.161.0: {key, email, at, chars} of every entry
const LIMITS = { maxEntries: 100, maxChars: 60_000_000, maxAgeMs: 30 * 24 * 3600_000 };
const MAX_CHARS = 8_000_000; // larger chats are not cached

interface Entry { key: string; email: string; chatId: string; savedUtc: string; at: number; events: ChatEvent[]; meta?: EventsMeta }
interface IdxEntry { key: string; email: string; at: number; chars: number }

let dbP: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  // 0.161.0: never waits long - a blocked upgrade (an older tab holds version 1) or a slow disk gives null after 1.5 s and
  // the chat loads from the network alone; a connection closes itself when a newer page upgrades the database.
  if (dbP) return dbP;
  let gaveUp = false;
  const p = new Promise<IDBDatabase | null>((resolve) => {
    const giveUp = () => {
      gaveUp = true;
      resolve(null);
    };
    const timer = setTimeout(giveUp, 1500);
    try {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' });
        // entries of 0.106-0.160 have no index row: their store is cleared once (they had no meta anyway)
        if (!req.result.objectStoreNames.contains(INDEX)) {
          req.result.createObjectStore(INDEX, { keyPath: 'key' });
          req.transaction?.objectStore(STORE).clear();
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        if (gaveUp) {
          req.result.close(); // too late for this call: the next one opens again
          return;
        }
        req.result.onversionchange = () => {
          req.result.close();
          dbP = null;
        };
        resolve(req.result);
      };
      req.onerror = giveUp;
      req.onblocked = giveUp;
    } catch {
      giveUp();
    }
  });
  dbP = p;
  // a failed open is not kept: the next call (another load, the sign-out wipe) tries again
  void p.then((db) => {
    if (!db && dbP === p) dbP = null;
  });
  return p;
}

function done<T>(req: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

function account(): string | null {
  const a = getAuth();
  return a.status === 'signed_out' ? null : a.email;
}

async function prune(db: IDBDatabase, email: string): Promise<void> {
  const idx = ((await done(db.transaction(INDEX, 'readonly').objectStore(INDEX).getAll())) || []) as IdxEntry[];
  const drop = evictions(idx.filter((e) => e.email === email), LIMITS, Date.now());
  if (!drop.length) return;
  const tx = db.transaction([STORE, INDEX], 'readwrite');
  for (const k of drop) {
    tx.objectStore(STORE).delete(k);
    tx.objectStore(INDEX).delete(k);
  }
}

// Remember all rows of a chat just read from the database, with their meta. Never throws.
export async function saveChatEvents(chatId: string, events: ChatEvent[], meta?: EventsMeta): Promise<void> {
  const email = account();
  if (!email) return;
  try {
    const chars = JSON.stringify(events).length;
    if (chars > MAX_CHARS) return;
    const db = await open();
    if (!db) return;
    const key = email + '|' + chatId;
    const at = Date.now();
    const entry: Entry = { key, email, chatId, savedUtc: new Date().toISOString(), at, events, ...(meta ? { meta } : {}) };
    const tx = db.transaction([STORE, INDEX], 'readwrite');
    tx.objectStore(STORE).put(entry);
    await done(tx.objectStore(INDEX).put({ key, email, at, chars } satisfies IdxEntry));
    await prune(db, email);
  } catch {
    /* cache only */
  }
}

// The cached copy of a chat for the signed-in account (all rows, hidden ones too), or null.
export async function cachedChatEvents(chatId: string): Promise<{ events: ChatEvent[]; savedUtc: string; meta?: EventsMeta } | null> {
  const email = account();
  if (!email) return null;
  try {
    const db = await open();
    if (!db) return null;
    const e = (await done(db.transaction(STORE, 'readonly').objectStore(STORE).get(email + '|' + chatId))) as Entry | null;
    return e && Array.isArray(e.events) ? { events: e.events, savedUtc: e.savedUtc, meta: e.meta } : null;
  } catch {
    return null;
  }
}

async function clearAll(): Promise<void> {
  try {
    const db = await open();
    if (!db) return;
    const tx = db.transaction([STORE, INDEX], 'readwrite');
    tx.objectStore(INDEX).clear();
    await done(tx.objectStore(STORE).clear());
  } catch {
    /* ignore */
  }
}

// Sign-out of a signed-in account wipes the copies: another person may sign in in this browser next. A failed start-up
// check (no network) is not a sign-out.
let was: string = getAuth().status;
onAuth((s) => {
  if (s.status === 'signed_out' && !s.error && (was === 'signed_in' || was === 'expired')) void clearAll();
  was = s.status;
});
