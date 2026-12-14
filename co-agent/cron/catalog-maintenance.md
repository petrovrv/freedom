# Catalog maintenance

Run locally on the site as its operator, with the installed cron boot configuration.
This command never calls a model or changes catalog scheduling/settings.

```sh
# Inspect all pages (JSONL, one report per page). No writes by default.
php ~/co-agent/cron/catalog-maintenance.php --env=example --mode=reaudit --all

# Reject one reviewed evidence ID; omit --apply to preview.
php ~/co-agent/cron/catalog-maintenance.php --env=example --mode=reject --id=64_lowercase_hex --by=operator --reason=false_positive --apply

# Apply the same validation to all currently accessible evidence.
php ~/co-agent/cron/catalog-maintenance.php --env=example --mode=reaudit --all --by=operator --reason=extractor_reaudit --apply
```

`--by` (1–80 letters/digits or `._:@-`) and `--reason` (1–120 lowercase
letters/digits or `._:-`) are required on apply. Use an attribution and a reason
code, not private text. Every first rejection stores an immutable receipt in
`kv`, scope `env/<environment>`, name `catalog-reject/<evidence-id>`, with state,
evidence/candidate/event/revision IDs, actor, reason and UTC timestamp. Repeating
the command returns `changed: 0` and preserves the original receipt.

Evidence and candidate rows remain in place. Normal catalog reads and pilot
counters/sample omit rejected evidence. A candidate disappears from the visible
register only when none of its evidence remains visible. Upsert/replay cannot
revive the rejected ID; a genuinely new message revision has a different ID.
Receipts contain no source text and survive normal evidence garbage collection.
Existing source deletion/forget semantics still apply to evidence rows themselves.
No schema migration is required.

Reaudit runs the acceptance audit's normalized sanitized quote/name/secret checks.
For `source=code` it additionally reruns the current extractor on the original
fragment grid and checks position, kind and normalized key. Model candidates are
not re-extracted by code or sent to a model. Hidden, inaccessible, stale, rejected
and edited-revision evidence is skipped, never rejected merely for being hidden.
Reports contain IDs and reason codes, never quotes or source fragments.

One page is at most 200 evidence rows by default (`--limit=1..1000`). `next` is a
stable evidence ID for `--after`; `--all` traverses pages and prints JSONL. Each
page takes the cron advisory lock and the object writer lock/transaction. An
apply is atomic per page, not across the whole traversal. On `busy`, resume from
the last completed page or repeat the command; rejection is idempotent. Explicit
`reject` can also handle already stale/hidden evidence by its exact ID.
