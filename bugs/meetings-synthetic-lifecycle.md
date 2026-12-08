# Meetings S1: lifecycle gaps found and corrected before candidate commit

Status: FIXED in the unmerged meetings 0.1.0 synthetic candidate; independent review pending. These findings concern
only the new synthetic code during development, not an observed production incident.

1. Replacement Core invalidated the old lease but left the old fake queue/STT input allocated. Fix: the store closes
   the previous worker under its shared lock before granting a lease. Regression:
   `test_new_process_lease_rejects_delayed_old_callbacks` checks both cancellation and publication rejection.
2. TTL cleanup removed expired artifacts but did not cancel pending fake jobs. Fix: expiry cleanup closes admission
   before purge. Regression: `test_expiry_cancels_pending_and_scope_rejects_live_mode_or_purpose`.
3. A journal-write exception could leave a deletion intent represented only by a closed Core; retry had no explicit
   restriction to persist. Fix: retain the mock restriction before the write, reassert terminal deletion on cleanup,
   hide deleted reads, and flush restrictions before purge. Regression:
   `test_failed_journal_write_remains_restricted_until_retry`. Durable recovery after OS crash is NOT proven by this
   RAM-backed fault simulation and remains a later storage requirement.

## Independent review rework (0.1.1 candidate)

P2-1: stable-occurrence replacement reset roster/version freshness and accepted genuine old consent after
departure/return. FIXED locally by binding consent to the new lease epoch while retaining the occurrence meeting
ID and all deletion history. Regression: `test_same_occurrence_replacements_reject_all_old_responses_and_callbacks`;
also checked across revoked, failed-purge and failed-journal histories.

P2-2: departure/lost roster prevented withdrawal of retained material. FIXED locally by retaining minimal
environment/meeting participation eligibility separately from admission. Regressions in `test_rework.py` cover
departed guest, unknown-roster host, repeated replacement, unrelated/foreign/shared rejection, no cross-occurrence
eligibility, closed intake/late callbacks, both artifact types and backup non-resurrection.

Before implementation changes, seven new tests failed with nine expected assertion failures; afterward all 31
tests passed. Both fixes await fresh independent acceptance. No additional confirmed defects found in this rework.

Related integration gate, not a production bug: this local candidate has an unsigned inventory because signing
requires credentials excluded from S1. The standard-module signature gate must remain blocking until normal signing.

## S2: expired completion leaves siblings pending (0.1.2 candidate)

Status: FIXED locally; fresh independent review pending. Synthetic-only, no production incident.
On the accepted S1 source, dispatch two frames, advance the fake clock to the transcript deadline, then complete
one ticket. Publication is correctly refused, but status remains synthetic-running and the other frame stays in
FakeSTT.pending until another closing operation. The S2 regression
`test_expiry_completion_cancels_siblings_without_publication` fails before the change at the closed-status
assertion. Completion/failure now observes expired readiness and closes all work before consuming the event.
The regression passes, confirms pending frames cleared and explicitly acknowledges the sibling cancellation.

S1's synchronous cancellation had no acknowledgement debt; the new async budget tests expose that missing S2
capability, not a claim that the accepted synchronous fake launched unbounded real workers. S2 retains at most
four outstanding slots across cancellation/replacement and has no real execution resources.
