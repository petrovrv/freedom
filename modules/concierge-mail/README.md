# Mail concierge

## No scheduled briefing (0.23.0)

The module no longer declares the service `briefing` (`deliver tick` every 10 minutes) nor its watcher. On the PC it ran
under Bridge without the tool library on its path, failed at import every 10 minutes and, with no delivery chosen, never
delivered; the morning summary of a person is a project schedule (schedules.json with `"watcher": true`, CO Web 0.158.0),
whose agent calls `briefing` and `spam-rescue` through `hubctl.py run`. The commands `briefing`, `spam-rescue` and
`deliver send|set|show|channels` stay; `deliver tick` / `watched_tick` stay for a scheduler of the person's own choice.

## Briefing as a watcher (0.22.0, F15.3; schedule removed in 0.23.0)

`provides.watchers` declares `briefing` (service `briefing`, `deliver tick` every 10 minutes): the core shows it in the tray
with the colour of its status and the menu Status / Schedule / Reports / Pause, and in the folder "Watchers" (CO Web 0.151.0).
The command is `deliver watched_tick` (`mailcli deliver tick`): it asks the site `watcher_state` (the push key of this PC) and
does nothing while the person paused it, then reports `watcher_report`: a heartbeat every run (`ok`, "Waiting for 07:30" /
"Delivery is off"), a report with counters when a briefing went out (`ok`), was not taken by any channel (`warn`) or crashed
(`fail`). **Nothing of the mail goes to the site**: a report holds a status and counters ("Sent: 7 lines to devices; 1
account(s) synced"), a failure only the class of the exception; the briefing itself stays at home. A briefing that was not
sent (nobody took it, a crash, or the PC was off past the window) keeps the dot yellow until a later briefing goes out.
The pause is kept on the site; a site that does not answer (the calls wait 5 s) never stops the briefing. No new permission (`push.key` was there). Deploy the site
(0.151.0) before the module; an older site answers `unknown_op` to the report, which is ignored.

## One-time codes for the person's browser (0.25.0, section 11)

Relay action `codes` (page action only, never an agent action): the person's Cordyceps tab asks with the host of a
one-time-code field (`{site, reveal?, minutes?}`). The handler mints a `mail.read` token from the person's account
credential, lists the newest messages of the last 10 minutes (at most 8; never sent, drafts, spam, trash), parses them in
memory, keeps those `mailstore.is_authentication` recognizes and pulls the code out (`home/mailcodes.py`: digits 4-8,
`123 456`, `G-123456`, or 5-10 letters and digits, near a code word in many languages). Nothing is written - not the code,
not the message, no log line with either; the store keeps its redacted stub as before. A code is returned only when the
sender's registrable domain (Public Suffix List with its private section, `home/psl.py`: a.github.io and b.github.io are
different sites) equals the site's and Gmail verified the sender: only the topmost `Authentication-Results`, written by
`mx.google.com`, counts (lower ones came with the message), with `dmarc=pass header.from=<that domain>` or `dkim=pass` signed
by that domain; other codes come back as `{domain, name, age, verified, match: false}` without the code until
the browser asks with `reveal` = that domain (the person said yes in the browser's own warning dialog). Banks, itsme, government,
mail providers and password managers are never served, as site (`blocked`) or as sender (`withheld` count). 60 calls per
10 minutes per handler; a rate-limited Gmail answers `mail_busy` instead of waiting past the relay's 30 s.
Deploy (`hub/hubctl.py deploy`) registers `codes` in the page actions; the handler's unit already loads the account
credential. Tests: `test_mailcodes.py`.

## Filing after sending (0.24.2)

Sending from a draft card or chat correspondence persists that chat and project with the outbox entry. Only after a
confirmed send, the sender links the final Gmail thread into the chat, as the person's confirmed link. Cancellation,
failed sends and unknown outcomes create no links. Filing retries independently after a failure or restart; it never
resends a letter. The guarded importer indexes the sent message immediately, so new threads appear in correspondence. The card reports pending filing. New mail and forwards use Gmail's final thread ID. The project ID
is retained on the chat link; this does not add a separate project correspondence screen. No mail body leaves home.
Deploy the home-server module before the UI.

## Draft card in an agent answer (0.17.0)

A `ui.messageCard` `draft` (CO Web 0.138.0) shows the same composer for one Gmail draft named by the agent's line
`[[card concierge-mail/draft id=<id>]]` (the id is the Gmail draft id or the Gmail message id that gmail-draft 0.4.0
prints; a message id is resolved once through Drafts and remembered in `card_alias`). The page reads the draft from the
home server end-to-end encrypted; nothing of the letter passes the site in clear or is copied into the chat.
`compose_card` gives the live state: a send from here (`wait`/`sending`/`unknown`/`sent`), else the draft with its
`revision` (its Gmail message id), `changed` after an edit in Gmail or ✉, or `unavailable` when it is gone without a send
from here (deleted, or sent outside CO; never reported as sent). Every write of a card carries `rev`: a draft changed or
removed meanwhile is not overwritten, deleted or queued (`conflict` / `draft gone`), the card offers to load the current
version. The sender checks every queued draft again before sending (`outbox.rev`): changed in the 10 s = not sent
(`changed outside`). Gmail has no conditional write (no compare-and-set): an outside change made between the check and the
write is overwritten by that write; the window is one request long, narrowed but not closed.
Send stays the person's click (no Ctrl+Enter in a card), with the usual 10 s Cancel; the agent has no send action and
the card adds no relay operation or approval: send and delete are the page's own human operations, as in ✉ (C3 moves
them with the rest of Mail). The thread is folded and loads on opening, rendered like ✉ (sanitised, read-guard notes,
sign-in-code stubs). Deploy the home-server module before the UI.

## Reply in a chat folder (0.16.0)

The Correspondence part embeds the existing mail reader and composer. Opening a thread stays in the folder;
Reply, Reply all and Forward use the same drafts, attachments and ten-second send cancellation as the Mail app.
The folder lists only `ctx.chat.chatId` through `chat_threads`; missing chat context never falls back to Inbox.
Global search, mailbox folders and new unrelated messages remain in the Mail app.
Pending sends recover only for threads linked to this chat (including the source thread of forwards).
The app and its panel keep their existing layout. Deploy the home-server module before the UI:
the composer now accepts an optional `chat` filter for `compose_outbox`.

Local, opt-in foundation for the agent email client described in docs/SPEC-concierge-mail.md. The module is disabled by default and does not send messages.

Run `python home/mailcli.py --root <private-archive-directory> --help`. Import an RFC822 message with `import-eml <file> --account <address>`, or fetch Gmail through read-only IMAP with `sync --account <address>`. Gmail credentials are retrieved from keyring service `aiwb/gmail`, account equal to the email address. No credentials are accepted in files or arguments.

The archive stores MIME originals and attachments by SHA256 and indexes plain text in SQLite FTS5. SQLite is the initial local implementation, not the PostgreSQL backend specified for the eventual homehub service. Keep the archive outside the source repository and outside shared chat directories. Disk encryption and access control remain deployment prerequisites.

The initial workflow supports cases, promises and versioned local reply drafts. Local drafts are not Gmail drafts. Publishing a draft uses the existing gmail-draft tool; sending is always performed by the owner. Security-code detection is a conservative heuristic, not the task-bound OTP vault from the specification.

Not yet implemented: PostgreSQL/pgvector, Gmail push (Pub/Sub) and Graph adapters, calendar integration, channel adapters, task-bound OTP, browser UI, automatic rules and family sharing. No production mailbox has been changed by this implementation.

Validation: `python -m unittest discover -s home -p "test_*.py"`.

## Safety and synchronization boundaries

Decoded MIME headers and text parts, nested forwarded mail included, pass read-guard and the authentication-code heuristic before any archive write. Nothing is dropped silently: a suspicious message is stored with `tainted=1` and its read-guard rules, and drafting on its thread needs the owner's explicit yes (`draft-save --confirm-untrusted`). A detected code, sign-in link or password reset is stored only as a visible stub (sender and date only: no subject, raw message, body or attachments), so the code never reaches disk; checkpoints and Maildir export skip such stubs, the provider keeps the original. The heuristic is not the task-bound OTP vault of section 11. Binary document contents are not extracted or analyzed. CLI output also passes read-guard before exposure to an agent.

Default `sync` reads Sent first and then INBOX using read-only IMAP. Special folders keep their English Gmail name in the archive (`[Gmail]/Sent Mail`, `[Gmail]/Spam`, aliases `@sent`, `@spam`, `@drafts`, `@trash`, `@all`); on a Gmail in another language they are found by their RFC 6154 special-use flag. A missing Sent folder aborts the sync. Sync is incremental: UIDs already archived for the folder's UIDVALIDITY are skipped and the rest is fetched in batches of 50; `--refetch` downloads them again, which also restores stubs that an improved code heuristic no longer treats as codes. `--folder` is a single-folder diagnostic snapshot. All snapshots are bounded: the result explicitly reports `complete_mailbox: false`. Absence of a locally indexed reply is not proof that no reply exists. Existing and newly saved drafts are checked against indexed sent replies. Latest incoming currently means import order; backfills require further reconciliation of reply chronology.

Forwarded message/rfc822 parts remain attachments, not the outer searchable body. In-Reply-To chains reconcile across arbitrary arrival order. A merge involving multiple existing draft histories refuses the import and preserves both histories for review. Archives created before reply-edge tracking need re-import to reconstruct their edges. Draft updates support optimistic version checks; undo retains immutable revision history. The critic blocks unfinished markers including the question-mark emoji and flags financial/legal content for review. It never authorizes sending.

## Local recovery and export

- `checkpoint <new-directory>` creates a consistent SQLite snapshot, all content-addressed blobs and a SHA256 manifest.
- `verify <checkpoint-directory>` checks manifest paths, hashes, database integrity and message/attachment references.
- `--root <new-archive-directory> restore <checkpoint-directory>` verifies and restores atomically to a new destination.
- `export-maildir <new-directory> --account <address>` exports exact archived RFC822 originals for one account.

Existing destinations are never overwritten. Checkpoints are **plaintext local recovery copies**, not the encrypted remote backup specified for production. Hashes detect accidental corruption, not malicious replacement of both data and manifest. Use a private protected destination. No automatic backup schedule or cloud upload is included.

## Reverse spam filter (section 6)

`sync --folder "[Gmail]/Spam"` takes a read-only snapshot of the spam folder; `spam-rescue --account <address>` lists the messages there that the owner's context says are wanted: the owner wrote to the sender, the sender is a known correspondent, or the sender's domain belongs to an open case (also `awaited_reply` when the case has an open promise of theirs). Shared mailbox domains (gmail.com etc.) never match by domain. Only a sender authenticated by the topmost Authentication-Results header of a trusted receiving provider (authserv-id `mx.google.com`; each result parsed separately, comments ignored: DMARC, or DKIM/SPF pass aligned with the From domain) is rescued; context matches without it are listed as `unverified`. Tainted and redacted messages are never rescued. Nothing is moved at the provider; the result has a one-line `report` for the briefing. The dossier and learning from the owner's corrections are not connected yet.

## Morning briefing (sections 3, 6, 11, 13)

Messages from mailing lists (List-Id, List-Unsubscribe), bulk or auto-submitted mail and no-reply, order, billing or notification robots are marked `automated` at import (older archives are classified once on open); they never count as "your turn" (the briefing only reports how many). The 24 h windows for codes and flagged mail use the message date, so a backfill of old mail is not news. Meeting passcodes next to a Teams/Zoom/Webex meeting id (en/de/nl/fr/ru), pickup codes and "you can also reset your password" footers are not sign-in codes.

`briefing [--account A ...] [--lang en|ru] [--days 14] [--text]` gives, most urgent first: overdue promises (yours, then theirs with a reminder hint), threads where the other side wrote last and no reply is sent (last `--days` days, closed cases and spam excluded), the spam rescue, mail flagged by read-guard and sign-in codes/links of the last 24 h (sender domain only), threads where the owner wrote last and nobody answered for 7+ days, and waiting drafts. `--text` prints only short lines for a push, WhatsApp or the voice hub; a quiet morning is one line. Read only: no drafts are created and nothing is sent or moved.

## Delivery of the briefing

The module names no channel. `deliver channels` asks the own site (push.php `op=channels`, push key `aiwb/co-push`)
where a push to the person can go: `devices` (CO push to the subscribed devices) and every notify hook of an enabled
module (`<module>/<id>`, e.g. a messenger), with `ready` when the module says so; `suggested` lists the ready ones.
Nothing is delivered until the person chose: `deliver set --channels devices,<module>/<id> --at 07:30 --lang ru
[--account <address> ...]` keeps the choice and the archive it reads (`--root`, else the default) in `concierge-mail/delivery.json` next to install.json (unknown channels are refused,
channels that are not ready give a warning). `deliver tick` (no longer scheduled by the module since 0.23.0), run every 10 minutes: once a day
from the chosen time (a PC that wakes up more than 3 h later skips the day), it syncs the chosen accounts, builds the
briefing and pushes it only to the chosen channels (title + at most 400 characters, the rest as "… +N").
`deliver send [--dry-run]` does it now, `deliver set --off` stops it and keeps the choice, `deliver show` prints it.
A separate settings page is planned.

## Mail store on the home server (0.7.0)

The whole mailbox lives on the home server (Linux, systemd), one store per person: own system user `aiwb-<slug>` (since 0.9.0 the one user of the person for all modules,
module `provider-accounts`; `hubctl.py deploy` renames the older `cmail-<slug>` to it, same uid),
own directory `/srv/data/mail/<slug>` (0700). Since 0.8.0 the Google sign-in is the person's shared account of the
module `provider-accounts` (`/etc/credstore.encrypted/account.<slug>.google.cred`, systemd-creds encrypted with the host key; one
consent for all modules of the person): sync mints tokens with `mail.read` only, the backup with `drive.appfiles` only. One person's service cannot read another person's mail; the owner's
keyring holds no family member's token.

- `gmail-sync` (timer every 5 min): the first run fetches every message of the last `--years` (2) as raw RFC822 through
  the Gmail API (spam and trash included, drafts left for stage 4) and keeps the mailbox `historyId` read before the
  listing; later runs apply only the changes since it (new mail, labels, deletions marked `gone`, nothing removed from
  the archive). An expired `historyId` falls back to a full listing that skips archived messages. A message that fails
  to import is kept aside in `gmail_failed` and retried on every run. Same section 11 and read-guard rules as `sync`.
- `gmail-backfill --before YYYY-MM-DD | --query Q`: older mail on request. `gmail-status`: counters, no content.
- `backup-drive` (nightly): encrypted incremental backup into the person's own Google Drive (scope `drive.file`, folder
  "Freedom mail backup"): a SQLite snapshot plus packs of new blobs, sealed with the person's X25519 public key
  (`seal.py`, AES-256-GCM in 1 MiB chunks). The server holds only the public key and cannot read its own backups.
  `backup-keygen` makes the key pair on the person's device (private key in that device's keyring
  `aiwb/concierge-mail-backup`); `restore-drive <new-dir>` downloads, decrypts and verifies the newest backup there.
- `hub/hubctl.py` (on a PC, over SSH): `deploy` (code + unit templates), `add <slug> --account A --env E
  [--backup-public KEY]`, `connect <slug> --client-credman|--client-json` (installed-app OAuth with PKCE in the person's
  browser through `provider-accounts` with the capabilities `mail.read` + `drive.appfiles`, only the missing ones are asked; the
  refresh token goes straight into the shared host credential and is checked to belong to the named mailbox),
  `migrate <slug>` (re-encrypts a 0.7 `concierge-mail.<slug>.cred` as the shared one), `start|stop <slug>`, `status`,
  `run <slug> -- <mailcli args>`. `deploy` also copies `modules/provider-accounts/home`.

Read only: the Gmail scope is `gmail.readonly`, so nothing can be marked, moved, deleted or sent from here.

## Mail chat (0.13.0)

"💬 Агент" in ✉ opens the person's mail chat: a chat in mode "Почта" (`provides.modes`, rules
`context/mail-mode.md`) with the mail page as its viewer on the left (`ui.panel` `panel`, the same `ui/mail.html`).
The server user op `mail_agent_place` names the newest live chat of the environment that has a mail document
(`mailDoc`), else the project for a new one (Home/Дом/Personal/Личное, else the newest, no family room; never a
project or chat shared with anyone, so mail summaries stay with the person); the page opens
it with the core service `chat.open {projectId, chatId?, viewer: "Почта"}` — without a chat the first question makes
"✉ Почта" there with the mode on. The agent reads mail through `hubctl.py run` (read only) and prepares replies in the
chat or as Gmail drafts with gmail-draft on request; sending, marking and archiving stay the person's clicks in ✉.

0.15.0 (CO Web 0.135.0, permission `chat.post`): "💬 Спросить агента" in an open letter puts one line
"О письме «тема» от отправитель, дата (письмо #id): " into the message box of the mail chat (`chat.open` with `draft`)
or, next to a chat, of that chat (`chat.ask` with `send: false`); the person writes the question and sends it. On an
older core next to a chat the button is not shown (it would send at once). After the update the module is off until
the person switches it on again (new permission).

## Correspondence of chats (0.12.0)

A mail thread can belong to CO chats. The mail is not copied: on the home server the handler keeps the person's links
in the mail store (`chat_links`: account, thread id, chat id, a copy of the chat's title and project id for display).

- **Mail page (✉)**: under the subject of an open thread, the chats it belongs to (a click opens the chat in CO through
  the core service `chat.open`, × takes the thread out) and "🗂 В чат…" (search among the person's own chats: server
  user op `mail_chats {q}` returns ids and titles of live chats of the person's environment, no family room, archive,
  trash or chats an agent started for another chat; never mail). The folder list has a section "Чаты": each chat with
  correspondence is a folder of its threads; rows show the chats of a thread.
- **Handler actions** (sealed, through home-relay): `links {thread}`, `link {thread, chat, title, project}` (again =
  refresh the title; at most 20 chats per thread), `unlink {thread, chat}`, `chats {}`, `chat_threads {chat, before,
  limit}`. Ids are checked (`CHAT-<14 digits>-<4>`, thread of this mailbox), nothing else is stored.
- **Agent of a chat**: `mailcli.py chat-mail --chat CHAT-ID [--thread T] [--limit N]` (through `hubctl.py run <slug>
  -- chat-mail ...` from the person's device): the threads of that chat, or the messages of one of its threads as
  text (no html; codes stay stubs; read-guard wraps the output). A thread not linked to that chat is refused, and
  `hubctl run` of an agent job (`AIWB_CHAT_ID` set) refuses `chat-mail` for any other chat. 0.15.0: `chat-mail --chat
  CHAT-ID --link THREAD --title T [--project P]` - the agent puts the thread the person talks about into its own chat
  (the same link as "🗂 В чат…"; hubctl takes the project from the job folder `projects/<p>/chats/<chat>`);
  a job cannot name the project, and a thread with a read-guard flag or a sign-in code is refused (the person links
  it in ✉); `show` takes a Gmail message id too; `chat-mail --chat CHAT-ID --find "words"` lists Gmail threads of the whole mailbox (ids for `--link`; no bodies). This is a boundary of the
  command, not of the job: the agent of the environment may still search the whole mailbox as before.
- Next (core): the chat's folder part "Correspondence" shows these threads inside CO and the agent gets them as context
  without asking.

## Mail app and the site as postman (0.8.0, stage 2; through home-relay since 0.10.0)

The app ✉ (`ui/mail.html`, a `ui.page` with `app: true`, its own window in CO Desktop) and the tray indicator
(`ui/tray.html`, unread count, empty at 0) read the person's store on the home server through the module **home-relay**
(the site carries only sealed requests and answers; envelope, limits and the stated limit: `modules/home-relay/README.md`):

- **Handler** (`home/relay.py`, `mailcli.py relay-handler`): started by the person's worker `home-relay@<slug>` with
  the mailbox's env file; serves only when the mailbox's `AIWB_ENV` equals the worker's environment (otherwise
  `not_bound`). Read only: `overview`, `list`, `search`, `thread`, `attachment` (up to 4 MB). HTML loses scripts,
  frames, forms, event handlers and `javascript:` links; `cid:` images go inline; remote images stay blocked by the page
  CSP. Sign-in-code stubs show only sender and date. Status for the tray: unread count, last sync, account.
- **Site** (`server/ops.php`): `mail_status` (flat: paired, online, worker key, unread count) and `mail_call` (one
  sealed request) delegate to the home-relay lib with the module name `concierge-mail`.
- `hubctl.py deploy` registers the handler (`/etc/home-relay/modules.d/concierge-mail.json`, write access to
  `/srv/data/mail/<slug>` only); the worker of 0.8-0.9 (`concierge-mail-relay@`) keeps running on a frozen copy of its code until `hubctl.py retire-old-relay <slug> --checked` (after ✉ was checked through the home relay); pairing a person is
  `modules/home-relay/home/hub/relayctl.py pair <slug>`.
- A thread gives its newest 100 messages, a message over 1.5 MB of HTML comes as text (`truncated`).

Server checks: `php tests/server.php` (from the module folder; no database or web server needed).

## AI letter menu (0.18.0)
Right-click a mail row or a message for AI actions; the reader toolbar also has an AI dropdown for touch and keyboard. Prepare draft, Discuss, More context, Summarize, Actions & deadlines, Translate / explain fill the existing chat input only. The person reviews and submits the request. Rows are resolved through a read-only thread call without marking read. Selected text, links, editing fields and Shift+right-click retain the browser menu. Sensitive stubs offer no AI actions; read-guard metadata is redacted and drafting requires explicit consent in chat.

## Home relay policy (0.19.0)
The deploy registers the Mail page operations at the home relay explicitly (`hub/hubctl.py` PAGE_ACTIONS = `relay.READ_ACTIONS` + `compose.ACTIONS`); home-relay 0.2.1+ refuses every other call. These are the person's own operations in this page, including Gmail draft writes, marks, remote images on click and sending with the 10-second Cancel (rule in `modules/home-relay/APPROVALS.md`). No `agentActions`, no `outwardActions`: an agent never writes, marks or sends mail. Deploy order with the new relay worker: `modules/home-relay` deploy, then `calctl deploy`, then `hubctl deploy`.

## Links in the core format (0.20.0, F16a-3)
The home server is the keeper of the person's mail, so the link "chat about thread" stays here (SPEC §3.4a п. 4.2), now also in the storage contract of the core (п. 3.9): table `obj_links` in `mail.sqlite3` (`home/objlinks.py`) with a stable id `lnk_<ULID>`, both ends as `aiwb://` addresses, `type`/`base` `about`, `by`, `rule` `concierge-mail.chat-links`, `state`, `rev`, a deletion mark and `change_seq` (one SQLite writer, `BEGIN IMMEDIATE`: commit order, no skipped row by cursor).
- Addresses: a chat `aiwb://<env>/co/chat/<CHAT-…>`; a thread `aiwb://<env>/concierge-mail/thread/<acct>.<thread>` — a Gmail thread id is unique only inside its mailbox, so `<acct>` = the first 12 hex digits of sha256 of the lower-case account address (no address in clear). `<env>` is `AIWB_ENV` of the mailbox; without it nothing is projected.
- Transition: `chat_links` stays the one source of truth (the page and `chat-mail` read it); `obj_links` is its projection. `link`/`unlink` write both in one transaction; `objlinks.migrate` reconciles again (adds missing links as `module:concierge-mail`, confirmed; marks deleted the links of its rule without a `chat_links` row; links of other rules and accounts untouched) at every start of the relay handler and by `mailcli obj-migrate`. Repeatable.
- Authors: the Mail page links as `person:<env>` (confirmed); an agent's `chat-mail --link` as `agent:<job>` (hubctl adds `--by`, a job cannot pass it), proposed in `obj_links` until the person links the thread themselves. In ✉ and the chat folder it shows as before.
- Reading: handler actions `obj_links {addr, dir, limit}` and `obj_changes {since, limit}` (page operations through home-relay; a deleted link comes as `{id, deleted, seq}` without ends), `mailcli obj-links --addr …` and `mailcli obj-changes --since N` through `hubctl run <slug> --`. The manifest declares `provides.objects.keeper: home-relay`, so the site's `obj_resolve` tells a client that `concierge-mail` addresses are kept on the home server, reached through home-relay.
