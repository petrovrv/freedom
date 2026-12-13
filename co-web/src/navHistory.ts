// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 4): one navigation for everything - the history of the browser. Back closes the top-most thing
// (a menu, Properties, "All", Recent) and then goes to the previous page; with no previous page of the shell it goes to
// the desk. An overlay (All, Recent) holds one history entry while it is open, so the Back of a phone closes it.
import { useEffect, useRef, useState } from 'react';
import { trackPageHistory } from './pageHistory.ts';

/** Native browser history with page-only Back/Forward targets (overlays are not pages). */
export function usePageHistory() {
  const tracker = useRef<ReturnType<typeof trackPageHistory> | null>(null);
  const [, refresh] = useState(0);
  useEffect(() => {
    tracker.current = trackPageHistory(window, () => refresh((n) => n + 1));
    refresh((n) => n + 1);
    return () => { tracker.current?.dispose(); tracker.current = null; };
  }, []);
  return { back: tracker.current?.delta(-1) ?? 0, forward: tracker.current?.delta(1) ?? 0 };
}

/** Does the history of the shell hold a page before this one? (react-router numbers the entries in history.state.idx.) */
export function canGoBack(state: unknown): boolean {
  const i = (state as { idx?: unknown } | null)?.idx;
  return typeof i === 'number' && i > 0;
}

/** Things that take Esc before the shell goes back (an open menu, dialog, popup, our own overlays). */
export const ESC_TAKERS = '.co-overlay, .app-menu-scrim, .modal, .modal-back, .launcher-pop, .ex-jump-scrim, .ex-menu-scrim, .fam-lightbox, .obj-popup-scrim, .mp-pop, .file-menu .menu-pop, .chat-menu .menu';

/** Is the focus in a place where typing happens? */
export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

/** While `open`, the overlay holds a history entry; Back (or the browser's) calls `close`. */
export function useHistoryOverlay(open: boolean, close: () => void): void {
  const cb = useRef(close);
  cb.current = close;
  useEffect(() => {
    if (!open) return;
    const st = window.history.state as { idx?: number } | null;
    window.history.pushState({ ...st, idx: (st?.idx ?? 0) + 1, coOverlay: true }, '');
    const onPop = () => cb.current();
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // closed another way (✕, a choice): the entry is given back, unless a navigation has already replaced it
      if ((window.history.state as { coOverlay?: boolean } | null)?.coOverlay) window.history.back();
    };
  }, [open]);
}

/** Whether the top history entry is an overlay's (a choice made in the overlay replaces it instead of piling up). */
export const overlayOnTop = (): boolean => !!(window.history.state as { coOverlay?: boolean } | null)?.coOverlay;
