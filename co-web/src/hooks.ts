// SPDX-License-Identifier: AGPL-3.0-or-later
import { backgroundPoll } from './backgroundPoll';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { travelOn, subscribeTravel, TRAVEL_POLL_FACTOR } from './travelMode';
import type { OwnerInfo } from './types';
import { hostAlive, hostHealth } from './routing';
import { gatewayState, type GatewayState } from './gateway';

// setInterval that always calls the latest callback, pauses when disabled or tab hidden.
// 0.109.0: focus and becoming visible also call it, but not within FOCUS_GAP_MS of its last call, and after a small
// random delay. Every poll of the page used to fire at once on each window focus (about 15 database calls in one
// burst, against the hosting limit of 20 new MySQL connections a second), and Android raises focus/visibility again
// and again while the on-screen keyboard opens or closes: the chat reloaded in doublets while the user typed.
const FOCUS_GAP_MS = 5000;
const FOCUS_JITTER_MS = 1500;
// vNEXT: on the road a background poll runs every TRAVEL_POLL_FACTOR-th tick; `critical` ones (the running job) keep their pace
export function useTravel(): boolean { return useSyncExternalStore(subscribeTravel, travelOn, () => false); }
export function useInterval(fn: () => void, ms: number, enabled = true, critical = false) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    let last = Date.now();
    let pending: number | undefined;
    const run = () => {
      last = Date.now();
      ref.current();
    };
    let n = 0;
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!critical && travelOn() && n++ % TRAVEL_POLL_FACTOR) return;
      run();
    }, ms);
    const onFocus = () => {
      if (pending !== undefined || document.visibilityState !== 'visible') return;
      if (Date.now() - last < Math.min(ms, FOCUS_GAP_MS)) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        if (document.visibilityState === 'visible' && Date.now() - last >= Math.min(ms, FOCUS_GAP_MS)) run();
      }, Math.random() * FOCUS_JITTER_MS);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(id);
      if (pending !== undefined) window.clearTimeout(pending);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [ms, enabled]);
}

// 0.37.0: session of the gateway on a device as CO Desktop 0.7.11 reports it ('off' = disabled there).
export interface GatewayStatus {
  state: GatewayState;
  detail: string;
  checkedUtc: string | null;
}

export interface LocalDevice {
  deviceId: string;
  name: string;
  short: string;
  paired: boolean;
  gateway?: GatewayStatus; // remote devices (owner.json); CO Desktop's own status() is not read for it
  remote?: boolean; // 0.42.0: device reported by Bridge in owner.json, not this computer
}

// 0.42.0: device of the home PC that Bridge 1.4.1 reports in owner.json, for CO Web without CO Desktop (a phone).
export function remoteDevice(owner: OwnerInfo | null | undefined, env: string): LocalDevice | null {
  if (!owner) return null;
  const health = hostHealth(owner);
  if (!hostAlive(health)) return null;
  const candidates = (owner.devices || []).filter((d) => d && d.environmentId === env && d.online && d.deviceId);
  if (candidates.length === 0) return null;
  // 0.42.0: prefer the device whose gateway session is online
  const d = candidates.find((c) => gatewayState(c) === 'online') ?? candidates[0];
  const state = gatewayState(d);
  const gw: GatewayStatus | undefined = state ? { state, detail: '', checkedUtc: d.lastHeartbeatUtc ?? null } : undefined;
  return { deviceId: d.deviceId, name: d.name || d.shortName || d.deviceId, short: d.shortName || '', paired: true, gateway: gw, remote: true };
}

const DESKTOP_REFRESH = 'co-desktop-refresh';

// The CO Desktop this page runs in (window.coDesktop), refreshed every 10 s; null in a plain browser.
export function useLocalDevice(): LocalDevice | null {
  const [dev, setDev] = useState<LocalDevice | null>(null);
  useEffect(() => {
    const d = (window as unknown as { coDesktop?: { status?: () => Promise<LocalDevice> } }).coDesktop;
    if (!d?.status) return;
    let alive = true;
    const tick = () => d.status!().then((s) => alive && setDev(s)).catch(() => alive && setDev(null));
    tick();
    const id = backgroundPoll(tick, 10000);
    window.addEventListener(DESKTOP_REFRESH, tick);
    return () => {
      alive = false;
      id();
      window.removeEventListener(DESKTOP_REFRESH, tick);
    };
  }, []);
  return dev;
}

// Whether messages from this CO Desktop attach its device tools; remembered per computer.
export function useDeviceToggle(): [boolean, (v: boolean) => void] {
  const key = 'co.useDevice';
  const [on, setOn] = useState<boolean>(() => {
    try { return localStorage.getItem(key) !== 'off'; } catch { return true; }
  });
  const set = (v: boolean) => {
    setOn(v);
    try { localStorage.setItem(key, v ? 'on' : 'off'); } catch { /* storage unavailable */ }
  };
  return [on, set];
}

// F17a.2: the width of the window, for the form of the taskbar (SPEC §3.6c п. 6); follows a resize
export function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const f = () => setW(window.innerWidth);
    f();
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return w;
}

// F17a.1: is the window the width of a phone (desk order and live-app limit, SPEC §3.6c п. 1.5)? Follows a resize.
export function useMediaNarrow(maxWidth = 760): boolean {
  const q = `(max-width: ${maxWidth}px)`;
  const [narrow, setNarrow] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const f = () => setNarrow(m.matches);
    f();
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [q]);
  return narrow;
}
