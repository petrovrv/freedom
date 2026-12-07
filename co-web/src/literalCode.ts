// SPDX-License-Identifier: AGPL-3.0-or-later
import { marked } from 'marked';

/** Protect literal code while marker processors remove metadata/normalize prose.
 * Placeholders remain fenced blocks, preserving the parser boundary before a following card.
 * Within lists/quotes only the fenced part is hidden, never neighbouring questions.
 */
export function maskCodeBlocks(source: string): { text: string; restore: (text: string) => string } {
  const saved: string[] = [];
  let tag: string;
  do { tag = `COLITERAL${Math.random().toString(36).slice(2)}X`; } while (source.includes(tag));
  const save = (raw: string) => {
    saved.push(raw);
    return '```\n' + tag + (saved.length - 1) + 'X\n```\n';
  };
  const nested = (raw: string) => {
    const opening = /^[ \t]*(?:>[ \t]*)*(?:[-+*][ \t]+|[0-9]+[.)][ \t]+)?(`{3,}|~{3,})[^\n]*(?:\n|$)/gm;
    let result = '', offset = 0;
    for (let match = opening.exec(raw); match; match = opening.exec(raw)) {
      const fence = match[1];
      const closing = new RegExp('^[ \\t]*(?:>[ \\t]*)*' + fence[0] + '{' + fence.length + ',}[ \\t]*(?:\\n|$)', 'gm');
      closing.lastIndex = opening.lastIndex;
      const end = closing.exec(raw);
      const until = end ? closing.lastIndex : raw.length;
      result += raw.slice(offset, match.index) + save(raw.slice(match.index, until));
      offset = until;
      opening.lastIndex = until;
      if (until === raw.length) break;
    }
    return result + raw.slice(offset);
  };
  const text = marked.lexer(source, { gfm: true, breaks: false }).map(token =>
    token.type === 'code' ? save(token.raw) : (token.type === 'list' || token.type === 'blockquote') ? nested(token.raw) : token.raw,
  ).join('');
  return { text: saved.length ? text : source, restore: result => result.replace(
    new RegExp('```\\n' + tag + '([0-9]+)X\\n```\\n?', 'g'), (whole, i: string) => saved[Number(i)] ?? whole,
  ) };
}
