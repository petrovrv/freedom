# Module whatsapp (the workbench's own WhatsApp account)

A second WhatsApp number for the workbench itself, not the owner's personal one. Household members write to it as to
their own CO chat; other saved contacts and groups get an isolated assistant; the owner can ask any agent to write to
someone first.

| Who | What happens |
|---|---|
| household member (`config --family NUMBER=ENV`), direct | a normal job in their own chat "💬 WhatsApp" of their environment (made on first use), their dossier and permissions |
| other saved contact, direct | an isolated job in the owner's chat "💬 WhatsApp: contacts". Without the owner in the conversation the agent is the owner's concierge: it serves only people the owner introduced (`note`, or its own first message `send --purpose`), decides obvious things itself within those notes and, for anything not obvious (outside the notes, promises, appointments, money, the owner's time or private matters, other people), asks them to wait and sends the owner a 🔔; to a person not introduced it only takes a message for the owner and asks the owner who it is |
| group | silent until called (mention, reply to it, a word of `config --names`); sees the group's last 15 messages; same rules when the owner is not in the group |
| anyone else | logged only |

Outside the family: 20 turns an hour and 80 a day per conversation; every isolated turn carries the anti-injection rules.

| Layer | Here |
|---|---|
| service (home PC) | `tools/whatsapp-agent` — `whatsapp-agent.py run --forever --forward co` under Bridge: [whatsapp-web.js](https://github.com/pedroslopez/whatsapp-web.js) in Edge (own profile, window off the screen), local API on 127.0.0.1 with a token in keyring; incoming direct messages from saved contacts go to `forward`, everyone else is logged and ignored |
| server | `server/ops.php` — host ops `wa_ask` (finds or makes the chat by title in the environment's home project, puts `💬 name: text` and a job, one per conversation at a time, session resumed within 6 h) and `wa_answer` |
| voice notes | a voice note (or audio file) from a household member or saved contact is downloaded, sent to the home voice hub of module voice (`whatsapp-agent.py transcribe`: hub address from `voice-point.json`, the point key in keyring `aiwb/voice-hub`; speech to text by speaches on the family server) and deleted; the agent gets the transcript. Without a hub it stays `[ptt]`. Voice of non-contacts is never downloaded |
| isolation | the job carries `request.whatsapp`; Bridge 1.21+ then gives it `permissions.files = isolated` (Claude `--safe-mode`, `--tools WebSearch,WebFetch`, file tools denied, no shell, devices, context folders, MCP, CLAUDE.md or module context), whatever the request says; an older Bridge refuses `isolated`. The prompt has nothing of the owner's: no dossier, other chats or protocol |
| context | `context/whatsapp.md` — the owner's agents may send through the account only when the owner asks (`whatsapp-agent send`) |
| data | none on the server; at home `%LOCALAPPDATA%/AIWorkbench/wa-agent/` (linked-device session, inbox, events, `config.json` with the chat) |

Unofficial: WhatsApp's terms do not allow automated personal accounts and it may ban the number. Use a number you can
lose, do not send bulk messages.

Install:

    python install/freedom_modules.py install modules/whatsapp --enable
    python <tools>/whatsapp-agent/whatsapp-agent.py setup
    python <tools>/whatsapp-agent/whatsapp-agent.py start && python <tools>/whatsapp-agent/whatsapp-agent.py qr-window
    # scan the QR with the agent's phone (Linked devices), then choose the chat:
    python <tools>/whatsapp-agent/whatsapp-agent.py config --chat CHAT-... --assistant "the assistant of ..."
    # optional: CO pushes of these environments go to their numbers (--family NUMBER=ENV) on WhatsApp
    python <tools>/whatsapp-agent/whatsapp-agent.py config --pushes "<env>"

Pushes (0.3.0): the server hands every push to the module's `notify` hook (ext/1 `provides.notify`); copies are kept
only for envs the home service asked for in the last 30 min (`state/modules/whatsapp/pushes.json`, at most 300, 24 h)
and the service fetches them with host op `wa_pushes` every 20 s.

Message card (0.6.0, CO Web 0.138.0, `ui.messageCard` `draft`): the owner asks an agent to write to someone; the agent files a
draft with the app action `wa_draft_create` (only keeps it, `outward: false`) and writes `[[card whatsapp/draft id=<id>]]`.
The card (`ui/card.*`) shows recipient, text and purpose for editing; **Send is the owner's click only** (`wa_draft_send` is
no agent action and refuses an agent call), the server keeps it 10 s (**Cancel**, `wa_draft_cancel`), then the schedule
service `outbox` (`home/outbox.py`, every minute on the home PC) takes what is due with the host op `wa_outbox` and sends
it with the library tool `whatsapp-agent send` (the account's own CLI; the owner's personal WhatsApp is never used), and
reports `wa_outbox_done`: `sent`, `failed` (the tool refused, nothing left) or `unknown` (unclear, never retried). While the
service is not ready the script takes nothing; a draft not taken 15 min after its delay fails with `service_offline`
instead of leaving late. Drafts live in `state/modules/whatsapp/drafts.json` (owner's environment only, 14 days).
Checks: `python -m pytest home`, `php tests/drafts.php`, `node tests/card-draft.mjs` (Playwright).

TODO (card, review 2): (1) the read-guard mark of a chat reaches the database with a delay of a few seconds and Codex / site-executor jobs
write no such events yet, so `wa_draft_create` may still pass in that window: a synchronous check in the PreToolUse hook of read-guard
for `app_action` `wa_draft_create` in a tainted chat; (2) `wa_draft_create` shows in `app_list` to household members although it always
answers `owner_only`: an `ownerOnly` flag of an action in the core (`co_app_modules`). Until then the highlighted purpose field and the
person's own Send click are the guard. Test of the chat mark with a real database: `python co-agent/tests/actions-test.py --test whatsapp-draft-test.php`.
