// SPDX-License-Identifier: AGPL-3.0-or-later
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { cutMath, pasteMath } from './mathText';

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function parser(cut: ReturnType<typeof cutMath>) {
  return new Marked({ gfm: true, breaks: false, renderer: {
    code(token) {
      if (token.lang?.trim() !== 'copy') return false;
      // cutMath may see a shorter fence inside a long one. Copy text is always literal:
      // restore the formula source before escaping it, never insert KaTeX into this block.
      const literal = token.text.replace(new RegExp(`COMATH${cut.tag}P([0-9]+)X`, 'g'),
        (whole, n: string) => cut.src[Number(n)] ?? whole);
      // Keep content newlines; the standard code renderer adds/removes one.
      return `<pre data-copy-block><code>${escapeText(literal)}</code></pre>\n`;
    },
  } });
}

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function markdownHtml(text: string): string {
  const m = cutMath(text || '');
  return pasteMath(DOMPurify.sanitize(parser(m).parse(m.text, { async: false }) as string), m);
}
