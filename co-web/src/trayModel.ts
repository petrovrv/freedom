// SPDX-License-Identifier: AGPL-3.0-or-later
export type TrayItem = { id: string; icon: string; label: string; badge?: string };
export function trayItems(message: unknown): TrayItem[] | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as Record<string, unknown>;
  if (m.ext !== 1 || m.t !== 'tray.set' || !Array.isArray(m.items) || m.items.length > 32) return null;
  const ids = new Set<string>(); const result: TrayItem[] = [];
  for (const x of m.items) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(x.id) || ids.has(x.id)
      || typeof x.icon !== 'string' || !x.icon || x.icon.length > 16 || typeof x.label !== 'string' || !x.label || x.label.length > 160
      || (x.badge !== undefined && (typeof x.badge !== 'string' || x.badge.length > 8))) return null;
    ids.add(x.id); result.push({id:x.id,icon:x.icon,label:x.label,...(x.badge ? {badge:x.badge}: {})});
  }
  return result;
}
export function trayPosition(r: {right:number;top:number;bottom:number} | null, w:number,h:number,vw:number,vh:number) {
  const width=Math.max(1,Math.min(w,vw-8)),height=Math.max(1,Math.min(h,vh-8));
  return {width,height,left:Math.max(4,Math.min((r?.right||vw)-width,vw-width-4)),
    top:Math.max(4,Math.min(r ? (r.bottom+height<=vh-4 ? r.bottom : r.top-height) : 4,vh-height-4))};
}
