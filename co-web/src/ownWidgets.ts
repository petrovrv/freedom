// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.171.0: the person's own desk widgets (co-agent/web/agent/ownwidgets-lib.php, user op own_widgets). The person's
// own agent makes them (app `appearance`, widget_save); the desk holds them as "own/<id>". The page draws one in a frame
// sandboxed to scripts only (no origin of the site: no cookies, storage or pages of CO) with a CSP that allows no request,
// so it shows only what its HTML holds and the context the page gives it (its size, its cfg, the colours of the skin).
// A sandboxed frame may still navigate itself (location, a link, meta refresh), which a CSP of its own does not stop: so
// the widget's frame lives inside a holder frame whose CSP has frame-src 'none' - the browser checks every navigation of
// a child frame against its parent's frame-src before any request leaves, and the widget cannot navigate its holder
// (sandboxed navigation flag). The holder only passes messages between the page and the widget.
// No React, no network: node src/ownWidgets.selftest.ts.
import type { WidgetSpec } from './deskWidgets.ts';

export interface OwnWidget {
  id: string;
  title: string;
  icon: string;
  description: string;
  html: string;
  size: { min: [number, number]; max: [number, number]; default: [number, number] };
}

const ID_RE = /^w-[0-9a-f]{12}$/;
const pair = (v: unknown, hMax: number): [number, number] | null =>
  Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Number.isInteger(v[1]) && v[0] >= 1 && v[0] <= 8 && v[1] >= 1 && v[1] <= hMax ? [v[0], v[1]] : null;

/** The items of an own_widgets answer; malformed ones are left out. */
export function parseOwnWidgets(v: unknown): OwnWidget[] {
  const items = (v as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const out: OwnWidget[] = [];
  for (const x of items) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    const s = (r.size ?? {}) as Record<string, unknown>;
    const min = pair(s.min, 6), max = pair(s.max, 6), def = pair(s.default, 6);
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) || typeof r.html !== 'string' || typeof r.title !== 'string' || !min || !max || !def) continue;
    out.push({ id: r.id, title: r.title, icon: typeof r.icon === 'string' && r.icon ? r.icon : '🧩', description: typeof r.description === 'string' ? r.description : '',
      html: r.html, size: { min, max, default: def } });
  }
  return out;
}

/** Own widgets as entries of the desk's widget list. */
export const ownWidgetSpecs = (list: OwnWidget[]): WidgetSpec[] => list.map((w) => ({
  type: `own/${w.id}`, title: w.title, icon: w.icon, description: w.description || 'Your own widget.',
  min: w.size.min, max: w.size.max, def: w.size.default, own: w,
}));

/** No requests, no plugins, no forms to elsewhere: inline scripts and styles, images and fonts only as data: URLs. */
export const OWN_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

/** The colours of the skin worn now (CSS variables of the page), for the widget's :root. */
export function skinColors(read: (name: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['bg', 'panel', 'panel-2', 'fg', 'muted', 'line', 'accent', 'accent-fg', 'ok', 'warn', 'bad', 'radius', 'skin-font']) {
    const v = read('--' + k).trim();
    // only values that cannot close the style element
    if (v && !/[<>{};]/.test(v)) out[k] = v;
  }
  return out;
}

/**
 * The document of the frame: the CSP first (a later meta of the widget can only narrow it), the skin's colours as CSS
 * variables, the bridge `co` (co.ctx, co.onContext(fn), co.save(cfg)), then the widget's own HTML.
 */
/** The holder of a widget: CSP frame-src 'none' (no navigation of the widget's frame anywhere), message relay only. */
// the widget's document inherits it (srcdoc): the same data: assets as OWN_CSP
export const HOLDER_CSP = "default-src 'none'; frame-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** The document of the holder frame around the widget's own document (ownSrcdoc). */
export function holderSrcdoc(inner: string): string {
  const relay = `var f=document.getElementById('w');addEventListener('message',function(e){`
    + `if(e.source===parent){f.contentWindow&&f.contentWindow.postMessage(e.data,'*');}`
    + `else if(e.source===f.contentWindow){parent.postMessage(e.data,'*');}});`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HOLDER_CSP}">`
    + `<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%;background:transparent}</style>`
    + `</head><body><iframe id="w" sandbox="allow-scripts" srcdoc="${attr(inner)}"></iframe><script>${relay}</script></body></html>`;
}

export function ownSrcdoc(html: string, colors: Record<string, string>): string {
  const vars = Object.entries(colors).map(([k, v]) => `--${k}:${v}`).join(';');
  const bridge = `(function(){var fs=[];var co={ctx:null,onContext:function(f){fs.push(f);if(co.ctx)f(co.ctx);},`
    + `save:function(cfg){parent.postMessage({coOwn:'save',cfg:cfg},'*');}};window.co=co;`
    + `addEventListener('message',function(e){if(e.source!==parent||!e.data||e.data.coOwn!=='ctx')return;co.ctx=e.data.ctx;`
    + `var r=document.documentElement.style;for(var k in co.ctx.colors)r.setProperty('--'+k,co.ctx.colors[k]);`
    + `fs.forEach(function(f){try{f(co.ctx);}catch(x){console.error(x);}});});parent.postMessage({coOwn:'ready'},'*');})();`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${OWN_CSP}">`
    + `<style>:root{${vars}}html,body{margin:0;background:transparent;color:var(--fg);font:14px/1.4 var(--skin-font,system-ui,sans-serif)}</style>`
    + `<script>${bridge}</script></head><body>${html}</body></html>`;
}
