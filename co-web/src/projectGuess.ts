// SPDX-License-Identifier: AGPL-3.0-or-later
// F15.4 (SPEC §3.6b п. 4): which project a new chat belongs to, from its first message - cheap, on the client, no model:
// the words of the message against the title (heavy), the description and the titles of the recent chats of each project,
// weighted by how rare a word is among the projects. Without a clear winner the chat goes to the Inbox with the best guess as
// a hint. The caller decides who may be a candidate (own, writable, not archived, not the family room): this only ranks.
// No React, no network: node src/projectGuess.selftest.ts.

import type { Chat } from './types.ts';

/** The "project" of a chat that has none yet: the Inbox (F15.4); never a real project id. */
export const INBOX_ID = '@inbox';

export interface GuessProject {
  id: string;
  title: string;
  description?: string;
  /** titles of the project's recent chats (more of them count once per word) */
  chatTitles?: string[];
  /** last activity, ISO - only breaks a tie */
  updated?: string;
}

export interface Guess {
  projectId: string;
  score: number;
  /** a clear winner: enough weight and well ahead of the second */
  confident: boolean;
  ranked: { projectId: string; score: number }[];
}

const STOP = new Set((
  'the and for with that this from have not are was you your how what when where which can could would about into over under please need want make get ' +
  'как что это для или при так его все еще уже мне мен нужно надо можно если чтобы там тут про без под над они она оно мой моя мои наш ваш ' +
  'для між або що як це для про при він вона вже ще мені треба потрібно ' +
  'het een van voor met niet dat die dit zijn ook maar kan wil moet naar over bij'
).split(' '));

/** Lowercase, no accents (ё = е), words of 3+ letters or digits that are not in the stop list; a long word is cut to its first 5 letters (a cheap stem). */
export function stems(text: string): string[] {
  const words = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}]+/u);
  const out: string[] = [];
  for (const w of words) {
    if (w.length < 3 || STOP.has(w)) continue;
    const s = w.length > 5 ? w.slice(0, 5) : w;
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

const W_TITLE = 4;
const W_DESC = 2;
const W_CHAT = 1;
const MIN_SCORE = 3;
const LEAD = 1.5;

export function guessProject(text: string, projects: GuessProject[]): Guess | null {
  const q = stems(text);
  if (!q.length || !projects.length) return null;
  const fields = projects.map((p) => ({
    title: new Set(stems(p.title)),
    desc: new Set(stems(p.description || '')),
    chat: new Set((p.chatTitles || []).flatMap((t) => stems(t))),
  }));
  const N = projects.length;
  const df = new Map<string, number>();
  for (const f of fields) for (const s of new Set([...f.title, ...f.desc, ...f.chat])) df.set(s, (df.get(s) || 0) + 1);
  const scored = projects.map((p, i) => {
    const f = fields[i];
    let score = 0;
    for (const s of q) {
      const w = f.title.has(s) ? W_TITLE : f.desc.has(s) ? W_DESC : f.chat.has(s) ? W_CHAT : 0;
      if (w) score += w * Math.log(1 + N / (df.get(s) || 1));
    }
    return { projectId: p.id, score, updated: p.updated || '' };
  });
  scored.sort((a, b) => b.score - a.score || b.updated.localeCompare(a.updated) || a.projectId.localeCompare(b.projectId));
  if (scored[0].score <= 0) return null;
  const top = scored[0];
  const second = scored[1]?.score ?? 0;
  return {
    projectId: top.projectId,
    score: top.score,
    confident: top.score >= MIN_SCORE && top.score >= second * LEAD,
    ranked: scored.filter((x) => x.score > 0).slice(0, 5).map((x) => ({ projectId: x.projectId, score: Math.round(x.score * 100) / 100 })),
  };
}

/** The chats of the Inbox project that wait for a project: not archived, not in the trash (a draft that was started stays visible); the freshest first. */
export function inboxChats(list: Chat[]): Chat[] {
  return list.filter((c) => !c.archived && !c.trashedUtc).sort((a, b) => (b.updatedUtc || '').localeCompare(a.updatedUtc || ''));
}

/** The project a chat of the Inbox looks like it belongs to: its title and summary against the candidates (any score, the best one). */
export function hintFor(chat: Pick<Chat, 'title' | 'summary'>, pool: GuessProject[]): string {
  return guessProject(`${chat.title || ''}\n${chat.summary || ''}`, pool)?.projectId || '';
}
