# browser-tabs — the CO browser as an app (ext/1, SPEC §3.6b item 9, F15.5a)

The browser the agents drive (Edge of CO Desktop, library tool `browser-agent`) was visible only through its own
window. This module is its **app** 🌐 "Browser" in ▦ / on the desk:

- every tab with **whose it is** (an agent working, an agent's finished job, kept for you = drafts, yours), the
  **chat** of the agent (a button that opens it), the site, the address without query and the title, the **lock**
  (🔒 pinned in the browser: agents never close it), a **captcha waiting** for you, typed text, and when the tab closes;
- **Show** — brings the tab and its window to the front ("take over": the tab's own orange panel has Take over, then the
  agent waits); **Close** — closes an agent's or your unlocked tab (second press confirms, typed text is lost);
  **Open CO browser** — starts Edge like CO Desktop does when it is not running;
- the owner only: the page says nothing for a household member.

## Where the data is (SPEC §3.4a item 4)

The page runs in CO Desktop on the home PC and calls the device ops `ab_tabs`, `ab_open`, `ab_focus`, `ab_close`
(`device/browser_tabs.py`, python -I, sha256-checked by CO Desktop). The script runs `browser-agent.py tab-admin …`
(tool 0.18.0+: straight over CDP, no session) and adds the project of the chat from the workbench folders. **Nothing is
stored and nothing goes to the server**; page content is never read; addresses are cut to origin and path. In a plain
browser or on a phone the call fails with `device_op_unavailable` and the page says where it runs.

The tool is found in `AIWB_TOOLS_DIR`, `C:\AIWorkbench\tools`, `<drive>\AI-Workbench\tools`.

## Tests

`python modules/browser-tabs/tests/test_device.py` — device ops against a fake browser-agent, bad ids, the page's row
model (node).
