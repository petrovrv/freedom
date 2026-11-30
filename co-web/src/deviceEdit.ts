// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.4 tail (SPEC §3.6c п. 10h): Folders, Permissions and Connectors of this computer edited in Settings → This computer
// through window.coDesktop.deviceList / deviceEdit. Pure helpers; DeviceEditor.tsx draws them. CO Desktop decides: it lets
// a narrowing through and asks the person in its own window before anything is widened.
export const RIGHTS = ['read', 'create', 'edit', 'delete'] as const;
export type Right = (typeof RIGHTS)[number];

export interface EditFolder {
  id: string; place: string; rights: Right[]; project: boolean; synced: boolean; remote: boolean; system: boolean;
  rules: { path: string; rights: Right[]; same: boolean }[];
}
export interface EditGrant { id: string; cls: string; kind: string; duration: string; value: string }
export interface EditConnector { id: string; name: string; note: string; planned: boolean; supported: Right[]; rights: Right[]; folders: string[]; status: string }

export interface DeviceEditBridge {
  deviceList?: (what: 'folders' | 'grants' | 'connectors') => Promise<unknown>;
  deviceEdit?: (op: string, args?: Record<string, unknown>) => Promise<unknown>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const bool = (v: unknown): boolean => v === true;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const parseRights = (v: unknown): Right[] => RIGHTS.filter((r) => arr(v).includes(r));

export function parseFolders(raw: unknown): EditFolder[] {
  return arr(raw).flatMap((f) => {
    const x = obj(f);
    if (!x || typeof x.id !== 'string') return [];
    const rules = arr(x.rules).flatMap((r) => {
      const y = obj(r);
      return y && typeof y.path === 'string' ? [{ path: y.path, rights: parseRights(y.rights), same: bool(y.same) }] : [];
    });
    return [{ id: x.id, place: str(x.place), rights: parseRights(x.rights), project: bool(x.project), synced: bool(x.synced), remote: bool(x.remote), system: bool(x.system), rules }];
  });
}

export function parseGrants(raw: unknown): EditGrant[] {
  return arr(raw).flatMap((g) => {
    const x = obj(g);
    return x && typeof x.id === 'string' ? [{ id: x.id, cls: str(x.class), kind: str(x.kind), duration: str(x.duration), value: str(x.value) }] : [];
  });
}

export function parseConnectors(raw: unknown): EditConnector[] {
  return arr(raw).flatMap((c) => {
    const x = obj(c);
    if (!x || typeof x.id !== 'string') return [];
    return [{
      id: x.id, name: str(x.name) || x.id, note: str(x.note), planned: bool(x.planned), supported: parseRights(x.supported), rights: parseRights(x.rights),
      folders: arr(x.folders).filter((f): f is string => typeof f === 'string'), status: str(x.status),
    }];
  });
}

/** The boxes after one box is ticked or cleared, in the fixed order of the columns. */
export const toggleRight = (rights: Right[], r: Right, on: boolean): Right[] => RIGHTS.filter((x) => (x === r ? on : rights.includes(x)));

/** Ticking gives agents more: the device asks the person in its own window before it accepts. */
export const widens = (now: Right[], next: Right[]): boolean => next.some((r) => !now.includes(r));

const MESSAGES: Record<string, string> = {
  declined: 'Declined in the window of CO Desktop.',
  inactive: 'Bring the CO Desktop window to the front first: it asks you there.',
  busy: 'CO Desktop is busy with a question or asked too often; try again in a moment.',
  system_folder: 'This folder is CO’s own (large results) and is not edited here.',
  no_folder: 'That folder is gone; the list is refreshed.',
  no_grant: 'That permission is already gone; the list is refreshed.',
  no_rule: 'That subfolder row is gone; the list is refreshed.',
  planned: 'This connector is planned and cannot be set yet.',
  unknown_request: 'This CO Desktop does not know the request: update it.',
};

export const editErrorText = (e: unknown): string => {
  const m = e instanceof Error ? e.message : '';
  return MESSAGES[m] ?? (m ? `Failed: ${m}` : 'Failed');
};

/** "Read, Create" or "none" for a summary line. */
export const rightsLabel = (rights: Right[]): string => (rights.length ? rights.map((r) => r[0].toUpperCase() + r.slice(1)).join(', ') : 'none');

/** CO Desktop before 0.18.0 has no deviceList: the section keeps the read only view and the old panel buttons. */
export const canEdit = (d: DeviceEditBridge | undefined): d is Required<DeviceEditBridge> => !!d && typeof d.deviceList === 'function' && typeof d.deviceEdit === 'function';
