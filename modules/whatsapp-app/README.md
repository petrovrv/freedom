# whatsapp-app — the 💬 WhatsApp app: Jarvis and my WhatsApp (ext/1, SPEC §3.6b item 9, F15.5a)

Two accounts, one app, two tabs:

- **Jarvis** — the workbench's own WhatsApp account (service of the module `whatsapp`): whether the service runs, how
  many messages came in 24 h, the latest incoming messages (name, group / family / not a contact, the **first 80
  characters**) and a button to the chat where its answers and draft cards (module `whatsapp` message card) are.
- **My WhatsApp** — the owner's personal WhatsApp: an explanation and one button that opens WhatsApp Web in the CO
  browser (a new tab with the fixed address through `tab-admin open-wa`, the page is not read: no snapshot, no session; or the open tab is brought to the front). Agents prepare **reply drafts** there through the tool `whatsapp-web`
  and never send; the app does not read personal conversations at all.

The owner only: for a household member the page says that and shows nothing; ; the device script runs only on the owner's own CO Desktop: `%LOCALAPPDATA%\CO\device.json`, written by the CO Desktop host from its Google sign-in, must have `role: owner` and `account` = `ownerEmail`, else `not_owner`; nothing the page sends is trusted. **What the host lacks:** `ModuleLoader.DeviceOpAsync` passes the script no per-call identity (`kind, op, args, ext, module, version, stateDir, platform` only), so a household member who signs into CO web inside the owner's CO Desktop is not told apart from the owner (the page's `ctx.owner` check is a courtesy). The host should add the verified person of the web session (`env`, `email`) to the request outside `args`, or refuse device ops of module pages whose session is not the device's owner; the script then compares it. There is no "send" anywhere in the app.

## Where the data is (SPEC §3.4a item 4)

The page runs in CO Desktop on the home PC and calls the device ops `wa_app_state`, `wa_app_personal`,
`wa_app_personal_open` (`device/whatsapp_app.py`, python -I). `wa_app_state` reads the wa-agent folder of that PC
(`status.json`, `config.json`, the tail of `inbox.jsonl`), keeps nothing and sends nothing to the server: the previews exist
only on the PC and in the open page. In a plain browser or on a phone the call fails with `device_op_unavailable` and the
page says so. The 80-character preview is what the owner's pushes already show; full texts, message ids and addresses are not
returned, the own number only as its last four digits.

The chat button needs the chat id in `config.json` of wa-agent (`whatsapp-agent config --chat CHAT-…`); without it the
button is not shown.

## Tests

`python modules/whatsapp-app/tests/test_whatsapp_app.py` — fake wa-agent folder and browser-agent, privacy of the answer,
page parts (node).
