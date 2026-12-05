# Interface skins

Settings → Оформление offers System (existing OS preference), Chrome, Midnight,
Lavender and Forest. A selection applies to the shell and theme-aware module pages.
The native browser receives the palette when opened through its module page and
while that page remains mounted. Browser web content and OS-owned title bars keep
their own styling. This does not change browser access rights or website permissions.

Preferences and up to 30 custom skins are stored in localStorage per signed-in home
environment on this browser/device. They are not yet synchronized across devices.
Use Download JSON and Upload JSON to transfer a skin. Invalid/unavailable storage
falls back to System; a failed write displays an error. Preview is temporary and
is cancelled when leaving settings; Save as new skin gives it a new identity.

## Creating a skin with an agent

Describe the look and supply a reference image in your own chat. The agent can
produce a JSON skin, which you preview, save and select in your settings. This is
background work: obey the installation's session and weekly budget limits. Work
on personal variants independently; do not overwrite another person's preference.

The portable format has `name` (1–60 characters), `scheme` (`light` or `dark`),
`radius` (integer 0–24), and `colors`: bg, panel, panel-2, fg, muted, line, accent,
accent-fg, ok, warn, bad, user, code. Every color is #RRGGBB. Optional `id` is
replaced on save. Only validated data is used; CSS, markup, URLs and scripts are
not accepted. The file limit is 16 KiB. Preserve readable text and status colors.

## Validation

- `npm run build` in co-web.
- Start Vite on port 5187, then `node tests/skins.test.mjs`: selection, persistence,
  preview rollback, custom save, invalid import, environment isolation and mobile width.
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
