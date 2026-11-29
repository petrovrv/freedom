// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3 (SPEC §3.4a п. 1.3c): "Copy link" - one text/plain entry of two lines (the https mirror first, aiwb:// second);
// where ClipboardItem takes text/uri-list, the aiwb:// address goes into it as well. Falls back to writeText.

import { linkText } from './objMirror';
import { normalizeAddr } from './objAddr';

/** Puts the link of an address into the clipboard; true when something was copied. */
export async function copyObjLink(addr: string): Promise<boolean> {
  let text: string;
  let canon: string;
  try {
    text = linkText(location.origin, addr);
    canon = normalizeAddr(addr);
  } catch {
    return false;
  }
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (Item && navigator.clipboard?.write && Item.supports?.('text/uri-list')) {
    try {
      await navigator.clipboard.write([new Item({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/uri-list': new Blob([canon], { type: 'text/uri-list' }),
      })]);
      return true;
    } catch { /* fall back to plain text */ }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
