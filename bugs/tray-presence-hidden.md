# Presence hidden by shared tray overflow

Observed in source on 2026-12-03. geo-presence header declares every person as a tray item and hides its own status strip. Tray allocates at most six icons, possibly zero after subtracting sibling widths, and puts the rest under the overflow arrow. This can hide all household location indicators without a data error.

Reproduce: enable location chips and enough tray providers, or narrow the window. Location indicators disappear into overflow. Confirmed by header.js and Tray.tsx; the original live user screen was not captured.

Fix: retain the compact presence strip outside overflow. Recent also lacks a header shortcut when the taskbar is absent; add it. Route visits currently enter history immediately; qualify after 15 seconds of visible foreground use.
