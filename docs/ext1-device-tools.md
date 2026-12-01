# ext/1 `device.tools` and device ops (Freedom F10, SPEC §3.6)

How a module brings tools to the devices of a workbench (CO Desktop on Windows, CO Resident on the Mac) and how its
settings page acts on the device it is shown on. The core knows no module by name: everything below comes from the
module's `module.json` through `db.php modules_list`.

## Manifest

```jsonc
{
  "provides": {
    "ui": [{ "slot": "ui.settings", "id": "settings", "entry": "ui/settings.html" }],
    "deviceTools": [
      // script tool: device/<file> of the module, run on the device
      { "name": "mymod_scan", "class": "R", "description": "…", "input": { "type": "object", "properties": {} },
        "run": "device/scan.py", "platforms": ["windows", "macos"], "untrusted": true },
      // native tool: no "run"; served by the part of the module compiled into the app (IModuleNativePart, same id)
      { "name": "mymod_open", "class": "N" }
    ],
    "deviceOps": ["mymod_folder_add", "mymod_status"]
  },
  "device": { "default": "on", "warning": "Shown before the module is switched on on a device.", "ops": "device/ops.py" }
}
```

- All of it needs the permission `device.tools` (the owner agrees to it when enabling the module); without it the
  server lists no device part and the device loads none.
- `name` `[a-z][a-z0-9_]{2,63}`, unique; a name the core already uses is skipped on the device.
- `class` (also accepted as `risk`) one of the core risk classes `R W X N E D` (TZ-CO-DESKTOP §9). The call goes through the device policy like a
  built-in tool of that class (confirmations, grants, taint, managed profile). A **script** tool of a module that is not
  standard (not signed by the Freedom maintainers) counts a declared R, W or N as **X**: it runs the author's code.
- `untrusted` (default true): the output taints the run and is wrapped as data; script tools of non-standard modules
  are always untrusted. A compiled native part is bound only to a standard module with its id.
- `platforms`: `windows`, `macos`, `linux`; empty = all.
- `device.default`: `on` (default) or `off` — the per-device switch before the person chose. `warning` is shown when
  the person switches it on (Connectors → Modules on CO Desktop, Host → Modules in CO Web inside the app).
- `device.ops`: the device/ file that answers device ops not handled by a native part.

`install/freedom_modules.py check` validates all of it.

## Device side

- The device reads `modules_list` with its own Google token (every 5 minutes; the last answer is kept in
  `modules.json`, so tools are there at start without the site). A module is **active** on a device when it is enabled
  in the workbench and its device switch (`modules-device.json`) is on.
- `device/` files are downloaded from `agent/module.php?m=<id>&f=device/<file>` and checked against the sha256 of
  the list; the check repeats right before every run, a changed file is never run.
- Tools of active modules are added to the device catalog and published to Bridge (pairing-request.json, Bridge reads
  it every 2 minutes). A tool of a module switched off leaves the catalog; a call then fails with `module_off`.
- Script protocol: the file is started by extension (`.py` python -I, `.js` node, `.ps1` PowerShell, `.sh` sh,
  `.cmd/.bat` cmd, else as an executable) in the module's state folder (`<data>/modules/<id>/state`, kept over versions
  and switches), environment `AIWB_MODULE_ID`, `AIWB_MODULE_STATE`, `AIWB_EXT=1`. Stdin is one JSON object:
  `{"ext":1,"kind":"tool","tool","args","runId","module","version","stateDir","platform"}` (tools) or
  `{"ext":1,"kind":"op","op","args",…}` (device ops). Stdout is the answer (tools: text for the model; ops: JSON),
  capped at 1 MB; exit code ≠ 0 fails the call with the end of stderr.

## Device ops from a settings page

A module's `ui.settings` page or its app (`ui.page` with `app: true`, e.g. a device app that starts a program)
calls `coExt.call(op, args)` as for its server ops (other slots cannot call device ops). CO Web (`extBridge.callRoute`) sends an op from
`provides.deviceOps` to the app it runs in (`window.coDesktop.moduleOp(module, op, args)` on CO Desktop and in the CO
window of the Mac); in a plain browser the call fails with `device_op_unavailable`. The app checks again: module
enabled, op declared, module on on this device; then the native part answers or the `device.ops` file runs. A `device.ops` script runs the module's own code: it is refused on a managed device, and a module not
signed by the maintainers runs it only after a yes of the person at the device (held for that module version until
the app restarts).

**Who is calling (K10b).** A device op reaches the app as `window.coDesktop.moduleOp(module, op, args, caller)`; CO Web adds
`caller = {token}`, the Google access token of the sign-in of ITS window, outside `args` (a module page, an iframe, cannot set
it). The app verifies the token itself (Google tokeninfo: account and verified e-mail; the token must have been issued to an
OAuth client of this installation - `google.webClientId` of install.json or the client of the app's own sign-in, every client id
the answer names (aud, azp, issued_to, audience) must be one of them and at least one must be named; more than 60 s of life must
be left, otherwise no identity; cached from before the request until the token's end minus 60 s, at most 10 min), maps the account to an environment with the members of `install.json` and takes the role from there (`owner` or
`member`); an account that is no member, an unverified, invalid or missing token gives no identity. A module whose manifest
says `device.ownerOnly: true` is refused with `not_owner` by the app **before anything runs** unless the verified caller is the
owner. A `device.ops` script gets the verified person as request field `caller` `{env, email, role}` and in the environment
`AIWB_CALLER_ENV` / `AIWB_CALLER_ROLE`, never from `args`; without a verified person it gets neither. A host older than this
(no `caller` field, `ownerOnly` unknown) cannot say who calls, so a script of an owner-only module must refuse when `caller`
is missing or not `owner` (device.json of the PC is only a second check). Old CO Web with a new app sends no token: owner-only
ops are refused, other modules work as before.

**Trust boundary (owner's decision, 01.12.2026).** CO Desktop running on the owner's Windows profile is the owner. Its window
holds the owner's Google sign-in and hands that token to the CO Web pages of its own window, so whoever sits at that profile
and signs into CO inside that window is treated as the owner by `ownerOnly` modules. This is accepted on purpose: a household
member at the owner's Windows profile already has the owner's files, keyring and browsers. The check protects against what
is outside that boundary: other devices and profiles, module pages and iframes (they cannot set `caller`), tokens of other
OAuth clients and expired tokens. A separate session per window is not done; a member uses their own Windows profile or device.

`ui.settings` pages are shown in CO Web Host → Modules under their module (the same iframe sandbox and MessageChannel
as every slot). CO Desktop's Connectors tab lists the modules with their switch and opens their settings there.
