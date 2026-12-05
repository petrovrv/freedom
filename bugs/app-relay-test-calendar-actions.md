# app-relay-test: two checks still expect the read-only calendar module

Observed on 2026-12-05 on main e598721 (before and after CO Web 0.168.0). `python co-agent/tests/actions-test.py --test
app-relay-test.php` ends with `2 FAILED`:

- "app_list: calendar actions are the four reads" expects `overview, range, event, upcoming`; the calendar manifest now
  also declares `edit_event, event_change, obj_resolve, obj_get, obj_links, obj_changes`.
- "every agent action is non-outward via home-relay and says read/write" fails for the same new actions (event_change
  is a write proposal).

The code is right, the test is stale since the calendar edit release. Fix: update the expected list and allow the
outward/approval form of event_change in the second check.
