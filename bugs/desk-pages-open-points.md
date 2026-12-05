# Desk pages (CO Web 0.170.0): open points after the release

Observed on 2026-12-05 after CO Web 0.170.0 (main 9aef67c), not blocking.

1. **A pin on a full desk is invisible** (Codex review P2, `co-web/src/deskPages.ts` fitPins). When all 12 pages of a
   device class are full, `fitPins()` stops placing shortcuts; `addPin()` still saves the pin, so it is "pinned" but
   shown nowhere on that class. Fix: refuse the pin when either class has no free cell (with a message), or show the
   unplaced shortcuts in the notice of the desk.
2. **The widget picker shows a module's whole description** for its widget (e.g. the calendar's long manifest
   description). `ui.widget` could take an optional `description` of its own; until then the picker could cut it to
   one line.
3. **Esc in the widget picker also ends edit mode** (the picker closes on the window keydown, the desk root takes the
   same key). Expected: Esc closes only the picker.
4. **The 64 KB limit counts the whole desk** (both device classes, all notes). Many long notes reach it quickly; the
   edit is then refused with the text kept in the notice. A larger limit for notes, or notes outside `kv desk`, may
   be wanted.
5. Agent actions `home_get` / `home_set` of the core app `appearance` (spec part C: the agent changes the person's Home
   layout and widgets) are not implemented yet.
