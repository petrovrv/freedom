// SPDX-License-Identifier: AGPL-3.0-or-later
import 'katex/dist/katex.min.css';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { onChipClick, paintChips } from './ObjChips';
import { markdownHtml } from './markdownHtml';
import { mountCopyBlocks } from './copyBlocks';

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => markdownHtml(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  // Paint chips first, while copyable text is still protected inside <pre><code>.
  useLayoutEffect(() => {
    if (!ref.current) return;
    const chips = html.includes('aiwb://') ? paintChips(ref.current) : undefined;
    const blocks = mountCopyBlocks(ref.current);
    return () => { blocks(); chips?.(); };
  }, [html]);
  return <div className="md" ref={ref} onClick={onChipClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
