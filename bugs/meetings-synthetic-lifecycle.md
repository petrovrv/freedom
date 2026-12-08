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

Related integration gate, not a production bug: this local candidate has an unsigned inventory because signing
requires credentials excluded from S1. The standard-module signature gate must remain blocking until normal signing.
