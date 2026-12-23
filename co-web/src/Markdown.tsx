// SPDX-License-Identifier: AGPL-3.0-or-later
import { hasMath, loadMath } from './mathText';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { onChipClick, paintChips } from './ObjChips';
import { markdownHtml } from './markdownHtml';
import { mountCopyBlocks } from './copyBlocks';

export function Markdown({ text }: { text: string }) {
  const [mathReady, setMathReady] = useState(false);
  useEffect(() => {
    if (!hasMath(text)) return;
    let live = true;
    void Promise.all([loadMath(), import('katex/dist/katex.min.css')]).then(() => { if (live) setMathReady(true); }).catch(() => undefined);
    return () => { live = false; };
  }, [text]);
  const html = useMemo(() => markdownHtml(text), [text, mathReady]);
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
