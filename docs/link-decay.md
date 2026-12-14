# Proposed-link decay (F16c.4)

Schema 32 adds retention metadata and journals; it does not replace the links table.
`p0` defaults to 0.55 for new automatic proposals. `stability` starts at 7 days
(14 for confidence at least 0.8), is monotone, and is capped at 365 days.
`last_event_at` is changed by accepted events, never by reads or a decay sweep.

`R = (1 + 19/81 * elapsed_days / stability)^(-0.5)` and `w = p0 * R`.
An accepted human follow uses gain 1.5; an independent catalog/secretary message
uses gain 0.8. Stability is multiplied by `1 + gain * exp(2 * (1-R))`.
Each kind is accepted at most once per UTC day. Message evidence is deduplicated
by message identity, including across edits, fragments, and days. Agent use has
no event. Confirmation is permanent, rejection has weight zero. A human rejection
is never reopened by later evidence from the same rule; only decay tombstones
may return with new evidence.

Normal reads hide proposed links below 0.3 and links suppressed by the nightly
budget. `obj_links` and user `obj_about` accept `showHidden: true`; permissions
are checked identically in both modes. The properties Links section exposes this
switch and uses the existing Yes/No operations. Explicit chip navigation sends
`obj_link_use`; explicit object opens send `obj_link_open`. Prefetch and job reads
do neither. Agent endpoints cannot call these user operations.

`watch-cron.php` calls the existing `co_obj_links_fade` entry. Between 00:00 and
07:00 UTC, the first successful daily transaction recalculates weights and admits
the highest-weight proposals greedily, at most 15 at each endpoint within an
environment. A hidden proposed link with no human follows can become a deletion
tombstone after 365 continuous hidden days. The pair, rule, and evidence remain;
the catalog's ordinary edited-message revival does not revive decay tombstones.
The daily throttle is committed with the sweep, so a failed run can be retried.

Legacy weights are mapped to `p0 = max(0.55, min(1,w))`, S0 and the previous
`w_utc` event clock. Previous human use cannot be inferred reliably after linear
decay, so migrated rows carry `legacy_usage_unknown=1`: they hide normally but
are protected from automatic deletion. New writers initialize retention metadata
immediately and do not receive that flag on a later deployment. Re-running the
migration preserves event clocks, stability, evidence and review counters.

`obj_link_review` is a session-authenticated, pull-only weekly digest API. It
selects at most ten visible proposals whose endpoint the person explicitly opened
in the preceding 30 days, preferring confidence close to 0.5. Refreshes in the same
UTC week do not count as another appearance. A second appearance requires both
30 elapsed days and new evidence; no proposal appears more than twice. No push
is sent. A dedicated weekly digest screen is a follow-up; ordinary object link
browsing and its Yes/No buttons are independent of digest appearance counts.

Files and web distribute the same Python numerical port. Their SQLite migration
is additive; reads compute current weights and filter before pagination. Their
first keeper initialization during a UTC night runs the daily budget/deletion
transaction. The page-only `link_follow` operation is registered in the deployment
policy and module manifest, and the proposed-link list's Open object button calls
it. Catalog binding can reinforce an existing file/page-to-chat link with a new
message from that chat. Ordinary agent/CLI observations do not claim human follows.
Both deployment archives include `link_decay.py`. Calendar and mail have no weight
column in their link contracts and are unchanged.

Deploy schema 32 before updated PHP. Deploy the files/web code and updated relay
page-action registration together, and build/publish CO Web separately. This
candidate branch performs no deployment, merge or push.

Gate follow-up: SQLite tombstones carry additive `decay_deleted` and
`decay_deleted_at` columns. Only a distinct later message, supplied by the same
catalog rule, can revive them; source-message replay, older observations, human
rejections and ordinary deletions stay suppressed. Existing deleted rows default
to a non-decay deletion and are not revived. The catalog passes the actual message
source and rule; later messages also support earlier message/target proposals in
the same chat. PHP uses message creation time; home keepers use the validated
observation time and require an advancing message sequence for message sources.
