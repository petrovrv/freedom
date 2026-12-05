# Interface skins

Settings → Оформление offers System (existing OS preference), Chrome, Midnight,
Lavender and Forest. A selection applies to the shell and theme-aware module pages.
The native browser receives the palette when opened through its module page and
while that page remains mounted. Browser web content and OS-owned title bars keep
their own styling. This does not change browser access rights or website permissions.

Since CO Web 0.169.0 the selection and up to 30 own skins live on the server, per home
environment (kv `env/<env>` `look` = `{selected, custom[], rev}`; user ops `look_get` /
`look_put` with the expected revision, 409 with the stored copy on a conflict). The same
look appears on every device of the person; the browser keeps a cache for the first paint
and offline use and sends what was changed offline on the next contact. The first visit
with an empty server copy moves the skins of that browser up. Changes from another device
or from the person's agent are picked up within about 15 s (user op `app_events`, app
`appearance`) and when the window comes to the front. Invalid data falls back to System;
a refused write displays an error. Preview is temporary and is cancelled when leaving
settings; Save as new skin gives it a new identity. Download JSON / Upload JSON still work.

## Family skins

Settings → Оформление → Скины семьи lists the skins the other people of the installation
saved, with the author's name. «Надеть» copies one into your own skins and selects it; the
author's skin never changes and the copy is not shown to the family until you tick it.
Each own skin has «показывать семье» (on by default, `shared: false` hides it). The gallery
(user op `skin_gallery`, read only) carries the skin data and the author's display name,
nothing else of another environment.

## Creating a skin with an agent

Describe the look and supply a reference image in your own chat. The agent can
produce a JSON skin, which you preview, save and select in your settings. This is
background work: obey the installation's session and weekly budget limits. Work
on personal variants independently; do not overwrite another person's preference.

The portable format has `name` (1–60 characters, no markup), `scheme` (`light` or `dark`),
`radius` (integer 0–24), and `colors`: bg, panel, panel-2, fg, muted, line, accent,
accent-fg, ok, warn, bad, user, code. Every color is #RRGGBB. Optional `id` is
replaced on save. Only validated data is used; CSS, markup, URLs and scripts are
not accepted. The file limit is 16 KiB; a UTF-8 byte order mark in front (Notepad) is
ignored. Preserve readable text and status colors.

Format v2 (0.169.0) adds optional fields, each a name from a fixed list; a v1 file works
unchanged, unknown fields and values are refused:

| Field | Values |
|---|---|
| `style` | `grunge` |
| `font` | `system`, `grenze` (bundled), `serif`, `rounded`, `mono`, `handwritten` |
| `icons` | `standard`, `drawn` (the hand-drawn glyphs; `style: "grunge"` implies `drawn` unless `icons` says otherwise) |
| `accents` | up to 6 colors #RRGGBB (CSS variables `--accent-1`…`--accent-6`, also passed to module pages) |
| `wallpaper` | `none`, `stars`, `grain`, `paper`, `grid` (patterns drawn from the skin's own colors) |
| `density` | `normal`, `compact` |
| `shared` | `false` hides an own skin from the family gallery |

```json
{"name": "Night garden", "scheme": "dark", "radius": 8, "font": "rounded", "icons": "drawn",
 "wallpaper": "stars", "density": "normal", "accents": ["#e8a3c1", "#a3c9e8"],
 "colors": {"bg": "#1b1a22", "panel": "#24222d", "panel-2": "#2e2b39", "fg": "#ece6f2", "muted": "#a9a1b5",
  "line": "#433e52", "accent": "#e8a3c1", "accent-fg": "#1b1a22", "ok": "#9fd1a5", "warn": "#e8c48a",
  "bad": "#f0a0a0", "user": "#332c3d", "code": "#24222d"}}
```

## The agent changes the person's look (app `appearance`)

The person's own agent changes their look itself, without a release and without the
installation owner: the core app `appearance` of the MCP tools `app_list` / `app_action`.
The environment is the one of the job (never a name the caller gives), so an agent only
ever changes the look of the person whose chat it works in. As for every app action: not
in a shared chat or below one, not in a restricted job, not in a read-only chat. None of
the actions is outward (no card to confirm).

| Action | Arguments | Does |
|---|---|---|
| `look_get` | — | selected id (`system` = standard), own skins, built-in ids |
| `skin_save` | `json` (skin text), `select` (default true) | adds a new own skin (or replaces the own skin with that `id`) and selects it |
| `skin_select` | `id` | `system`, a built-in id or an own `custom-…` id |
| `skin_delete` | `id` | deletes an own skin (System if it was selected) |
| `look_reset` | — | back to System; own skins stay |
| `gallery_list` | — | family skins: gallery id, author name, skin |
| `gallery_wear` | `id` (gallery id) | copies a family skin into the own skins and selects it |
| `desk_get` | — | the Home desk (pins, taskbar, `pages.pc` 8×6 / `pages.phone` 4×6 with items `{id, type, x, y, w, h, cfg?}`), its `rev`, the widget types it may hold with size limits |
| `desk_put` | `json` (the whole desk), `expectRev` | replaces the desk when `expectRev` is its `rev` (else `conflict`: read again); the same checks as the page: inside the grid, no overlaps, widget limits, pins only of what the person reads |
| `widget_list` | — | the person's own widgets |
| `widget_save` | `json` `{id?, title, icon?, description?, html, size {min, max, default}}` | saves an own widget (with an own `id`: replaces it); desk type `own/<id>` |
| `widget_delete` | `id` | deletes an own widget; its items leave the desk |

Example: `app_action {"app": "appearance", "action": "skin_save", "args": {"json": "{\"name\": …}"}}`.
The open pages of the person switch within seconds. Ask before deleting a skin the person
made; `look_reset` is always a safe way back.

### Home layout and own widgets (CO Web 0.171.0)

The same app lets the person's own session arrange their Home desk and make widgets of
their own, without a release and without the installation owner:

- Layout: `desk_get`, change the pages (move, resize, add or remove widgets and pages; keep
  item ids unique, keep everything inside the grid), `desk_put` with `expectRev`. Change
  only what the person asked for; never reset the desk or drop their pins and notes.
- Own widget: `widget_save`, then an item `{id, type: "own/<id>", x, y, w, h}` on a page with
  `desk_put` (or the person adds it in the desk's edit mode, where it is listed with the
  other widgets). The HTML runs in a frame sandboxed to scripts only, with
  `default-src 'none'`: inline HTML, CSS and JavaScript, images and fonts only as `data:`
  URLs, no requests, no cookies or storage of CO, nothing of other widgets or people.
  A frame may still navigate itself (a link, `location`): CO stops such a widget at once;
  what it holds is only its own cfg and the skin's colours, so keep secrets out of a cfg.
  In the frame `co.ctx` is `{w, h, cls, cfg, colors}` (size in cells, `pc`/`phone`, the item's
  cfg, the skin's colours, also as CSS variables `--fg`, `--bg`, `--accent`, …),
  `co.onContext(fn)` follows changes, `co.save(cfg)` keeps up to 8 short values (strings ≤
  2000 characters, numbers, booleans) with the desk on every device. At most 20 own
  widgets of 32 KB each.
- Skins, fonts (`font` of the skin format), colours and icons (`icons`, pin icons on the
  desk) stay the skin format above. A layout, a font file or a widget that needs data of
  the workbench (chats, mail, calendar) is shared code: a core or module change with normal
  review and release.

## Validation

- `npm run build` in co-web.
- Start Vite on port 5187, then `node tests/skins.test.mjs` (selection, persistence,
  preview rollback, custom save, invalid import, BOM, format v2, environment isolation,
  mobile width), `node tests/skins-sync.test.mjs` (server copy, clean profile, merge,
  pickup of changes, family gallery), `grunge.test.mjs`, `grunge-home.test.mjs`.
- `node src/skins.selftest.ts` (in `npm test`).
- `python co-agent/tests/actions-test.py --test look-test.php` (server and app `appearance`),
  `--test ownwidgets-test.php` (desk and own widgets through the app), `node tests/own-widget.test.mjs`
  (sandbox, no network, cfg through the desk).
- Build `modules/cordyceps-browser/preview/Preview.csproj` with a unique AiwbBuildRoot.
- Preview executable `--smoke <report>`: existing browser safety checks and native skin,
  pause-button state and background-tab closure regression checks.
- Preview executable `--chrome-shot <png>` renders only its own offscreen test window.

The browser layout uses a tab strip, compact navigation, a rounded address field,
optional page-card sidebar and overflow menu. The takeover button remains visible.

## Personal authority

Every person, including a household member, may create, edit, save, select and reset
their own skins without the installation owner's approval. These reversible changes
do not require publishing a shared application release. Keep a System fallback and
never overwrite another person's preference. Personal palette data does not grant
permission to change shared application code or another environment. Layout changes
not expressible in the skin format still require implementation and normal testing.

The Concierge bell opens a persistent private dialogue for appearance, settings,
plugins and problems. The globe in the shell opens the native browser directly when
available; otherwise it opens the module's availability page. The native address bar
accepts Google searches as well as HTTP/HTTPS URLs.

## Grunge

Grunge is an optional charcoal and dusty-pink preset with bundled Grenze (OFL), drawn eyes and galaxy icons. Select it in Appearance; no other account selection changes. The optional portable `style: "grunge"` field preserves its font, glyphs and compact layout through export/import and custom palette saves. Unknown style values are rejected. System clears the style. Code blocks retain monospace for alignment.

If the native file chooser does not open, expand the paste-JSON option in the skin
editor, paste the file contents and load from text. Both methods validate the same
16 KiB data format and show a loaded confirmation before preview/save. Neither
method installs application code: new layout features require an application update.
