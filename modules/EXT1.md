# ext/1 — the extension API of the core for modules

Reference of what a module may declare in `module.json` and what its pages may say to CO Web (SPEC §3.6). The core
knows no module by name: everything below is generic and read from the manifests of enabled modules
(`db.php op modules_list` → CO Web).

## Manifest (`module.json`, schema 1)

Base fields (`id`, `version`, `ext`, `scope`, `permissions`, `personal`, `server`, `dataPolicy`, `defaults`) — see
`geo-presence/module.json` and SPEC §3.6. `envs` (optional, F14c): the environments the module is for — nobody else
gets its pages, ops, data or actions (the owner still switches and removes it); such a module brings no part that works
for the whole house (tools, services, device parts, hooks, context, modes, import, side jobs). `provides` may contain:

| Key | Shape | What the core does |
|---|---|---|
| `ui[]` | `{slot, id, entry, title, label?, path?, window?, windowKey?, app?, icon?, part?, size?, default?}`; slot `ui.header` \| `ui.page` \| `ui.panel` \| `ui.settings` \| `ui.chatPart` \| `ui.messageCard` (see *Message cards*) \| `ui.widget` (see *Desk widgets*) | shows `entry` (an html file of `ui/`) in a sandboxed iframe. `ui.page` opens full-window at `/x/<module>/<id>`; `path` (e.g. `/canvas`) adds an old top-level address of CO Web (never one of CO Web's own routes). The query of the address goes to the page as `ctx.params`. **ui.window**: `window: true` on a `ui.page` = a desktop app (CO Desktop; CO Resident opens every CO page a page opens in a new tab in its own window anyway) shows the page in its own window when CO Web opens it in a new tab (`fileActions` `target: blank`, `navigate(url, 'blank')`), see *Desktop windows*. `ui.panel` is a pane next to a chat (mode viewers). **ui.chatPart** (CO Web 0.131.0): `part` = `context` \| `correspondence` \| `events` \| `watchers`; the page fills that part of the folder of a chat (Explorer), the width of the part and the height it asks for (`size`), with `ctx.chat {projectId, chatId}`; the part shows only for chats the module reported a count for (`chat.partCounts`, see below), and the agent of such a chat gets a hidden note "[Chat folder: … <Part>: N item(s) of the module «title» (id)]" (not in shared or family chats), so the module's rules should say how to read them. |
| `modes[]` | `{key, label, short, icon, rules, offNote?, hintOn?, hintOff?, projectLabel?, newProjectHint?, inherit?, viewer?}` | **chat.mode**: a switch of the chat (header button, chat and project menus, a line in the timeline at every switch). While on, every job of the chat gets the text of `rules` (a registered `context/*.md` file of the module) as instructions; after it was switched off once, the text of `offNote`. State lives in the chat document: `<key>` (bool), `<key>Log` (switches: `{on, by, utc}`), project default `<key>Default` (new chats only), `<key>Doc` (the document of a viewer chat). `inherit`: branches and side questions of a chat keep the mode. `viewer {panel, param, titlePrefix}`: `?<param>=<path>` on a project or chat address shows the module's `ui.panel` `panel` left of the chat (see *Viewer pages*). |
| `context[]` | `"context/x.md"` | **context**: the text goes into every job of the person while the module is enabled. |
| `fileActions[]` | `{id, label, title?, exts[], exclude?, default?, open}` | items of the file menu of chat files and project files for files with these extensions (`exclude`: a regex of names left out). `open {page, param?, target?}` opens the module's `ui.page` `page` with `?<param>=<path relative to AI-Workbench>` (`target: blank` = new tab/window); `open {mode}` opens the viewer of mode `mode`. **default** (CO Web 0.132.0): `true` (all its `exts`) or a list of some of its `exts` — a click on such a file (a message's 📎/📦, Documents/Products of a chat folder, the folder tree of the Explorer) opens it with this action, in the same tab (`target: blank` only gives a window of its own to a `ui.window` page in CO Desktop); the first enabled module of the module list wins. Without one, pictures and text files open in the core's viewer, others download as before; Download stays in ⋯. |
| `messageViews[]` | `{match, label, strip[]?, replace[[re, text]]?}` | how a person sees user messages a module page wrote: when the regex `match` matches the text, the bubble shows `label` (`$1`… = groups of `match`) as a tag and the text with `match` and every `strip` regex removed and `replace` pairs applied. The agent gets the full text. |
| `sideJobs[]` | `{key, label, list?, item?, count?, countNoun?}` | jobs the module's server code queues into a chat with `request.<key> = {path, file}`: the question and the answer collapse into one row `label` (they never hold back the chat's own messages and never wait in the inbox). `list/item/count/countNoun`: the answer is JSON (last fenced block) with an array `list` of objects; the row shows `item` of each and the size of its `count` array (`countNoun`). |
| `navigate[]` | `"https://origin"` \| `"/path"` \| `{config: key}` | where a page may send the whole window (`navigate` below): an origin, a path of this site, or the origin of a value of the module's install config. |
| `actions[]` | `{op, description, args?, outward}` | **app actions for the agent** (F14b-1, section "App actions" below): user ops of the module (`server.ops.user`) an agent may call through the core tools `app_list` / `app_action`. `args` is a flat JSON schema (`properties` of type string \| integer \| number \| boolean, `enum`, `required`); `outward` (required) — true when the op acts outside the workbench (mail, calendars of others, devices of the house): such an op runs only after the person's Run on a card in "Waiting for you" (F14b-2). |
| `notify[]` | `{id, hooks: ["push"]}` | **notify**: the server entry's `notify[<id>]['push']` gets `(ctx, {envs, title, body, url, tag})` for every push the server sends (job finished, confirmations, family chats, alerts; `[[silent]]` ones never), whether or not the person has a subscribed device — e.g. to write it to them in a messenger. Optional hook `status` gets `(ctx, {env})` and returns `{ready, note?}`: whether this channel reaches the person now. Each hook is a delivery channel `<module>/<id>` next to the core's `devices`: push.php `op=channels {env}` (push key) lists them, `op=notify` with `channels: [...]` sends only there (without it: everywhere) and answers `modules: {<channel>: true|false}` (the hook ran without an error). Only standard modules; a failing hook never stops the push. |
| `watchers[]` | `{id, title?, icon?, service, report?}` | **watchers** (F15.3, section *Watchers* below): background tasks of the module with a state and reports; `service` is one of the module's own `provides.services`. The core shows each as a coloured dot in the tray with the menu Status / Schedule / Reports / Pause / Open chat and keeps their reports. |
| `objects` | `{keeper?, kinds[]?, linkTypes[]?}` | **objects**: the keeper of the module's `aiwb://` addresses, their kinds (title, icon, plate) and the link types it describes once (section *Objects of a module* below). |

`installConfig {key: "install.json path"}` (top level): values the installer copies from the owner's `install.json`
into the module's server folder (`config.json`, never secrets); server code reads them as `$ctx['config']`.

Files the core reads itself (`context/*.md|txt`) must be registered files of the module (sha256 checked).

### Permissions the core enforces for pages

| Permission | Allows |
|---|---|
| `files.read` | `file.get`, `file.pdf`, `file.sibling` |
| `files.write` | `file.putSibling` |
| `chat.read` | a viewer panel (or a composer page) gets the events of its chat (`chat` messages) |
| `composer.send` | `coExt.send` (composer slot) |
| `media.play` | `coExt.play` (composer slot) |
| `chat.post` | `chat.ask`, `file.ask`, `chat.open` with `draft` |
| `ui.navigate` | `navigate` (only to targets of `provides.navigate`) |
| `notify.push` | `coExt.notify` from any page and `$ctx['notify']` of server code: pushes of the app to its person (see *Notifications*) |
| `data.env` | `coExt.data.*` from any page: the app's data kept by the core for the signed-in person, and the agent's core actions `data_*` (see *Apps made on the fly*) |

### Desktop windows (`ui.window`)

A `ui.page` with `"window": true` opens in CO Desktop in its own window instead of a tab, the same page as in a browser
(no module code in the app). `windowKey` names the query parameter that identifies one window (`"path"`: one window per
file; without it, one per address); opening the same value again brings that window to the front. Position and size
are remembered per page (`desktop.json` `PageWindows["<module>/<page>"]`). In that window:

- `window.coDesktop` answers only `getAccessToken` and `status` (no device ops, no module switches);
- the page may move the window to this site, Google sign-in and the https origins of the module's `navigate` list (e.g.
  an editor on the home PC at an install-config address); a link the user clicks elsewhere opens in the system browser;
- a new tab the page opens goes to the system browser (an empty tab opened inside a click and pointed somewhere later
  works too: its first real address goes out);
- × unloads the page first (its `pagehide`/`beforeunload` run, e.g. to send what it holds), a second × closes at once.

Only pages of enabled modules (the device's `modules_list`) get a window; in a browser the page simply opens in a tab.

## Shell: apps, tray, windows (SPEC §3.6a)

CO Web is a small shell around module pages, the same on a phone and on a computer. What a module shows comes in
four kinds (one module may give several): an **app** (a tile of ▦), a **tray** indicator (`ui.header`), an
**extension** of the core's own screens (`ui.composer`, `fileActions`, `modes`, `ui.panel`, `ui.hint`, `search`) and
a **service** without a screen (`services`, `deviceTools`, `context`, `tools`).

- **App** — a `ui.page` with `"app": true`, `"icon"` (an emoji or up to 8 characters) and `"label"` is a tile of the
  launcher (▦ in the header; a popover on a computer, a full-screen grid on a phone). Pages without `app` keep their
  button in the sidebar. A desktop app (CO Desktop, CO Resident) opens an app with `window: true` in its own window;
  everywhere else the app fills the centre of CO Web.
- **Tray** — the `ui.header` slot is for small status indicators only (one per module, no long text, no action buttons;
  actions live in the app). A tray indicator belongs to a module whose service really runs and shows its state
  (running / not answering); without a running service it stays empty. A tray page may be empty while there is nothing to show: `coExt.size(0, 0, false)`. The
  core keeps the tray inside the width of the window (it scrolls sideways on a phone) and draws an open popover
  (`size(..., true)`) fixed over the page, kept inside the window.
- **Settings** — the last tile of the launcher is the core app Settings (the control panel): the core panels grouped
  as This chat (chat, session), Project and System (host and devices, modules), and one tile per enabled module with
  `ui.settings` pages or a person's switch (`personal`); the tile opens Host → Modules at that module and takes the
  module's own top-level `icon` (an emoji or up to 8 characters, also shown while the module is off in Settings →
  Modules), else the icon of the module's app, else the `icon` of any other of its pages (e.g. the tray page), else the
  first letter. **Picture** (CO Web 0.163.0): a top-level `iconImage` names an `.svg` file of the module (sent to the
  server, not under `home/`, `tools/` or `localOnly`; up to 8 KB) that icons show instead of the emoji: the tile in
  Settings → Modules and the module's window, its settings tile, the tile of its first app on the desk, in All, Recent,
  the taskbar and the strip. Text (titles, menus, buttons) keeps the emoji, so keep `icon` too. Only a plain drawing
  passes (`freedom_modules.py check` and the server, which sends it as a `data:` address): elements svg, defs, g, path,
  rect, circle, ellipse, line, polyline, polygon, linearGradient, radialGradient, stop, title, desc, clipPath, mask,
  use; presentation attributes only; links and `url()` only to `#id` inside the file; no script, style, text, image,
  foreignObject, event attributes, DOCTYPE or entities. A file that fails is ignored and the emoji stays.
  A module needs nothing extra.
- **Badge** — `coExt.badge(v)` from any loaded page of the module (usually the tray page, which is always loaded): a
  count or a mark of up to 3 characters on the module's app tile, and a red dot on ▦ while any app has one; `0`, blank
  or `null` clears it. Example: unread mail. The ☰ menu keeps navigation only (projects, family, files).
- **Navigation** (F14e.1) — an open app has a bar on top: "← Chats | ▦ | its icon and name" and the other recent
  apps. Back of the browser or of Android, Esc and "← Chats" leave it for the page it was opened from; app to app
  replaces the history entry. A left app is not destroyed: its iframe is hidden and keeps its state (the last 3 on a
  phone, 5 on a computer stay alive, the oldest is unloaded and loads again on the next open); `ctx.visible` is false
  while it is hidden (a page may pause its polling). Esc that no handler of the page prevented (`preventDefault`) and
  that was not typed in a text field leaves the app — a page that uses Esc itself calls `preventDefault`. Recent apps
  are icons in the header on a computer.
- **Device apps** — a program of a computer (not a web page) is a module with an app page, `deviceOps` and
  `deviceTools` run by a `device/` script (`docs/ext1-device-tools.md`): inside CO Desktop the app page calls a device
  op that starts the program; elsewhere the page says where it runs, and agents use the program's functions as device
  tools. A module whose device ops are the owner's alone says `device.ownerOnly: true`: the app verifies the person of the calling CO Web window and refuses anybody else with `not_owner` before the script runs (`docs/ext1-device-tools.md`, "Who is calling"). Example: `photostudio`. Examples: `photostudio`; `browser-tabs` (tabs of the CO browser) and `whatsapp-app` (Jarvis status and previews) read the home PC through device ops and keep nothing on the server.
- **Open with** — `fileActions` (above): a file of a chat opens in the app that declared its extension.
- **App actions** (F14b-1) — see "App actions for the agent" below: the agent uses an app the way its person does, and
  the open pages of the app get the event `refresh` after an action.

Example (`smart-home`): `{ "slot": "ui.page", "id": "home", "entry": "ui/home.html", "title": "Дом", "app": true,
"icon": "🏠", "label": "Дом" }` plus a tray page that shows a chip only while Zigbee pairing runs.

## App actions for the agent (F14b-1, F14b-2, SPEC §3.6a item 5)

An app describes some of its user ops as actions (`provides.actions`); an agent job calls them with the rights of the
person of the job's environment, as if the person pressed the button in the app. No page is needed for an action.

- **Agent side**: the MCP server `aiwb-tools` (core tool `toolbox` 1.8.0+, on the home PC and on the site) has
  `app_list` (apps of the environment with their actions, schemas and `outward`) and `app_action {app, action, args}`
  (runs one action, returns the module's answer). It sends the job id (`AIWB_JOB_ID`) with the host key to `db.php`
  host ops `app_list` / `app_action` (`co-agent/web/agent/apps-lib.php`).
- **Who**: the server takes the environment, the chat and the person's rights from the job's row in `jobs`, never
  from the caller; the job must still run. The handler gets the usual context (`myEnv`, `owner`, `email` of the
  person) plus `actor: "agent"` and `jobId`, and checks access itself exactly as for a page call. A member's job acts
  only in the member's own environment.
- **Outward** (F14b-2, toolbox 1.9.0, CO Web 0.120.0): an action with `outward: true` does not run on the agent's
  call. The server checks the arguments and files a request (`kv env/<env> app-requests`): a card in "Waiting for
  you" of the job's environment with the app, the action's description, each argument with its schema `description`
  and the chat it came from; the person's devices get a push. The agent gets `{status: "pending", requestId,
  expiresUtc}` (the same call from the same chat while the card waits returns the same card; at most 20 cards wait
  per environment) and asks `app_action_status {requestId}` (also from a later job of the environment):
  `pending | running | done | failed | denied | expired`, with the module's answer after a run. Only the person of
  that environment sees and decides the card (user op `app_request_decide {id, decision: run|deny, etag}`): the
  card waits 30 min; the first decision takes it out of `pending` under a row lock, so a second click is refused;
  Run sends the card's etag (app, action, module version, arguments) and the server refuses a changed request or a
  module updated since. The handler then runs with the person's own rights, context `actor: "person"` and
  `confirmed: {request, jobId}`; the journal has `request` rows and `action` rows with `confirmed`.
- **Refused**: a job of a shared chat, of a chat below one or queued restricted (no list, no actions), a read-only
  chat (`permissions.files: read`: list only), a module switched off or switched off by the person (`personal` off).
  The core also refuses arguments outside the action's schema (`args.x ...`) before the handler sees them.
- **Refresh**: after a successful action the server records an app event of the environment (`kv env/<env>
  app-events`); CO Web asks for new ones (user op `app_events {since}`, at once and then every 5 s while an app is
  alive or a tray page of a module with actions is shown, and the tab is visible; `modules_list` names each module's
  `actions`) and sends every frame of that module (the app page and its tray page) the event
  `coExt.on('refresh', fn)` with `{by: "agent", actions: [...]}`. A page loads its data again. Windows of CO Desktop
  get it with F14e.2.
- Every action is written to the module journal (`module_log`, action `action`).

Example (`smart-home` 0.4.0): `home_state` (read the house, `outward: false`) and `home_control` (switch a device,
`outward: true` — the agent's call becomes a card; the house switches only after the person's Run).

## Notifications of apps (F14b-3, SPEC §3.6a item 8)

An app tells its person about something while it is closed (an important letter, a reminder) through the core's push.
Permission `notify.push` in `permissions` (an update that adds it switches the module off until the owner agrees, as any
grown permission: `freedom_modules.py enable <id>`).

- **From a page** (any slot, e.g. the tray page that stays loaded): `coExt.notify({title, body?, tag?, open?})` →
  `{ok: true, sent}` or `{ok: false, error, message, retryAfter?}`; it goes to the signed-in person only (user op
  `app_notify`, env of the session).
- **From server code** (standard modules): `$ctx['notify']([...])` in any handler. A user op notifies only its caller
  (`env` defaults to `myEnv`, another env is refused `not_your_env`); a push or host op (a service) names `env` (a
  member). A service on the home PC without PHP: push.php `op=app_notify {module, env, title, body?, tag?, open?}` with
  the push key (`X-CO-Push-Key`).
- **Fields**: `title` (required, 80 characters), `body` (300; whitespace folds into one line), `tag`
  (`[A-Za-z0-9][A-Za-z0-9._-]{0,40}`: a new push with the same tag replaces the shown one; the same tag with the same
  title, body and address within 10 minutes is not sent at all, answer `{duplicate: true}`), `open {page?, params?}`
  (a `ui.page` id of the module, default its app page; the click opens `/e/<env>/m/<module>/<page>` in the shell, with
  `params` (up to 8 short strings) the bare page `/x/<module>/<page>?…` that gets them as `ctx.params`; in CO Desktop
  the app's window).
- **What the person sees**: the push title is "<app icon> <app name> · <title>" (a module cannot pass its push off as
  one of the core). It goes through `co_push_notify` to the person's subscribed devices and to the notify hooks of the
  other enabled modules (e.g. WhatsApp), never to the sender's own hooks (no loop).
- **Limits and switches**: at most 10 an hour and 50 a day per app and person (`rate_limited` with `retryAfter` in
  seconds); no quiet hours (the core has none). The person switches an app's notifications off for themselves in
  Settings → the module ("Notifications", user op `app_notify_set {id, on}`; `modules_list` gives `notify: {on}` for
  modules with the permission); `personal` mode `off` stops them too (`person_off`).
- **Journal**: every push sent is a `notify` row of `module_log` (`by` page | server | service, `tag`, devices reached,
  hooks that took it); the switch is a `notify-switch` row.

Minimal example — a module that tells its person when a long import finished (server code of a user op):

```php
'import_done' => static function (array $ctx, array $in): array {
    // ... the work ...
    $ctx['notify'](['title' => 'Import finished', 'body' => count($in['chats'] ?? []) . ' chats imported', 'tag' => 'import',
        'open' => ['page' => 'import']]);
    return ['ok' => true];
},
```

and in `module.json`: `"permissions": ["notify.push"]`. A page does the same with
`coExt.notify({title: 'Import finished', tag: 'import'})`. Test: `co-agent/tests/notify-test.php`.

## Watchers: `provides.watchers` (F15.3, CO Web 0.151.0, SPEC §3.6b п. 7-8)

The fifth kind of module besides app, tray, extension and service (§3.6a): a background task with a schedule, a state and
reports. A watcher is declared next to the service that runs it:

```json
"permissions": ["push.key"],
"provides": {
  "services": [{ "id": "briefing", "kind": "schedule", "every": "PT10M", "cwd": "home", "run": "python mailcli.py deliver tick" }],
  "watchers": [{ "id": "briefing", "title": "Mail briefing", "icon": "✉", "service": "briefing", "report": "push" }]
}
```

`id` `[a-z][a-z0-9-]{1,31}`, `service` = an id of the module's own `provides.services` (the schedule - `every` or `cron` -
and the command come from it; Bridge supervises it like any service, so a watcher adds no way to run code), `title` ≤ 60 and
`icon` ≤ 8 characters, `report` only `push`, `for` only `owner` (CO Web 0.158.0: a watcher of the whole installation - a
backup, the house - that only the owner of the installation lists and that reports for the owner's environment only; without
it every person the module is for lists it). The installer (`freedom_modules.py check`) refuses an unknown service, a
repeated id, other keys, a missing permission `push.key`, and watchers in a module of one environment (`envs`: no services).

**What the command tells the core** (push.php with the push key of the home PC, the same as `notify`):

| op | body | answer |
|---|---|---|
| `watcher_report` | `{env, module, id, status: ok\|warn\|fail, summary (≤ 200), text? (≤ 4000 bytes), nextUtc?}` | `{ok, paused, skipped?}`, or `{ok: false, error}` |
| `watcher_state` | `{env, module, id}` | `{ok, paused}` |

`env` is the person the watcher works for (the owner's environment for a watcher of the whole house). A report without `text`
only moves the state (a heartbeat: last run, status, summary, the time of the next run); with `text` it is also kept in the
list of the last 20 reports. A command asks `watcher_state` before it runs and does nothing while `paused`. Only an enabled
module that declares the watcher and is for that person is heard (`not_found` otherwise); a person's own switch "off" hides it.
The text of a report comes from outside (a mailbox, a web page): the core marks it `untrusted` and CO Web shows it as plain text.

**`summary` and `text` must not contain home data** - nothing of mail, names, subjects, addresses, paths or the text of an
exception (use its class). The report is kept on the site for days (the last 20 per watcher, in the database of the hosting),
and the site holds no data of the home level (§3.4a п. 4): put in it a status and counters ("Sent: 7 lines to devices"), and
keep the content at home, to be read through the module's own page or home-relay. The mail briefing does exactly this.

**Limits** (the push key is one for the whole installation, so these are all that holds a noisy or forged writer until the job
token of §3.4a п. 9a.2a closes the channel): a watcher is heard at most once a minute (the surplus is dropped with
`{ok: false, error: "rate_limited"}`, HTTP 200 - never an error status); an unchanged heartbeat (same status and summary, no
text) rewrites the state only when twice the interval it announced with `nextUtc` has passed (9 to 25 minutes; `skipped: true`); the rate and the skip are decided under the lock; `text` is cut to 4000 bytes (never in the middle of a
character); one watcher keeps at most 48 KB of reports and an environment 192 KB: over that the oldest reports go (the older
first, by the revision they were written in), and a heartbeat, a pause or a resume is never refused for size.
**The pause is kept on the site**: a command that cannot ask `watcher_state` (the site does not answer; its calls wait 5 s at
most) goes on working, so a pause holds only while the site is reachable. Resuming clears the announced next run (no yellow dot
before the first run).

**State** lives in `kv` `env/<env>` `watchers` (no table): `{rev, items: {"<module>/<id>": {status, summary, lastUtc, nextUtc,
reports[], paused, pausedBy, pausedUtc}}}`. The colour is: paused (grey) > `fail` (red) > `warn` or an `ok` whose announced
next run is more than 30 minutes past (yellow, `overdue`) > `ok` (green); "no run yet" is light grey.

**User ops** (the session of the person; the environment is never taken from the request, so a family member sees and pauses
their own watchers and nobody else's, the owner of the installation included; an agent and a restricted job have no op here):
`watchers_list` → `{watchers: [{kind, module, id, title, icon, schedule, command, chat, status, paused, overdue, lastUtc, nextUtc,
summary, reports}]}`, `watcher_reports {module, id}` → `{untrusted: true, reports: [{utc, status, summary, text}]}`,
`watcher_pause {module, id, paused: true|false}`. `modules_list` gives each module `watchers: [ids]` (CO Web polls only
while some enabled module has one).

**In CO Web**: a dot with the colour of the status in the tray (one per watcher, up to four, then `+N`); a click opens the menu
**Status / Schedule / Reports / Pause (Resume) / Open chat**. *Open chat* is there when the module has a persistent chat
(`moduleChat`): the chat of a watcher is only for talking to it, its reports are not messages of it. *Reports* open the
folder **Watchers** (`aiwb://<env>/co/folder/watchers`, route `/e/<env>/folder/watchers`, 10e): the list and the Reports tab; `folder_get watchers` lists the watchers only (CO Web 0.158.0: a service no watcher stands for is a scheduled job of the
folder **Schedule** alone, where the services a watcher stands for are marked `watcher: true`). The tray and the folder are the person's own environment's only.

**Examples.** `concierge-mail` 0.22.0: the briefing (`deliver tick` → `watched_tick`, reports what it sent, honours the pause).
A thin module of the owner can make watchers of library tools that run as Windows tasks: a service with `windowsTask`
(installer and Bridge leave a schedule with one to the Windows scheduler), a `watchers` entry with `for: owner`, and a call to
`watcher_report` / `watcher_state` in the tool (`ha-watchdog`, `heating-engineer`).

### Schedules of projects as watchers (CO Web 0.158.0)

A schedule of a project (`projects/<id>/schedules.json`, Bridge runs it as a job in its own chat) with `"watcher": true` is
listed with the watchers of the project's environment (`kind: "schedule"`, `module: "@<project id>"`, `id` = the schedule
id, plus `projectId`, `projectTitle`, `chatId`, `running`). It reports nothing itself: the server reads its state from its
chat - the answers to the runs Bridge started (`user_message` of author `scheduler` that begins with the head Bridge
gives it, `⏰ <title or id> (<cron>)`, so schedules may share a chat): the first line of the answer starts
with ✅ (ok), ⚠️ (warn) or ❌ (fail), the rest of the line is the summary; a line without a mark is a warning, a failed or
cancelled job a failure. The last 10 answers are its reports (the text is the chat's, already on the site). The next run comes
from the cron line in the schedule's time zone (default Europe/Brussels, as Bridge); an `ok` whose next run is more than 30
minutes past is yellow. **Pause** = the schedule switched off: `watcher_pause` answers `in_schedules_json`, CO Web writes
`enabled: false` into schedules.json on Drive with the person's token and shows the choice until the server's copy (kv
`project:<id>/schedules`) has it. *Open chat* opens the schedule's chat. A prompt of a watcher schedule must ask for the mark
in its first line. Test:
`co-agent/tests/watchers-test.php`.

## Apps made on the fly (F14c, SPEC §3.6a item 6)

A person asks their agent for a small app ("a shopping list", "a timer", "notes for the trip"); the agent makes a
module from the template and installs it like any app. The app is the person's own: signed with the owner's key (trust
level *own*, SPEC §3.6), for one environment (`envs`), in a sandboxed iframe with `connect-src 'none'`, with the usual
switch, and checked before install.

**Data kept by the core.** Only standard modules run PHP on the server, so an own app keeps its data through the core
(permission `data.env`): `coExt.data.get(key)` → `{ok, value, utc}` (`value` null when missing), `set(key, value)` →
`{ok, utc}` (`null` deletes), `delete(key)` → `{ok, deleted}`, `list(prefix)` → `{ok, keys: [{key, size, utc}]}`;
refused: `{ok: false, error: too_large | too_many_keys | quota | not_your_app | person_off | module_disabled}`. Keys
`[A-Za-z0-9][A-Za-z0-9._-]{0,79}`, string values up to 64 KB, 200 keys and 1 MB per app and person (user op
`app_data`, kv `env/<env>` `app-data.<module>`). The agent of that person gets the core actions `data_list`,
`data_get`, `data_set`, `data_delete` in `app_list` (not outward; a write is journaled and the open app gets
`refresh`). Switching the app off keeps the data; `remove --data erase` deletes it. Any module may use it.

**Playbook for the agent** (on the home PC, owner jobs; tree `C:\AIWorkbench\freedom` or the Freedom distribution; `<dir>` = the app folder):

1. Asked for an app → `python install/freedom_modules.py new <id> --app --title "<name>" --icon "<emoji>" --lang ru
   [--env <env of the person>]` — the folder goes to `install.json modules.dirs[0]` (the owner's private modules) or
   `--dir`. The template is a list kept in `coExt.data` (key `items`), themed by the core, with a test.
2. Change `ui/main.html|js|css` to what the person asked (keep: no network, no `localStorage`, no remote scripts,
   no secrets — the CSP blocks them anyway and the review refuses them); raise `version` on every change.
3. `python <app>/tests/test_app.py` and `python install/freedom_modules.py check <dir>` (and `review <dir>`).
4. `python install/freedom_modules.py sign <dir> --own` (keyring `aiwb/freedom-release`, account `owner`; its public key
   must be in `install.json modules.trustedKeys`).
5. `python install/freedom_modules.py install <dir> --enable` — `plan` shows `level: own`, `envs`, the review;
   install stops on a review error. Update = the same with a higher version; off = `disable <id>`; away =
   `remove <id> --data keep|erase`.
6. Open `/e/<env>/m/<id>/main` (the tile is in ▦ of that person only) and look at it:
   `aiwb-e2e.py shot --path /e/<env>/m/<id>/main --out shot.png` (signed in as the owner: for another env only the owner's view). Tell the person what the app does and how to remove it.

A household member's agent cannot install (installing needs the owner's keys on the home PC): it makes the folder
with `--env <member>` and asks the owner; the owner's agent signs and installs it into that member's environment only.

## Objects of a module: `provides.objects` (F16a-3, F16b-5, SPEC §3.4a п. 3, 9a, 11)

Objects of a module have addresses `aiwb://<env>/<module id>/<kind>/<id>`. The module describes them once here; the core
reads the description of **enabled** modules only (a switched-off module gives no types) and CO Web and the agent use it.
The other keys of `provides.objects` are an error of the check.

| Key | Shape | What the core does |
|---|---|---|
| `keeper` | `"home-relay"` (one of `requires.modules`) | **keeper** of the module's objects: `obj_resolve` answers "keeper home" for its addresses and requests go through that module (F16a-3). |
| `kinds[]` | `{kind, title: {en, ru?, …}, icon?, plate?}` | **kinds** of the module's own addresses. `kind`: the bare segment of the address (`thread` in `aiwb://<env>/concierge-mail/thread/…`), `[a-z0-9-]`, up to 32; its public name everywhere else (`card.kind`, the keys of `obj_types` and `types.kind`, CO Web) is `<module id>.<kind>`, e.g. `concierge-mail.thread`. Kinds of the core (`chat`, `project`, `msg`, `message`) cannot be declared. `title`: a name per language, `en` required, up to 60 characters each. `icon`: one emoji (CO Web puts it on the visiting-card chip). `plate`: `default` (as now) or `generic`. At most 32 kinds. |
| `linkTypes[]` | `{type, base?, title, inverseTitle, directed?}` | **link types** the module puts between objects. `type`: `<module id>.<name>` (`concierge-mail.attached`), `[a-z0-9.-]`, up to 64; the prefix is the module's own id, so another module's prefix and `co.` are refused and two modules never share a type; it cannot be a base type of the core (SPEC п. 3.3) or one of its posthumous types. `base`: one of the base types, so that the search and the agent understand it. `title`: how the link reads from its own end, `inverseTitle`: from the other end ("attached to" / "has attachment"); `directed: false` (default `true`) needs no `inverseTitle`. At most 64 types. |

`plate: "generic"` narrows the plate of the kind: at level 1 (the closed door) `fn` shows the common name of the kind (its
`title`, in the language of the request, else `en`) instead of a personal name such as a mail subject. A module can only
narrow: there is no other value, a level above 1 is not changed, and the level itself is still decided by the core.

Titles and icons carry no control or format characters (bidi marks, zero-width space; the joiner U+200D is allowed inside
an emoji sequence). A type nobody described is shown as it is.

Where it is read: user op `obj_types` (kinds by `<module id>.<kind>` and link types by `type`, with the core's own base
types in en/ru/nl; metadata of modules, not data: the owner of the installation gets every enabled module's types, another
person only those of modules that work for their environment, as `modules_list` does), and the field `types: {link, kind}` of
`obj_about` (host op `obj_job_about`, MCP `obj_about`) for the types met in that answer, so that an agent understands
another module's type (this one as it is, not filtered by environment). CO Web reads `obj_types` once per session, only when a card of a module shows up (a definite 4xx answer is remembered too), and sends its interface language as `lang` with `obj_get`, which is what `plate: generic` uses.

```json
"provides": {
  "objects": {
    "keeper": "home-relay",
    "kinds": [
      { "kind": "thread", "title": { "en": "Mail thread", "ru": "Цепочка писем" }, "icon": "✉️", "plate": "generic" }
    ],
    "linkTypes": [
      { "type": "concierge-mail.attached", "base": "part-of",
        "title": { "en": "attached to", "ru": "приложено к" },
        "inverseTitle": { "en": "has attachment", "ru": "есть вложение" } }
    ]
  }
}
```

The handlers of the point (`card(id)`, `list(prefix, since)`, `render(kind)`) and the permissions `objects.read` /
`links.write` come later (F16c, F16d); the description above does not depend on them.

## Device parts compiled into CO Desktop

Most device work of a module is `provides.deviceTools` with a `run` script (`device/`, sha256-checked before each run).
A module that needs the app itself (COM, WPF, the CO browser's sessions) may carry a .NET project
`modules/<id>/desktop/<Name>.csproj` with a public `CO.Core.Connectors.IConnectorModule` (its `Id` = the module id) and
tests in `modules/<id>/tests/<Name>.Tests/`. `co-desktop/ModuleParts.props` compiles every such project into CO Desktop
(the core names none of them; CI, `publish.cmd` and `release/ci_export.sh` run every `modules/*/tests/*.Tests`). The app
binds a part only to a module signed by the maintainers and registers it (connectors, tools, hooks, background work)
only while the module is enabled in the workbench and on for the device, as the last module list says; turning it on or
off later applies after a restart of CO Desktop (the app says so). Its tools must be the `deviceTools` of the manifest
without `run` (names and risk class).

## Page protocol (`/ext/ext1.js`)

A page includes `/ext/ext1.js` and talks through `window.coExt`:

- `coExt.ready` → context `{ext, module, version, slot, uiId, me, owner, vw, theme, person, params, chat?}`.
- `coExt.call(op, args, {timeoutMs})` → a user op of the module (`server.ops.user`); default 30 s.
- `coExt.req(name, args, transfer?)` → a service of the core (below); binary data travels as `ArrayBuffer`.
- `coExt.size(w, h, overlay)` — header slots only.
- `coExt.navigate(url, target)` — `self` (whole window) or `blank` (new tab/window).
- `coExt.title(text)` — window title of a `ui.page` (applied while the app is shown).
- `coExt.badge(v)` — the module's badge in the shell (count on its app tile, dot on ▦); `0`/blank/`null` clears it.
- `coExt.notify({title, body, tag, open})` — a push to the signed-in person (`notify.push`, *Notifications of apps*).
- `coExt.on('context'|'blur'|'chat'|'refresh', fn)` — `refresh`: an action an agent asked for ran in this app (F14b-1; also the person's Run on its card, F14b-2).

Composer slot (`ui.composer`, a page in the action row of the message box; CO Web captures for the frame, which has an
opaque origin): `coExt.input`/`focusInput` (`composer.input`), `coExt.audio.start(maxSeconds, {silenceMs})`/`stop`/`cancel`
(`media.audio`; with `silenceMs` the recording stops by itself after that much quiet following speech, event `audio`
`{silence: true}`, then `stop()` returns it), `coExt.speech.*` (`media.speech`), `coExt.send(text)` (`composer.send`: the
text goes out as the chat's next message with the composer's agent and model; refused while the chat is busy and
without the person: a click into the page allows up to 10 sends within 10 minutes, else `needs_user_touch`),
`coExt.play(bytes, type)` / `coExt.play(null)` (`media.play`: CO Web plays an `audio/*` ArrayBuffer up to 10 MB and
answers `{ended}` when it ends or is stopped). With `chat.read` a composer page gets `chat` `{events, canAsk}` like a
viewer panel. Examples: `dictation/README.md` (input), `voice/README.md` (voice mode).

Core services (`coExt.req`):

| Name | Args → result | Needs |
|---|---|---|
| `file.get` | `{path}` → `{name, mimeType, id, md5, modifiedTime, size, bytes}` | `files.read` |
| `file.pdf` | `{path}` → `{bytes, note}`: the file converted to PDF by Google Drive (Office, text; a temporary copy in My Drive is deleted; `note` says when it could not be) | `files.read` |
| `file.sibling` | `{path, name, withBytes?}` → `{id, name, appProperties, bytes}` or `null`: a file next to `path` whose name starts with the name of `path` (`bytes` null with `withBytes: false`) | `files.read` |
| `file.putSibling` | `{path, name, bytes, mimeType, appProperties}` → `{id}`: create such a file, or replace one whose first app property has the same value (a file the module made for this original); anything else is refused | `files.write` |
| `chat.ask` | `{text, files: [{name, type, bytes}]}` → `{ok}`: the viewer's chat sends this message (a new chat is made for a draft); `send: false` (CO Web 0.135.0) only puts the text into its message box, the person sends it | `chat.post`, viewer panel |
| `file.ask` | `{path, quote}` → `{ok}` or error `no_chat`: "Ask in chat" about a selection of an open file (CO Web 0.132.0) — the chat of the file (`projects/<p>/chats/<c>/…`, else the chat open in the window) opens with `About the file <path>: «quote»` in its message box; the person writes the question and sends it, nothing is sent by itself. The core's file viewer does the same. Only inside the shell | `chat.post`, any page |
| `chat.reveal` | `{eventId}` → scrolls the chat to the message | viewer panel |
| `panel.close` | `{}` → closes the viewer | viewer panel |
| `chat.partCounts` | `{part, counts: {<chatId>: n}}` → `{ok}`: the whole set of counts of a chat-folder part the module fills with a `ui.chatPart` (replaces the earlier set; chats not named count 0); any page of the module may report it, usually its tray (loaded on every page); at most 5000 chats | the module declares `ui.chatPart` for that `part` |
| `chat.open` | `{projectId, chatId?, viewer?, mode?}` → `{ok}`: opens that chat of the shown environment in the shell (from a bare page or an app window: a new tab of CO); ids only, the server decides access as for any address. `viewer` (letters, digits, space, `_.-`, ≤ 64) is a document of the module's own chat-mode viewer (`mode` names the mode, else its first mode with a viewer): `?<param>=<viewer>` shows the viewer left of the chat; without `chatId` the project address opens the chat of that document or makes one at the first question. `draft` (CO Web 0.135.0, also needs `chat.post`): one line (line breaks and control characters become spaces, ≤ 600) put into the message box of that chat; never sent by itself, dropped when CO opens in a new tab | `ui.navigate` (+ `chat.post` for `draft`) |

`path` is always relative to AI-Workbench and starts with `projects/`.

CO Web fills the manifest-declared names in, but never shows a module more than it declared: pages of a switched-off
module disappear, its modes, file actions and message views go with it; only `sideJobs` stay listed so that old rows of
a switched-off module remain collapsed and out of the inbox.

### Viewer pages (`ui.panel` of a mode)

`ctx.params[param]` is the document path, `ctx.chat = {id|null, title}`. With `chat.read` the page gets
`chat` messages `{events, canAsk}` whenever the chat changes (`events`: user and assistant messages of the chat with
`eventId, type, text, status, createdUtc, jobId`).


### Persistent module chat (F14f, CO Web 0.136.0)

Optional `provides.moduleChat: {mode, panel, icon?, label?}` names a declared
`provides.modes[].key` and a `ui.panel` id. The mode must have rules. `label`
defaults to the module title; `icon` defaults to the first app tile icon (or ▫).
The chat title is `<icon> <label>`.
The module still declares a `ui.page` with `app: true` for its launcher tile;
when `moduleChat` is present, every tile of that module opens its persistent
chat instead of that page. Modules without the declaration retain their behavior.

The core creates the chat on first opening, with the mode on, in the person's
Applications project. Creation is serialized and retryable: one chat per module
and authenticated environment across tabs/devices. The chat's `moduleChat` field
identifies its module; reopening from the chat tree also displays its panel,
without a document path. Existing document viewers are unchanged. On desktop
this panel is left of the chat; on phones the View/Chat tabs keep both mounted.
The panel gets the existing ext/1 chat/event/ask services and empty document
params. Permissions of those services still apply. A disabled or unavailable
module has no panel. Trashed module chats must be restored before the tile can
open them; after permanent deletion, opening the tile creates a new chat. Moving a chat within the environment preserves its identity; a move
to another environment is refused by the tile. No agent or module-page call is
added: `module_chat` is an authenticated core user operation.


### Message cards (`ui.messageCard`, CO Web 0.138.0)

A `ui.messageCard` `{slot, id, entry, title}` is a page shown inside a finished agent answer. The agent writes, as a
paragraph of its own (a blank line before and after, at most 3 spaces of indent), `[[card <module>/<id> id=<opaque>]]` (module and card id as in the manifest, the opaque id letters, digits,
`_-`, ≤ 128 — a reference only, never content); CO Web cuts the line and shows the page there in a sandboxed frame
(`mode` block, the height it asks for with `coExt.size(0, h, false)`), with `ctx.card {id}`, `ctx.chat {projectId,
chatId}`, `ctx.eventId`. Rules of the core: only answers with status completed, not imported, in the person's own chat
of the environment that they can write in (not shared, not family, not read-only, not a draft); only an enabled module
that declares that card id under its own module id; at most 3 cards per answer (more stay text), a repeated line once;
only a top-level paragraph that is exactly the marker (the chat's Markdown lexer: never in code, HTML incl.
comments, quotes, lists, tables or a longer paragraph), never in user
messages or the shared Markdown component. Cards show only after the sharing lookup of exactly this chat came back
with no shares and `restricted: false`
(R2: no shared ancestor chat, no restricted job; an older server without the field, unknown, failed or stale = text).
Child chats (branches, side questions, subtasks) get no cards yet: R2 does not see a family room among the ancestors. Elsewhere, or when the module is off
or lacks the card, a line of text stands there: no frame and no request. The frame is keyed by environment, chat, answer
and card, so another chat or environment never gets it. A card page has the rights of the module's other pages (its own
user ops, declared permissions); no device ops. It adds no approval: an action with an outside effect stays the
person's click in the page, as in the module's app (relay outward actions keep their own Run, see below).

### Desk widgets (`ui.widget`, CO Web 0.170.0)

A `ui.widget` `{slot, id, entry, title, icon?, size: {min, max, default}, default?}` is a widget of the desk: the desk is
pages of a grid (8×6 cells on a computer, 4×6 on a phone, turned round like a cylinder) where the person puts, moves and
resizes widgets. `size` gives `[w, h]` in cells (1 ≤ w ≤ 8, 1 ≤ h ≤ 6, min ≤ default ≤ max; on a phone the width is cut
to 4); a widget without a valid `size` is left out. `default: true` puts it on the first page of a desk that is new or
upgraded from one without pages (after the core's Recent chats and Search). The core names no module: the widget's type
on the desk is `<module>/<id>`, everything else comes from the manifest. The page fills the box the person gave it
(sandboxed frame, no `coExt.size`), with `ctx.widget {id, w, h, cls: "phone" | "pc"}`; a new size comes as a `context`
event, the frame stays. Theme and `theme.skinStyle` as for every page. A widget has the rights of the module's other
pages (its own user ops, declared permissions; `ui.navigate` to open the module's app); no device ops. A module that is
off (or off for the person) has no widget: not on the desk, not in the picker; one already placed stays in the desk data
and shows again when the module is back. `desk_put` accepts a new widget type only of a module that is on for the person
and only within its size limits.

### Agent actions via a relay (F14b-4)

An action may declare `via: "home-relay"` with the usual op, description, flat
args schema and outward flag. It names a worker operation, so need not appear
in `server.ops.user`. The core resolves `via` as an installed trusted transport
module exporting the internal `relay.status`/`relay.appCall` contract. Invalid ids,
missing/disabled/untrusted providers and missing contracts fail closed; no direct
fallback is attempted. The toolbox currently supports the home-relay provider.
Only standard modules expose these actions, as for ordinary module actions.

The toolbox obtains `app_relay_status {jobId,app,action}` containing env, version,
schema and relay public key, seals with `RelayClient.seal(..., app_version=version)`,
and sends `app_relay_call {jobId,app,action,version,envelope:{id,pk,iv,ct}}`. The
host derives env/rights from the live job on both calls. `ok:true,envelope` means
transport completed; only the executor can authenticate/decrypt handler success.
The site receives no plaintext args or result. See home-relay README for local
root-owned `agentActions` registration and the trusted worker dispatch protocol.

For relay actions, ordinary plaintext `app_action` is refused before schema
validation or card creation. For `outward:true`, status advertises approvalProtocol1;
`app_relay_propose` stages an encrypted immutable proposal on the worker and creates
a metadata-only card. User-only `app_request_relay` carries fresh-key private preview,
Run and result envelopes. The worker durably claims the proposal before execution;
ambiguous results never automatically retry. `app_relay_result` lets a later authorized
job retrieve the encrypted outcome. Existing direct outward cards retain their behavior.
Relay legacy page operations require reviewed local pageActions registration; see
[home-relay/APPROVALS.md](home-relay/APPROVALS.md) for migration, binding and downgrade gates.


### Standard notification area (tray)

A ui.header frame receives ctx.tray=true when the shell supports declarative tray items. It calls coExt.tray.set([{id,icon,label,badge?}]); an empty array unregisters its items. The authenticated MessagePort is the only registration channel. At most 32 items; unique id matches [a-zA-Z0-9_-]{1,64}, icon at most 16 UTF-16 units, label 160 and optional badge 8. Invalid batches are rejected atomically; providers must bound presentation strings and keep full details in their panel.

The shell owns icon size, focus, title/aria labels, overflow and pin preferences per environment. Hidden providers stay mounted. coExt.on('tray.activate',({id})=>...) opens the module panel; coExt.size(width,height,true) anchors it to that item and clamps it to the viewport. blur closes it. Frames keep their old header rendering when ctx.tray is absent. Unmount, account change or frame reload removes registrations.

### Private object transport

A home-relay object provider can declare provides.objects.calls={status:'module_status',call:'module_call'}. Both names must be declared user operations. The core exposes these routes only for a reachable authorized keeper. CO Web obtains the bound relay key and encrypts the request; it validates the returned exact address and level before displaying a card. Shared-context lookups do not silently use the person's private route. Page locators and texts need not enter the site database.


### Batching short session reads

A standard module may declare `server.batchReads`, an explicit subset of `server.ops.user`.
Only short read-only/idempotent operations belong here: never writes, outward actions,
host operations, or slow remote calls. The installer validates the channel; maintainers
review the read-only contract. `modules_list` advertises the eligible operations to CO Web,
which coalesces them with core reads. The server still checks the enabled module and the
member's environment on every item. Unlisted calls retain their normal request path.
