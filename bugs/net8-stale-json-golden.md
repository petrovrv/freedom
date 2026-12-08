# Net8 JSON fixture stale after sample and record changes

Confirmed at 531eaf6; candidate fix pending independent review.

Both target harnesses fail 26 checks: 107 stored rows vs 129 produced rows,
two config rows, JobResult, and 22 positional comparisons displaced by Agy samples.
The official make-json-golden.cmd (real Framework System.Web.Extensions serializer)
confirms all changes. The two config rows reflect the Gemini profile and allowed-agent
changes (27c25c7, 5f3be2e, 40a1ed6); JobResult gains nullable pushLeftToServer (3754073).
The 22 new rows come from existing agy-error/resume/retry/success/tools samples.
All 104 remaining old cases are byte-for-byte unchanged when matched by case name.

Repair: retain the Framework-generated fixture; no parser, config or sample edits.
Regression: isolated normal entrypoint on both net8 targets with old fixture gives
108 golden checks / 26 failures, with corrected fixture 130 / 0. Existing member-order
canonicalization is unchanged (one current case); assertions are not relaxed.
