// SPDX-License-Identifier: AGPL-3.0-or-later
// F16a (SPEC §3.4a п. 1): object addresses aiwb://<env>[@<installation>]/<module>/<type>/<id>[/<type>/<id>…][@<version>][#<fragment>].
// An address is a URI, not a path: every segment is percent-encoded (RFC 3986, UTF-8, upper-case hex); our own ids
// (CHAT-…, numbers, hex, ULID) are unreserved and stay as they are. Comparison uses the normalized form (only unreserved
// characters are decoded). The canonical address inside an installation has no @<installation>. The PHP twin is
// co-agent/web/agent/objects-lib.php; both run the cases of objAddr.cases.json.

export interface ObjAddr {
  env: string;
  installation?: string; // DNS name, lower case; only at the border of an installation
  module: string;
  path: { type: string; id: string }[]; // decoded segments, at least one pair
  version?: string;
  fragment?: string;
}

let configuredInstallation: string | undefined;
export function setSelfInstallation(value: unknown): void {
  configuredInstallation = typeof value === 'string' && value.length <= 253 && HOST.test(value.toLowerCase()) ? value.toLowerCase() : undefined;
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;
const MAX_LEN = 2048; // objects.addr / links.*_addr columns
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Percent-encodes everything but the unreserved characters (so / ? # @ % : \ * " < > | and space always are). */
export function encodeSeg(s: string): string {
  let out = '';
  for (const ch of s) {
    if (UNRESERVED.test(ch)) { out += ch; continue; }
    for (const b of new TextEncoder().encode(ch)) out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/** Decodes a raw segment; throws on a broken %-escape or invalid UTF-8. */
export function decodeSeg(raw: string): string {
  if (/%(?![0-9A-Fa-f]{2})/.test(raw)) throw new Error('bad percent-escape');
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; ) {
    if (raw[i] === '%') { bytes.push(parseInt(raw.slice(i + 1, i + 3), 16)); i += 3; continue; }
    for (const b of new TextEncoder().encode(raw[i])) bytes.push(b);
    i++;
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(new Uint8Array(bytes));
}

// A raw segment as it should be compared: hex upper-case, unreserved characters decoded, everything else encoded
// (also literal sub-delimiters, so a+b and a%2Bb - one id after decoding - are one address, as formatAddr writes it).
function normSeg(raw: string): string {
  decodeSeg(raw); // validates
  let out = '';
  for (let i = 0; i < raw.length; ) {
    if (raw[i] === '%') {
      const hex = raw.slice(i + 1, i + 3).toUpperCase();
      const c = String.fromCharCode(parseInt(hex, 16));
      out += UNRESERVED.test(c) ? c : '%' + hex;
      i += 3;
      continue;
    }
    const cp = raw.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    out += encodeSeg(ch);
    i += ch.length;
  }
  return out;
}

function splitRaw(addr: string): { auth: string; segs: string[]; version?: string; fragment?: string } {
  if (addr.length > MAX_LEN * 3) throw new Error('address too long');
  const m = /^aiwb:\/\/([^/?#]*)(\/[^?#]*)(#[\s\S]*)?$/i.exec(addr.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, ''));
  if (!m) throw new Error('not an aiwb:// address');
  const segs = m[2].slice(1).split('/');
  if (segs.length < 3 || segs.length % 2 === 0 || segs.some((s) => s === '')) throw new Error('need <module>/<type>/<id>[/<type>/<id>…]');
  let version: string | undefined;
  const last = segs[segs.length - 1];
  const at = last.indexOf('@');
  if (at >= 0) {
    version = last.slice(at + 1);
    segs[segs.length - 1] = last.slice(0, at);
    if (!version || version.includes('@') || !segs[segs.length - 1]) throw new Error('bad @version');
  }
  if (segs.slice(0, -1).some((s) => s.includes('@'))) throw new Error('@ inside a segment must be encoded');
  const fragment = m[3] !== undefined ? m[3].slice(1) : undefined;
  if (fragment === '') throw new Error('empty #fragment');
  return { auth: m[1], segs, version, fragment };
}

/** Parses an address (decoded segments). selfInstallation: own DNS name, folded into the canonical form without @. */
export function parseAddr(addr: string, selfInstallation: string | undefined = configuredInstallation): ObjAddr {
  const { auth, segs, version, fragment } = splitRaw(addr);
  const at = auth.indexOf('@');
  const envRaw = at >= 0 ? auth.slice(0, at) : auth;
  if (envRaw.includes(':')) throw new Error(': in env');
  let installation = at >= 0 ? auth.slice(at + 1).toLowerCase() : undefined;
  if (!envRaw) throw new Error('empty env');
  if (installation !== undefined && (!HOST.test(installation) || installation.length > 253)) throw new Error('bad installation');
  if (installation && selfInstallation && installation === selfInstallation.toLowerCase()) installation = undefined;
  const dec = segs.map(decodeSeg);
  const path: { type: string; id: string }[] = [];
  for (let i = 1; i < dec.length; i += 2) path.push({ type: dec[i], id: dec[i + 1] });
  return {
    env: decodeSeg(envRaw), ...(installation ? { installation } : {}), module: dec[0], path,
    ...(version !== undefined ? { version: decodeSeg(version) } : {}),
    ...(fragment !== undefined ? { fragment: decodeSeg(fragment) } : {}),
  };
}

/** Builds an address from decoded parts. */
export function formatAddr(a: ObjAddr): string {
  if (!a.env || !a.module || !a.path.length || a.path.some((p) => !p.type || !p.id)) throw new Error('incomplete address');
  if (a.installation !== undefined && !HOST.test(a.installation)) throw new Error('bad installation');
  let s = `aiwb://${encodeSeg(a.env)}${a.installation ? '@' + a.installation : ''}/${encodeSeg(a.module)}`;
  for (const p of a.path) s += `/${encodeSeg(p.type)}/${encodeSeg(p.id)}`;
  if (a.version !== undefined) s += '@' + encodeSeg(a.version);
  if (a.fragment !== undefined) s += '#' + encodeSeg(a.fragment);
  if (s.length > MAX_LEN) throw new Error('address too long');
  return s;
}

/** Normalized form for comparison and storage: scheme lower case, hex upper case, unreserved decoded, own installation dropped. */
export function normalizeAddr(addr: string, selfInstallation: string | undefined = configuredInstallation): string {
  parseAddr(addr, selfInstallation);
  const { auth, segs, version, fragment } = splitRaw(addr);
  const at = auth.indexOf('@');
  let inst = at >= 0 ? auth.slice(at + 1).toLowerCase() : '';
  if (inst && selfInstallation && inst === selfInstallation.toLowerCase()) inst = '';
  if (inst && !HOST.test(inst)) throw new Error('bad installation');
  const env = at >= 0 ? auth.slice(0, at) : auth;
  if (!env) throw new Error('empty env');
  if (env.includes(':')) throw new Error(': in env');
  let s = `aiwb://${normSeg(env)}${inst ? '@' + inst : ''}/${segs.map(normSeg).join('/')}`;
  if (version !== undefined) s += '@' + normSeg(version);
  if (fragment !== undefined) s += '#' + normSeg(fragment);
  if (s.length > MAX_LEN) throw new Error('address too long');
  return s;
}

// formatAddr for the UI and the agent context: undefined instead of a throw (an odd project.json without env must not
// break the chat view or a turn)
function safeAddr(a: ObjAddr): string | undefined {
  try { return formatAddr(a); } catch { return undefined; }
}

/** Address of a chat, a message of it (by its #number) and a project; env = the environment that owns the project. */
export const coAddr = {
  chat: (env: string, chatId: string) => safeAddr({ env, module: 'co', path: [{ type: 'chat', id: chatId }] }),
  msg: (env: string, chatId: string, seq: number) =>
    safeAddr({ env, module: 'co', path: [{ type: 'chat', id: chatId }, { type: 'msg', id: String(seq) }] }),
  project: (env: string, projectId: string) => safeAddr({ env, module: 'co', path: [{ type: 'project', id: projectId }] }),
};
