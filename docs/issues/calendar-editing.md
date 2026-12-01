# Calendar cannot manage events

Confirmed: calendar 0.2.2 only exposes reads. The page has no editor; Google.capabilities reports write=false; calendar tokens request calendar.read; context explicitly prohibits changes. Reproduction: open Calendar and any event; only the Google link is available. This is an unfinished feature, not a Google failure. Temporary workaround: edit in Google Calendar.

Requested: create, edit, reschedule, delete, recurring instances/series, RSVP and notification choice, from the app and through agent proposals. Provider permissions and OAuth consent remain authoritative.

Implementation in calendar 0.3.0: conditional Google writes, app editor and outward agent proposals. Found during review: garbled cache-warning text, stale capability flags and stale documentation; corrected. Backend and browser checks use synthetic events only. Production rollout and Google write consent are separate steps.
