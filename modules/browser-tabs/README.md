# browser-tabs — the CO browser as an app (ext/1, SPEC §3.6b item 9, F15.5a)

The browser the agents drive (Edge of CO Desktop, library tool `browser-agent`) was visible only through its own
window. This module is its **app** 🌐 "Browser" in ▦ / on the desk:

- every tab with **whose it is** (an agent working, an agent's finished job, kept for you = drafts, yours), the
  **chat** of the agent (a button that opens it), the site, the address without query and the title, the **lock**
  (🔒 pinned in the browser: agents never close it; a tab whose lock is unknown is not closable either), a **captcha waiting** for you, typed text, and when the tab closes;
- **Show** — brings the tab and its window to the front ("take over": the tab's own orange panel has Take over, then the
  agent waits); **Close** — closes an unlocked tab (second press confirms; typed text and kept drafts are lost; never a tab of a working agent job or when locks are unknown);
  **Open CO browser** — starts Edge like CO Desktop does when it is not running;
- the owner only: the page says nothing for a household member; the device script runs only on the owner's own CO Desktop: `%LOCALAPPDATA%\CO\device.json`, written by the CO Desktop host from its Google sign-in, must have `role: owner` and `account` = `ownerEmail`, else `not_owner`; nothing the page sends is trusted. **What the host lacks:** `ModuleLoader.DeviceOpAsync` passes the script no per-call identity (`kind, op, args, ext, module, version, stateDir, platform` only), so a household member who signs into CO web inside the owner's CO Desktop is not told apart from the owner (the page's `ctx.owner` check is a courtesy). The host should add the verified person of the web session (`env`, `email`) to the request outside `args`, or refuse device ops of module pages whose session is not the device's owner; the script then compares it.

## Where the data is (SPEC §3.4a item 4)

The page runs in CO Desktop on the home PC and calls the device ops `ab_tabs`, `ab_open`, `ab_focus`, `ab_close`
(`device/browser_tabs.py`, python -I, sha256-checked by CO Desktop). The script runs `browser-agent.py tab-admin …`
(tool 0.18.0+: straight over CDP, no session) and adds the project of the chat from the workbench folders. **Nothing is
stored and nothing goes to the server**; page content is never read; addresses are cut to origin and path (http(s): origin only; internal pages without query; data:, file: as the scheme). In a plain
browser or on a phone the call fails with `device_op_unavailable` and the page says where it runs.

The tool is found in `AIWB_TOOLS_DIR`, `C:\AIWorkbench\tools`, `<drive>\AI-Workbench\tools`.

## Tests

`python modules/browser-tabs/tests/test_browser_tabs.py` — device ops against a fake browser-agent, bad ids, the page's row
model (node). The tool-side guards of `close` are tested in `browser-agent/tests/test_tabadmin.mjs` against a fake CDP browser.
