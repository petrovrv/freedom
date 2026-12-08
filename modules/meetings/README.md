# Meetings 0.1.2: C2-7 S2 synthetic cancellation candidate

This is a disconnected, default-off experiment, not a meeting recorder. The only caller is the test harness.
`module.json` registers no actions, UI, services, tools, context, provider permissions or startup jobs. Its local-only
Python package accepts fixed `Frame` enum values; FakeSTT translates those values into fixed synthetic text. There is
no microphone, loopback, browser/CDP, WAV/file/audio importer, real calendar, model, credential or network access.
`Core.live_admission` is read-only and always false. There is no live switch, configuration adapter or test bypass
that enables live admission. Enabling this manifest does not create any functionality in the running workbench.

Run from the repository root:

```
python -B -m unittest discover -s modules/meetings/tests -v
python -B install/freedom_modules.py check modules/meetings
```

The manifest is intentionally **unsigned** in this local candidate: this slice excludes credential access and release
signing. An unsigned inventory is not an approval or a deployable standard module. Independent code review, the
campaign's fresh gate and maintainer signing are still required before any proposed integration. Do not bypass
signature checks. No change to the main SPEC is proposed by this package.

## Admission and invalidation (review clarifications 4.1 and 4.2)

The trusted harness supplies an environment, fake clock, temporary mock store and explicit absolute deadlines; there
are no retention defaults. It sets a fixture roster including the host and every listener. Each person has a separate,
monotonically versioned `Consent` within a replacement epoch, bound to meeting ID, that epoch, roster revision
and membership, notice version, purpose, mode, and both retention deadlines. Only the closed fixture evidence enum is accepted. A model boolean, RSVP, transcript,
Join, silence, blanket host acknowledgement or an old response never grants consent. These fixture responses do not
prove an actual person's response. Unsupported purposes/modes close admission rather than broadening its scope.

Every roster event increments its revision, including leave/return and loss of roster. A scope change invalidates
readiness. Start requires the current random admission generation and all current individual records; repeated Start
for that generation is idempotent. Enqueue, dispatch and completion independently recheck eligibility. One shared
reentrant lock linearizes Start, intake, publication and withdrawal. Withdrawal may follow a publication which
completed before its boundary; it then restricts/deletes that content. No publication can occur after its boundary.

Pause, disable, restart, unknown/new roster, host departure, scope change, adapter exception and buffer overflow close
input, rotate the generation, clear pending frames, request cancellation of fake jobs and invalidate current consent records.
Fake readiness is not automatically restored when a fault disappears. Restart is off with unknown roster. A new Core
on the same MockStore claims a fresh lease and closes the old fake worker, so delayed old callbacks cannot publish.
That lease also supplies a fresh consent replacement epoch. An old individual response cannot become valid again
when roster revisions/version counters restart, even after departure/return and repeated replacements. The meeting
and occurrence IDs remain stable: artifacts, restrictions and deletion history stay attached. Fresh responses bound
to the new epoch allow an explicit Start only if the meeting has not been revoked and all other gates pass.
A new process is simulated, not launched; operating-system crash recovery remains untested. FakeCapture holds at most
four slots across queued frames, in-flight frames and cancellation tickets, not an actual audio buffer. FakeSTT
is explicitly stepped, not a background worker. A stale completion is discarded, never displayed, saved or used to
resume processing. The fake worker belongs to the store, so replacement cannot reset this resource budget.

Withdrawal is terminal for this meeting fixture. Attribution is deliberately unreliable, so it restricts and deletes
**all** meeting artifacts and derivatives. Cleanup, access restriction and deletion remain available when capture is
disabled, consent withdrawn or processing failed; these operations cannot invoke STT or create content. Current
consent history is retained only inside the private harness for non-deletion state changes and cleared by deletion.
History is not an outward status or a production consent journal.

Withdrawal eligibility is separate from the current admission roster. The mock store remembers the enum persons
from each validated roster, keyed by environment and stable meeting ID. A previously present person may withdraw
after departure, lost roster, disable/restart or replacement, including before giving consent. An unrelated person,
another occurrence, a foreign/shared context or an obsolete Core lease cannot use that eligibility. This neither
grants admission nor carries consent into the new epoch. Generic delete keeps its existing context-only behavior.
The eligibility set survives deletion for idempotent retries, including failed journal/purge cleanup; it contains
only fixture enum identities, is never copied into artifact backups or outward outputs, and clears at store close.
This is disposable in-process test bookkeeping, not a live roster retention default or authentication mechanism.

## Bounded asynchronous fake-STT handshake (S2)

The harness schedules terminal events explicitly in any order: `complete(ctx, ticket)`, `fail(ctx, ticket)` or
`ack_cancel(ctx, ticket)`. There is no executor, sleep, real provider, error payload or user-supplied result text.
Only successful completion of a currently pending ticket in the current admission generation can publish fixed
fixture text. A current failure closes admission, clears queued frames, cancels sibling jobs and invalidates consent.
Duplicate/unknown terminal events do nothing. Late success/failure of a cancelled job only releases its slot; it
cannot publish, close newer work, restore consent or resume capture. Expiry observed at completion/failure closes
all sibling work before consuming the terminal event. Accepted prior artifacts retain the existing TTL rules.

Cancellation immediately drops frame references and retains only a random-generation/serial ticket until explicit
acknowledgement or a late terminal event. Repeated cancellation is idempotent. Ack on an active job is refused.
The four-slot bound includes cancellation tickets, and is checked both at intake and inside the fake worker.
Overflow closes input and clears queued frames, without forgetting unacknowledged cancellation. There is no
timeout that pretends a worker has stopped. A missing ack can consume capacity for the entire disposable store
lifetime; after fresh consent and explicit Start, new work may use remaining free slots. Full recovery needs a
terminal event, fresh consent and explicit Start if overflow closed admission. Ack alone never restarts anything.

One store owns one fake worker across Core replacements. Only the current authorized Core may deliver terminal
events, including events for obsolete tickets; an obsolete Core cannot mutate even the cancellation budget.
Replacement drops old frame references and changes the lease/consent epoch but retains outstanding tickets.
Store close disposes the fake worker bookkeeping. This is safe only because no real execution exists; it is not
evidence of native worker termination or a real-runtime resource reclamation mechanism. The pending-work bound
does not bound existing S1 artifact/history/backup storage over an arbitrarily long fixture lifetime.

Eight S2 regression tests cover full capacity after cancellation and twelve replacements, reversed success order,
duplicate events, current/late failure, withdrawal plus restore, foreign/shared/unknown events, expiry siblings and
mixed queue/worker capacity. All 31 existing S1 regressions remain unchanged. Before implementation, the new suite
had three behavioral failures and five missing-interface errors; all 39 pass after implementation.

## Storage, expiry and outputs (review clarification 4.4)

MockStore creates its own OS temporary directory, a disposable SQLite WAL database, a mock search projection and a RAM
cache. It never accepts a caller-selected storage path. All text is from the fixed fixture vocabulary. Transcript and
synthetic draft minutes receive their own disclosed absolute deadlines; deriving minutes does not restart a clock.
Transcript expiry can leave minutes only until the separately specified minutes deadline. Reads exclude expired or
deleted artifacts immediately; explicit cleanup removes the rows and projections, clears cache, checkpoints/truncates
WAL and vacuums the disposable database. Expiry cleanup also cancels pending work. There is no fragment restoration
route: an unavailable source remains unavailable. There are no independent file caches or audio temporary files.

A minimal deletion journal stores random meeting/artifact IDs, never titles, roster or text. Revocation commits a
restriction before physical purge; a RAM restriction also protects the simulated journal-write failure until retry.
Cleanup retries at most three times per explicit call. Failure closes processing, blocks Start and reads, and blocks
restore. Successful cleanup does not restart capture. Deletion remains terminal even after cleanup succeeds.

Backups are explicit in-memory snapshots of synthetic artifact rows. Restore always uses the **current** journal and
clock, never overwrites the journal with the old snapshot, and filters revoked/deleted/expired rows before exposure.
The journal is kept for the disposable store lifetime, at least as long as every simulated backup. Closing the store
removes its temporary directory, RAM backups and buffers. This is not a permanent-retention policy: a live journal's
basis/deadline is OPEN and must cover the last restorable backup. The proposed live 30/90-day or 24-hour values are
not configuration defaults here. Arbitrarily changing fixture deadlines never extends already-created artifacts.

`Context` checks environment and rejects shared chats on every harness operation, including cleanup and consent.
The fixtures use only neutral environments. Context objects are **not authenticated identities**; arbitrary code in
the test process can access private fields. This is no replacement for home-relay authentication, OS ACLs, encryption,
per-read keeper checks or process isolation. One MockStore has one active Core lease; it is not a multi-meeting DB.

The only outward representation is one of `synthetic-closed`, `synthetic-running`, `synthetic-cleanup-blocked`.
No content actions are registered. Harness reads/bindings are private test APIs, never cloud-agent routes. Status,
logs and caught exceptions contain no meeting ID, participant, title, URL, transcript, abstract or relation. There is
no card, external index, telemetry, push or cloud prompt path. Sealed home-relay transport alone would not prevent a
cloud endpoint from logging decrypted material; therefore no such integration is implemented. Synthetic prompt
injection is stored as inert fixture text; it cannot change consent, ACL, recipients, deadlines or execute an action.
The fake minutes are a constant marked draft, not an analysis or a real summary.

## Calendar fixture contract (review clarification 4.3)

The fake adapter follows the read-side shape checked in `calendar/home/calobjects.py` (`locator`), `calstore.py`
(`parse_ref`) and `calwrite.py` (`editable`). A calendar.event address represents a series. A separate local occurrence
selector uses **originalStartTime**, also when the occurrence is moved; all-day selectors remain dates. Parsing a ref
is insufficient: the adapter requires exactly one current, visible, uncancelled fixture with the matching revision and
original selector. A series without a selected occurrence is not an instance. An ordinary event has no selector.

The adapter assigns distinct random meeting IDs for distinct occurrences, even with an identical call URL, and stable
identity for a moved occurrence. Core can bind to the resulting fixture Link; consents never transfer to a different
occurrence. Invalid/stale/cancelled/inaccessible links fail validation. An explicit `check_calendar` closes pending
work on failure and blocks Start until a successful check; recovery cannot resume capture. Previously recorded
consent history is not rewritten by a calendar event. This harness check is **not** real-time calendar observation.

A future meeting keeper must store the series address and validated selector itself. Existing `calendar.obj_link`
accepts its existing source types; S1 does not extend it or invent an occurrence aiwb address. Reverse links, chat
folder presentation, object cards and both-end visibility checks need a separate adapter. Their absence means no
integration. A future calendar write still needs the complete current snapshot/etag, explicit instance/series and
send_updates choice, and its normal human proposal flow; this read-only fake implements no calendar writes.

## Documentation acceptance and live blockers (review clarification 4.5)

Source decisions: C2-7 draft v2 plus the independent Codex review dated 2026-12-08, especially sections 4 and 5.
That review ACCEPTS documentation and synthetic development only. It replaces the draft's residual pending Opus
review language; it is not a code gate, legal certification, live acceptance or permission to record a real meeting.
This package incorporates all section 4 clarifications without editing the draft or main SPEC.

The source review corrects the Meet service list: the public result on 2026-12-08 contained general ToS, Generative AI
policy and AUP. The previously read separate summary does not replace applicable terms; Belgian country version
remains OPEN. This implementation did not perform a new legal/platform web review.

A live processing passport must explicitly classify personal, job-search, professional cooperation and commercial
purposes; a personal account or a home server does not decide the household exception or controller role. Mentioned
third parties require separate analysis, including GDPR art.14 and its exceptions where applicable. Participant
consent is not those third parties' consent. This is not a claim that art.124 universally requires consent from every
person mentioned. Applicable art.124/125/342/344 coordination, foreign participants, subsequent use, the selected
account/organizer/client/region and exact capture method remain OPEN. Consent and local storage do not settle them.

Screening must address all applicable APD categories, especially systematic communications processing, and relevant
risk criteria. A full DPIA is needed where required; high residual risk requires the applicable regulatory process.
A precautionary draft DPIA is not a universal obligation to buy legal advice. No specialist, platform subscription,
model or paid API was ordered. Source review acceptance is not evidence that these live prerequisites are met.

## Rework regression evidence

The 24 original tests plus seven replacement/withdrawal tests pass locally. Before the fix, all seven new tests
failed at the expected replay or withdrawal assertion (nine failures including cleanup-history subcases). They
assert required behavior, unlike review probes that intentionally assert the old defective results. Coverage
includes three same-occurrence replacements, departure/return, fresh responses, old callbacks, departed guest
and unknown-roster host withdrawal, unrelated/foreign/shared rejection, separate occurrences, all unattributed
artifact/projection/cache removal and journal-filtered backup restore. Revoked, failed-purge and real SQLite
journal-trigger failure histories remain terminal across replacement and permit deletion retry.

## Limits and next gates

These tests prove only behavior of the closed fixture interfaces and the selected thread interleavings. They do not
prove actual roster completeness, identity/voluntariness, stopping **before a new person's speech**, call-only audio
isolation, cancellation of a native STT worker, physical disk/SSD erasure, encrypted backups, crash-safe tombstone
recovery, OS access control, distributed concurrency or cloud-log isolation. Python clearing is not secure memory
zeroization. Real calendar contracts may change. There is no live retention policy or live legal approval.

Next: independently review this exact candidate and its tests; run the campaign's fresh gate; resolve unsigned-module
packaging through the normal maintainer path if integration is proposed. No real runtime is selected by S2.
Any later offline STT runtime/model/license selection and resource/quality evaluation needs its own scope. Native capture, real roster
observation, UI, homehub/keeper/storage, chat/calendar links and authentication require separate design and testing.
No auto-install, activation, merge, push or deployment is part of this candidate. Any future live trial additionally requires the
processing passport, legal/platform prerequisites, accepted retention and mode, explicit trial decision and each
participant's own consent. If stopping before unknown speech cannot be demonstrated, automatic capture remains
unavailable; retain a manual workflow without cloud fallback.
