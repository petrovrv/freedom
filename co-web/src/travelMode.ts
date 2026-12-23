// SPDX-License-Identifier: AGPL-3.0-or-later
// vNEXT: "On the road" mode - a per-device switch (localStorage, not the profile: the phone travels, the PC stays home).
// New messages go with Sonnet / the lowest effort and a light context, background polls run 3x less often.
export const TRAVEL_KEY = 'co-travel-mode';
export const TRAVEL_POLL_FACTOR = 3;
const listeners = new Set<() => void>();

export function travelOn(): boolean {
  try { return localStorage.getItem(TRAVEL_KEY) === 'on'; } catch { return false; }
}
export function setTravel(on: boolean): void {
  try { if (on) localStorage.setItem(TRAVEL_KEY, 'on'); else localStorage.removeItem(TRAVEL_KEY); } catch { /* private mode */ }
  listeners.forEach((f) => f());
}
export function subscribeTravel(f: () => void): () => void {
  listeners.add(f);
  const onStorage = (e: StorageEvent) => { if (e.key === TRAVEL_KEY) f(); };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => { listeners.delete(f); if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage); };
}

// the lowest of the efforts the model lists: "low" when offered (Bridge rejects an effort the model does not list)
const EFFORT_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export function travelEffort(efforts: string[]): string | null {
  if (!efforts.length) return null;
  if (efforts.includes('low')) return 'low';
  const rank = (e: string) => { const i = EFFORT_RANK.indexOf(e); return i < 0 ? 99 : i; };
  return [...efforts].sort((a, b) => rank(a) - rank(b))[0];
}

// the Sonnet of the agent's model list (the newest when several), null when the list has none
export function travelModel(models: { id: string; label?: string | null }[]): string | null {
  const s = models.filter((m) => /sonnet/i.test(m.id) || /sonnet/i.test(m.label || ''));
  if (!s.length) return null;
  const ver = (m: { id: string }) => (m.id.match(/\d+(?:[.-]\d+)*/g) || []).join('.').split(/[.-]/).map(Number);
  const cmp = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; };
  return [...s].sort((a, b) => cmp(ver(b), ver(a)))[0].id;
}

export interface TravelCatalog { models?: { id: string; label?: string | null; efforts?: string[] | null }[]; efforts?: string[] }
// What a new message goes with on the road. A model or effort the person picked is kept; Claude gets Sonnet, every agent the
// lowest effort of the model that will run it (the default model's own list when none is picked).
export function travelSelection(agent: string, picked: { model: string | null; effort: string | null }, catalog: TravelCatalog | undefined): { model: string | null; effort: string | null } {
  let model = picked.model;
  let effort = picked.effort;
  const models = catalog?.models || [];
  if (agent === 'claude' && !model) model = travelModel(models);
  if (!effort) {
    const m = models.find((x) => x.id === model);
    effort = travelEffort(m?.efforts?.length ? m.efforts : catalog?.efforts || []);
  }
  return { model, effort };
}

// the last executor that ran a job of the chat, when it is a real alternative to the default one (its session is warm)
export function warmHost(events: { hostId?: string }[], online: (hostId: string) => boolean): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const h = events[i].hostId;
    if (h) return online(h) ? h : null;
  }
  return null;
}

// light context: no dossier, no module instructions; Instincts, the environment profile and the memory index stay
export function lightLevels<T extends { dossier?: string; moduleContext?: string }>(i: T, light: boolean): T {
  return light ? { ...i, dossier: '', moduleContext: '' } : i;
}

export interface NetInfo { saveData?: boolean; effectiveType?: string; rtt?: number; mobile?: boolean }
export function suggestTravel(n: NetInfo): boolean {
  if (n.saveData) return true;
  if (n.effectiveType === 'slow-2g' || n.effectiveType === '2g' || n.effectiveType === '3g') return true;
  return !!n.mobile && typeof n.rtt === 'number' && n.rtt > 300;
}
export function readNetInfo(): NetInfo {
  const c = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string; rtt?: number } }).connection;
  return { saveData: c?.saveData, effectiveType: c?.effectiveType, rtt: c?.rtt, mobile: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) };
}
const OFFERED = 'co-travel-offered';
export function travelOffer(): boolean {
  try {
    if (travelOn() || sessionStorage.getItem(OFFERED) || !suggestTravel(readNetInfo())) return false;
    sessionStorage.setItem(OFFERED, '1');
    return true;
  } catch { return false; }
}
