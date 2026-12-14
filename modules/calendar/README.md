# calendar — the person's calendar app (📅)

The person looks at this calendar, not at Google Calendar: Google is only the transport. A copy of the calendars lives on
the home server, one store per person; the page reaches it through the module `home-relay` (the site carries only
end-to-end encrypted requests and answers). Design: `docs/SPEC-calendar.md`.

**0.3 supports event management**: create, edit/reschedule, delete, RSVP and transfer between writable calendars.
The editor supports individual recurring occurrences or the whole series, with explicit notification choices.
Page writes follow a cancellable 10-second delay; agent `event_change` stages an outward proposal for the person to Run.
Existing events use a fresh complete Google snapshot and conditional writes; stale changes are refused.
Sync reads event content; optional F16e private-metadata write-back separately requires `calendar.write` consent.

```
Google Calendar API -> calcli.py sync (timer calendar-sync@SLUG, user aiwb-SLUG, token narrowed to calendar.read)
                    -> /srv/data/calendar/SLUG/calendar.db (provider copy + own layer)
page 📅 / tray -> cal_status, cal_call (server/ops.php) -> home-relay -> home-relay@SLUG -> calcli.py relay-handler
```

- **Provider layer** (`home/providers/`): one interface (`calendars`, `sync`, `capabilities`), Google now; Graph and ICS
  later. Sync without a time window (the sync token needs that), `singleEvents=false`, `showDeleted=true`; `410 Gone`
  rebuilds only the provider copy (deleted rows stay as `cancelled`, the own layer is untouched).
- **Series** are kept as rule + exceptions and expanded per view in the series' time zone (wall time kept over DST);
  `EXDATE`/`RDATE` with `TZID`, `UNTIL` as a date or local time are accepted.
- **External text** (title, place, description, attendee names) passes read-guard when stored (`tainted`); the page shows
  it only as text, links only `https:`/`mailto:` on a click.
- **Status through the site** is flat and holds no titles: `next_start`, `next_end`, `conflicts`, `synced`, `auth`,
  `account`, `bound`. Titles go only inside sealed answers.
- **Binding**: the handler answers only when `AIWB_ENV` of `/etc/calendar/SLUG.env` equals the worker's environment
  (`HOME_RELAY_ENV`), otherwise `not_bound`.

## On the home server

`python home/hub/calctl.py [--host H --user U --key K] ...`

1. `deploy` — code to `/opt/calendar` (+ provider-accounts, read-guard), units `calendar-sync@.service/.timer`, the
   handler registered with `home-relay`.
2. `add SLUG --account A --env E` — the person's data folder and env file.
3. `connect SLUG --write ...` — the person adds `calendar.read` and `calendar.write` to their shared Google sign-in (module `provider-accounts`;
   one consent screen for everything granted so far plus the calendar).
4. `start SLUG` — sync every 5 minutes; `sync SLUG` — one run now; `status [SLUG]`.

The person's `home-relay@SLUG` worker must be paired (`relayctl.py pair SLUG`).

Checks: `python -m pytest home` and `php tests/server.php` (PHP 8.2+, from the module folder).

**Event card (0.2.0, CO Web 0.138.0, `ui.messageCard` `event`)**: an agent that reads an event with `range` / `upcoming` /
`event` gets a `ref` per item (22 characters of the key's hash, `_` and the compact occurrence for a series; letters, digits,
`_-` only) and writes `[[card calendar/event id=<ref>]]`. The card (`ui/card.*`) calls `event {ref}` through home-relay (the
action `event` takes `key` or `ref`; by `ref` it also returns the instance's own times and the meetings it collides with)
and shows time in the person's time zone, place, attendees, their own answer, conflicts and «Открыть в Google Calendar».
The message card displays only. Use the Calendar app editor or an agent outward proposal to change the event.
Write scope is `calendar.events`, requested through provider-accounts capability `calendar.write`.
Checks: `node tests/card-event.mjs` (Playwright).

## Calendar object keeper (0.4.0, F16)

`calendar.event` is a private home object. `provides.objects.keeper = home-relay`
lets the generic site resolver route it; no calendar-specific code or content is
added to the site. Its address is `aiwb://<env>/calendar/event/<random ID>`.

The 128-bit random ID is persisted in additive SQLite tables in calendar.db,
keyed internally by provider/account/calendar/master-event ID. It survives sync,
renaming, rescheduling and ordinary full resync. IDs are not hashes of a title,
email, UID or time. Back up these tables with calendar.db; rebuilding the database
from Google alone cannot restore object IDs or local links. Calendar transfers
that change the provider locator are separate objects; no speculative merge.

A recurring meeting has **one object for the series**. All generated occurrences
and exceptions resolve to its master, including moved exceptions. The card has
`series: true`; its time is the master's start/end, not a promise of the next
occurrence. This avoids an unbounded collection and preserves links when one
occurrence moves. Existing occurrence message-card refs remain unchanged. An
exception without a synced master cannot resolve yet. Occurrence-specific links
are deliberately not represented by this series-level object model.

Agent reads (all sealed home-relay, non-outward):

- `obj_resolve {key|ref}`: resolve a local event/occurrence to its object card.
- `obj_get {addr}`: `kind: calendar.event`, level 4, title, time, series flag, rev.
- `obj_links {addr,dir?,live?,limit?,before?}`: outgoing/incoming links, opaque
  pagination cursor. Chat queries also include links of that chat's messages.
- `obj_changes {since?,limit?}`: monotonic invalidation cursor for objects and
  links, including bare deletion/revocation markers. Entries contain the current
  authorized projection, not historical private payloads. Changes coalesce
  between reads; this is an index feed, not a Google activity audit.

The projection is reconciled under BEGIN IMMEDIATE before every object request.
Only this account's non-gone calendars with owner/writer/reader access qualify.
Free/busy-only or removed calendars and cancelled events return not_found and
invalidate links. No descriptions, attendees, URLs, UID or provider locators leave
this keeper in object cards. Event titles remain plain untrusted data and cards
always carry tainted/untrusted flags. The database pins the environment/account
binding; changing it requires an explicit migration, never silent reassignment.
The relay rejects mismatched AIWB_ENV/HOME_RELAY_ENV before opening object state.

Person-only page protocol: `obj_link {addr,source,expectRev,state?}`. `source` is
an exact canonical private chat/message or mail-thread address in this environment;
mail must belong to the same account. The selected event must be readable. Chat
links are `calendar.about` / about; invitation threads are
`calendar.invitation` / scheduled-for. Links are stored only in calendar.db, have
stable lnk IDs, by person:<env>, a revision, state and deletion marker. Creation
requires expectRev 0, updates require the current revision; state can be confirmed,
rejected or deleted. Rejected links are excluded by live queries and never
re-proposed automatically. There is no agent link mutation action. This release
provides the page protocol, not a new link-selection UI or automatic ICS import.
It does not read a mail database, infer invitations from event text or treat a
string in an event description as an instruction to create a link.

The surrounding transport provides own-environment access, denies private app
calls in restricted jobs and separates page handlers from agent handlers. Stored
source addresses are references selected by that person, not grants to fetch a
chat/mail body; clients must resolve each neighbor under current source rights.
No cross-environment links or sharing levels are implemented here.

The candidate toolbox extension also asks all authorized keepers when obj_about
starts at a private address (including legacy mail with obj_links but no obj_get).
It hydrates neighbors through their own resolver and follows at most ten neighbors
at depth two. All aggregation stays with the client, not the site.

Validation: `python -B -m pytest modules/calendar/home -q -p no:cacheprovider`;
PHP resolver/objstore/type tests use co-agent/tests/actions-test.py and throwaway
MariaDB. test_calendar_federation.py exercises one real obj_about with a real
calendar keeper and synthetic mail/files/site transports, without network.

Deployment, separately after review: back up calendar.db; install the signed
calendar module on the site; deploy calendar code with calctl so page/agent action
allowlists are re-registered; deliver the toolbox candidate to the tool library
and its deployed/exported copies. No provider re-consent or production event
write is needed for these object operations. Existing outward event-change
approval behavior remains in place.


### C2-6 review fixes (0.4.1)

Cancellation is a permanent stone, not a recycle bin: its old address remains
unresolvable and is never issued again. A confirmed reimport retires the old
locator and gets a new random ID, without the old links. This implements SPEC
3.4a 9a.9; no automatic same-as link is inferred. Permission loss instead uses
an unavailable marker: the card and link feed are closed immediately after sync,
but a successful event reconciliation can reopen this same live object. Network
errors do not revoke access. After account denial every calendar stays blocked
until its own successful event sync; calendarList success alone is insufficient.

obj_link requires a fresh source check, outside user args. The home relay worker
checks a core chat/message through its authenticated worker endpoint as that
environment (never installation admin), and mail through the bound local mail
handler, including account hash and a nonempty existing thread. Only the core
source address goes to the site, never a calendar/mail address, edge or content.
The worker strips supplied proof and passes its own exact env/address assertion
over the handler pipe. Missing/hidden sources and failed checks return not_found.
An old worker cannot create links with the new calendar handler: it fails closed.
Deploy the matching home-relay 0.2.8 and core module route with calendar 0.4.1.

Federated neighbors require an allowed level 1-4 card; not_found removes the
edge and its addresses before pagination and depth two. Transport failures omit
the edge with neighbor_unavailable. Only the explicitly reachable legacy mail
route without obj_get is retained; generic failed resolution is never legacy.
Second-hop edges are checked too, and only full cards are expanded.

Token refresh HTTP 429/5xx is a transient provider-accounts 0.1.6 error,
not a revoked credential; ship that account helper with the calendar code.

Object link reads recheck exact source permissions through the worker on every request. Hidden sources return not_found; link-feed invalidations contain only opaque link IDs and revisions. The worker-only _obj_sources inventory stays on the home machine and is never a page/app action. Visibility transitions are recorded locally before feed pagination. Source checks and SQLite reads are not a distributed transaction.
# F16e private metadata (0.6.0)

The home keeper imports `extendedProperties.private.aiwb-*` during sync by default.
Only validated addresses in this environment/local installation and link types are accepted.
Imported links are `by: module:calendar`, `state: proposed`; existing decisions are never overwritten.
An external address never rebinds an event's ID: a copied address proposes `copy-of`.
Source permissions are checked again when links are served. Foreign/invalid addresses are dropped.

Write-back is **off by default**. Configure the person's existing local store:

```
python calcli.py --root DIR metadata-settings --write-back on --import-links on
```

This setting is keeper-local; no agent relay action enables it. A normal sync writes only
`aiwb-addr` and `aiwb-links`; event changes still use `event_change` and Run. The provider
credential must include `calendar.write` for the same account. Missing consent yields
`metadata: reconnect_required` in status while calendar reads continue. Reconnect in
provider-accounts, then run the ordinary timer again. `--write-back off` disables writes immediately.

The text-free v1 link envelope is `{v:1,links:[[addr,type,"in"|"out"]],truncated:false}`.
Each value is at most 1024 ASCII bytes; links are deduplicated and truncated by descending
weight (confirmed 1, proposed .5 where the keeper has no stored weight). No names, titles,
event text, actors or rights are exported. PATCH includes only our two private keys and
`If-Match`; each definite 412 rereads the event and ACL and recalculates, up to three attempts.
Unknown write outcomes are never retried. Reader calendars and events without organizer/self
or guestsCanModify permission are skipped. Current property capacity is checked; provider-wide
limits across other copies can still cause a safe metadata_failed status.

External cancellation/full-sync absence creates a permanent title-only tombstone (born/died/reason),
deletes only its own ordinary outgoing links and never reuses the address. Incoming links remain
and resolve to the old tombstone even after the event is reimported with a new address. It is returned only while the same
account still has access to that calendar. Access revocation returns not_found, not a title.
Deleting our own card does not delete or alter the external event.

Shared pure library: `install/aiwb_external.py`; byte-identical deployment copy in `home/`.
Future Contacts needs its own keeper, provider-accounts contacts scope/identity binding, source
permission checks, clientData adapter and sync/deletion cursor. Reuse codec/client_data helpers
and conditional retries. People updateContact replaces clientData: preserve unrelated entries,
pass CONTACT source etag in metadata.sources, and map HTTP 400 failedPrecondition to Conflict
(not Calendar's HTTP 412). No contacts module or live Contacts access is added here.

References: [Calendar limits](https://developers.google.com/workspace/calendar/api/guides/extended-properties),
[People concurrency](https://developers.google.com/people/api/rest/v1/people/updateContact).
Synthetic checks: `python -m pytest modules/calendar/home -q` from the repository root.

F16e direction fix: private metadata preserves both in/out links for the same address/type.
The keeper transactionally upgrades old link uniqueness to include direction, preserving rows
and extra columns; reopening the database repeats safely. No manual database migration is needed.
