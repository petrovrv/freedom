// SPDX-License-Identifier: AGPL-3.0-or-later
/** Bubble-phase only: controls and dialogs get Escape first. */
export function dismissDrawer(e: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'preventDefault'>,
  overlay: boolean, typing: boolean, modal: boolean, close: () => boolean, restore: () => void): void {
  if (e.key !== 'Escape' || e.defaultPrevented || !overlay || typing || modal) return;
  e.preventDefault();
  if (close()) restore();
}

/** Layout decides: pinned columns stay open, but pinned mobile sheets are overlays. */
export function drawerOverlays(): { left: boolean; side: boolean } {
  const overlay = (selector: string) => {
    const el = document.querySelector<HTMLElement>(selector);
    return !!el?.getClientRects().length && ['absolute', 'fixed'].includes(getComputedStyle(el).position);
  };
  return { left: overlay('aside.left.open'), side: overlay('aside.right.side') };
}
