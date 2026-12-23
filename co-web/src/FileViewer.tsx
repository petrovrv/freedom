// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.132.0 (plan 10g B): one click on a file opens it inside CO (fileOpen.ts). useOpenFile() decides where: the
// module app that declared the extension its default (canvas for Office and Markdown, the study viewer for PDF), else
// the core's own viewer below for pictures and text (shown as text, never rendered: HTML and SVG source stay text,
// pictures go through <img>, which runs no script), else the old click (download). The viewer has Download and
// "Ask in chat": the selected text goes with the file's path into the composer of the file's chat.
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { livePath, viewerHref } from './FileMenu';
import { modulePageHref } from './ModulePage';
import { moduleList } from './moduleStore';
import { coreViewKind, defaultFileAction, fileAskText, fileChatPath } from './fileOpen';

import { lazyView } from './lazyView';
const FileViewer = lazyView(() => import('./FileViewerDialog'));

/** Navigation state the chat of a file takes as a composer prefill (ChatView). */
export interface FileAskState { fileAsk: { text: string; nonce: number } }

/** Opens the chat of a file with "About the file <path>: «quote»" in its composer; false when there is no such chat. */
export function askAboutFile(go: (to: string, o?: { state?: unknown; replace?: boolean }) => void, path: string, quote: string): boolean {
  const env = /^\/e\/([^/]+)/.exec(window.location.pathname)?.[1] || '';
  const to = fileChatPath(decodeURIComponent(env), livePath(path), window.location.pathname);
  if (!to || !quote.trim()) return false;
  const state: FileAskState = { fileAsk: { text: fileAskText(livePath(path), quote), nonce: Date.now() } };
  // the open chat itself: no extra history entry (Back would land in the same chat)
  go(to, { state, replace: to === window.location.pathname } as { state: unknown });
  return true;
}

export interface OpenFileArgs {
  name: string;
  /** path relative to AI-Workbench (null: not on Drive yet; only the core viewer and the fallback can open it) */
  path: string | null;
  load: () => Promise<ArrayBuffer>;
  /** the old click (download) for a file nothing opens */
  fallback: () => void;
}

/** One click on a file: [open, the viewer element to render (or null)]. */
export function useOpenFile(): [(f: OpenFileArgs) => void, ReactNode] {
  const go = useNavigate();
  const [shown, setShown] = useState<OpenFileArgs | null>(null);
  const open = (f: OpenFileArgs) => {
    const hit = defaultFileAction(moduleList(), f.name);
    if (hit && f.path) {
      const { m, a } = hit;
      if ('page' in a.open) {
        const o = a.open;
        const ui = m.ui.find((u) => u.slot === 'ui.page' && u.id === o.page);
        if (ui) {
          const href = modulePageHref(m, ui, { [o.param || 'path']: livePath(f.path) });
          // a desktop app (ui.window) gets its own window in CO Desktop; everywhere else this tab (no new tab)
          const desktop = !!(window as unknown as { coDesktop?: unknown }).coDesktop;
          if (desktop && ui.window && o.target === 'blank') window.open(href, '_blank');
          else go(href);
          return;
        }
      } else {
        const key = a.open.mode;
        const viewer = (m.modes || []).find((x) => x.key === key)?.viewer;
        const href = viewer ? viewerHref(viewer.param, f.path) : null;
        if (href) { go(href); return; }
      }
    }
    if (coreViewKind(f.name)) setShown(f);
    else f.fallback();
  };
  // on <body>: inside a draggable row of Documents/Products a selection would start a drag of the row (review 10g-B)
  const el = shown ? createPortal(<FileViewer f={shown} onClose={() => setShown(null)} />, document.body) : null;
  return [open, el];
}

