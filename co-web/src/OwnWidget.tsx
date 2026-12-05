// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.171.0: one of the person's own desk widgets (ownWidgets.ts) in a frame sandboxed to scripts only. The frame
// tells it is ready, gets its context (size, cfg, the skin's colours) and may ask to keep a new cfg of its own desk item;
// a message from any other window is ignored, and the cfg is cleaned like every desk cfg (deskPages.ts setItemCfg).
// The sandbox cannot forbid a frame to navigate itself (location, a link, meta refresh): a second load of the frame means
// it left its document, and the widget is stopped (the frame removed) until the page is opened again.
import { useEffect, useMemo, useRef, useState } from 'react';
import { SkinGlyph } from './SkinGlyph';
import type { CfgValue, DeskItem } from './deskPages';
import { ownSrcdoc, skinColors, type OwnWidget as Own } from './ownWidgets';

const colorsNow = () => skinColors((n) => getComputedStyle(document.documentElement).getPropertyValue(n));

export function OwnWidget({ w, item, cls, onCfg }: { w: Own; item: DeskItem; cls: string; onCfg: (c: Record<string, CfgValue>) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const loads = useRef(0);
  const [stopped, setStopped] = useState(false);
  const doc = useMemo(() => ownSrcdoc(w.html, colorsNow()), [w.html]);
  const ctx = { w: item.w, h: item.h, cls, cfg: item.cfg ?? {} };
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const onCfgRef = useRef(onCfg);
  onCfgRef.current = onCfg;
  const send = () => frame.current?.contentWindow?.postMessage({ coOwn: 'ctx', ctx: { ...ctxRef.current, colors: colorsNow() } }, '*');
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow || !e.data || typeof e.data !== 'object') return;
      if (e.data.coOwn === 'ready') send();
      else if (e.data.coOwn === 'save' && e.data.cfg && typeof e.data.cfg === 'object' && !Array.isArray(e.data.cfg)) onCfgRef.current(e.data.cfg);
    };
    window.addEventListener('message', on);
    // a new skin: the widget follows its colours
    const look = new MutationObserver(send);
    look.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-skin', 'data-skin-style'] });
    return () => { window.removeEventListener('message', on); look.disconnect(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // a new HTML of the widget loads the frame anew: that is not a navigation
  useEffect(() => { loads.current = 0; setStopped(false); }, [doc]);
  useEffect(send, [item.w, item.h, cls, JSON.stringify(item.cfg ?? {})]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="dw dw-own home-postit" aria-label={w.title}>
      <h2><SkinGlyph icon={w.icon} /> {w.title}</h2>
      {stopped
        ? <p className="dw-state" role="alert">This widget tried to open another page and was stopped.</p>
        : <iframe ref={frame} className="dw-own-frame" title={w.title} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={doc}
          onLoad={() => { if (++loads.current > 1) setStopped(true); }} />}
    </section>
  );
}
