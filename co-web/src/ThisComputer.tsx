import { backgroundPoll } from './backgroundPoll';
// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.4 (SPEC §3.6c п. 10h): Settings → System → "This computer" - the former tabs of the CO Desktop side panel (Device,
// Folders, Connectors, Browser, Permissions, Activity, Owner, Subscriptions, Doctor). Read only here; the values are changed
// on that computer in the window "Doctor and device" (the tray of CO Desktop), so a browser or a phone only reads and says
// "open it on the PC". Folders, permissions and connectors are edited by DeviceEditor (CO Desktop 0.18.0+; before it the
// buttons of the native settings windows); they are the system values, overrides per project and chat: TODO.
import { useEffect, useState } from 'react';
import DeviceEditor from './DeviceEditor';
import { canEdit } from './deviceEdit';
import { doctorTone, grantsLine, parseDeviceInfo, subscriptionLine, type DesktopBridge, type DeviceInfo } from './deviceInfo';

const bridge = (): DesktopBridge | undefined => (window as unknown as { coDesktop?: DesktopBridge }).coDesktop;

export default function ThisComputerSection() {
  const d = bridge();
  const [info, setInfo] = useState<DeviceInfo | null | 'loading'>('loading');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!d?.deviceInfo) return;
    let alive = true;
    const tick = () => d.deviceInfo!().then((r) => alive && setInfo(parseDeviceInfo(r))).catch(() => alive && setInfo(null));
    tick();
    const id = backgroundPoll(tick, 15000);
    return () => { alive = false; id(); };
  }, [d]);

  // CO Resident on a Mac also has window.coDesktop, but it is not CO Desktop and has no such window
  const notDesktop = !!d && (d as { app?: string }).app !== 'co-desktop';
  if (!d || notDesktop) {
    return <p className="muted small">The settings of a computer (its folders, permissions, connectors, CO browser, subscriptions and doctor) are shown and changed in CO Desktop on that computer: open them on the PC (tray icon → Doctor and device).</p>;
  }
  if (!d.deviceInfo) return <p className="muted small">This CO Desktop is older than 0.17.0 and cannot show its settings here; it updates itself.</p>;
  if (info === 'loading') return <p className="muted small">Loading…</p>;
  if (!info) return <p className="muted small">CO Desktop did not answer.</p>;

  const run = (what: () => Promise<unknown> | undefined) => { setErr(''); Promise.resolve(what()).catch((e: unknown) => setErr(e instanceof Error ? e.message : 'failed')); };
  const open = (label: string, tab?: string, hint?: string) => (
    <button type="button" className="btn tiny" title={hint} onClick={() => run(() => d.openDevice?.(tab))}>{label}</button>
  );
  const tone = doctorTone(info.doctor?.level);
  const editable = canEdit(d);
  return (
    <>
      <dl className="kv">
        <dt>Computer</dt><dd>{info.name} · CO Desktop v{info.version}{info.managed ? ' · managed device' : ''}</dd>
        <dt>Sign-in</dt><dd>{info.signedIn ? info.account || 'signed in' : 'not signed in'} · {info.paired ? 'paired' : 'not paired'}{info.owner ? ' · owner' : ''}</dd>
        <dt>Updates</dt><dd>{info.updates}</dd>
        <dt>Doctor</dt>
        <dd>
          {info.doctor
            ? <><span className={`host-pill ${tone === 'ok' ? 'online' : tone === 'warn' ? 'stale' : 'offline'}`}>{info.doctor.level}</span> {info.doctor.summary}</>
            : 'Bridge is not on this computer'}
        </dd>
        {!editable && (
          <>
            <dt>Folders</dt>
            <dd>{info.folders.length ? info.folders.map((f) => `${f.id} (${f.rights}${f.rules ? `, ${f.rules} rules` : ''}${f.remote ? ', link' : ''})`).join(', ') : 'none connected'}</dd>
            <dt>Permissions</dt><dd>{grantsLine(info.grants)}</dd>
          </>
        )}
        <dt>Subscriptions</dt><dd>{info.subscriptions.length ? info.subscriptions.map(subscriptionLine).join('; ') : 'not checked yet'}</dd>
        <dt>CO browser</dt><dd>{info.browser.edge ? 'Microsoft Edge found' : 'Microsoft Edge is not installed'}</dd>
      </dl>
      <p className="row-actions">
        {open('Doctor and device…', undefined, 'The window of CO Desktop that works without sign-in, the site and Bridge')}
        {info.browser.edge && <button type="button" className="btn tiny" onClick={() => run(() => d.openBrowser?.())}>Open CO browser</button>}
        {!editable && open('Folders…', 'Folders', 'Connect or change the folders of this computer')}
        {!editable && open('Permissions…', 'Permissions', 'Revoke grants')}
        {open('Connectors…', 'Connectors', 'Modules and blocked sites of the CO browser are still in the native settings windows')}
        {open('Tool calls…', 'Activity', 'The log of tool calls')}
        {info.owner && open('Devices…', 'Owner', 'Pair and revoke devices - the owner only')}
      </p>
      {err && <p className="bad small">{err}</p>}
      {editable && <DeviceEditor d={d} />}
      <p className="muted tiny">{editable
        ? 'Folders, permissions and connectors are edited here; a box you tick is confirmed in a window on that computer. The other buttons open its window.'
        : 'Here this is read only; the buttons open the window on this computer. Folders, permissions and connectors are the values of the whole computer; overrides per project and per chat are not built yet.'}</p>
    </>
  );
}
