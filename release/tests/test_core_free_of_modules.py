# SPDX-License-Identifier: AGPL-3.0-or-later
# Freedom F10 rule (SPEC §3.6 principle 1): the core knows no module. For every module in modules/ its id, the ops,
# uploads and routes of its server part and its table prefix m_<id>_ must not appear in the code of the core. Not core:
# modules/, tests, docs and Markdown (changelogs keep history), the release and installer folders, and the tool library
# (tools are named by modules, not the other way round). Files listed for a module id in moduleIdAllow of
# release/freedom-export.json (each with its reason there, e.g. legacy wire tokens equal to a module id) are excused.
import fnmatch
import json
import pathlib
import re
import subprocess
import unittest

REPO = pathlib.Path(__file__).resolve().parents[2]
NOT_CORE = re.compile(r"^(modules/|tools/|docs/|release/|install/|lab/|.*/tests?/|.*\.selftest\.ts$|.*\.md$|.*/CHANGELOG|.*\.json$)")
CODE = re.compile(r"\.(php|ts|tsx|js|mjs|cs|py|ps1|sh|sql|css|html)$")
# platform words equal to a module id: the HTML <canvas> element and drawing on it
DOM_IDIOMS = re.compile(r"createElement\(\s*['\"]canvas['\"]\s*\)|HTMLCanvasElement|OffscreenCanvas|<canvas|CanvasRenderingContext2D")


def module_terms() -> dict:
    """module id -> terms the core must not contain."""
    out = {}
    for mj in sorted((REPO / "modules").glob("*/module.json")):
        m = json.loads(mj.read_text(encoding="utf-8"))
        srv = m.get("server") or {}
        terms = {m["id"], "m_" + m["id"].replace("-", "_") + "_"}
        for ops in (srv.get("ops") or {}).values():
            terms.update(ops or [])
        terms.update(srv.get("uploads") or [])
        terms.update(f"{r}.php" for r in srv.get("routes") or [])
        # ext/1 names (modules/EXT1.md): chat mode keys and their document fields, side-job keys, page addresses
        prov = m.get("provides") or {}
        for md in prov.get("modes") or []:
            k = md.get("key")
            if k:
                terms.update({k, k + "Log", k + "Default", k + "Doc"})
        terms.update(s["key"] for s in prov.get("sideJobs") or [] if s.get("key"))
        terms.update(u["path"] for u in prov.get("ui") or [] if u.get("path"))
        # ext/1 provides.client: the id of a module's browser extension (CO Web gets it at build time, the server from
        # the modules table)
        if isinstance(prov.get("client"), dict) and prov["client"].get("id"):
            terms.add(str(prov["client"]["id"]))
        out[m["id"]] = sorted(t for t in terms if len(t) >= 4)
    return out


def core_files() -> list:
    names = subprocess.run(["git", "ls-files"], cwd=REPO, capture_output=True, text=True, check=True).stdout.splitlines()
    return [n for n in names if CODE.search(n) and not NOT_CORE.match(n)]


def allowed() -> dict:
    """module id -> globs of core files excused for it (moduleIdAllow of the export config; '*' = every module)."""
    cfg = json.loads((REPO / "release" / "freedom-export.json").read_text(encoding="utf-8"))
    return {k: list(v or []) for k, v in (cfg.get("moduleIdAllow") or {}).items()}


def pattern(terms) -> re.Pattern:
    """Whole words; a table prefix m_<id>_ also as the start of a table name (m_voice_sessions)."""
    words = [re.escape(t) for t in sorted(terms, key=len, reverse=True) if not t.startswith("m_")]
    prefixes = [re.escape(t) for t in sorted(terms, key=len, reverse=True) if t.startswith("m_")]
    alts = ([r"(?:" + "|".join(prefixes) + r")[A-Za-z0-9_]*"] if prefixes else []) + \
        ([r"(?:" + "|".join(words) + r")(?![A-Za-z0-9_])"] if words else [])
    return re.compile(r"(?<![A-Za-z0-9_-])(" + "|".join(alts) + r")")


def hits() -> list:
    terms = module_terms()
    allow = allowed()
    pats = {mid: pattern(ts) for mid, ts in terms.items()}
    found = []
    for rel in core_files():
        try:
            text = (REPO / rel).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for no, line in enumerate(text.splitlines(), 1):
            line = DOM_IDIOMS.sub("", line)
            for mid, p in pats.items():
                if any(fnmatch.fnmatch(rel, g) for g in allow.get(mid, []) + allow.get("*", [])):
                    continue
                for m in p.finditer(line):
                    found.append(f"{rel}:{no}: {m.group(1)} (module {mid})")
    return found


# Baseline since 0.6.0: generic module ids and keys (files, mail, turn, voice) are also ordinary words, so the core has
# hundreds of old hits. release/core-free-baseline.json pins them per file and term; any new file/term pair or a count
# above its pin fails (every match counts, also several on one line). `python release/tests/test_core_free_of_modules.py --update` only lowers pins (fixed hits);
# raising one means editing the JSON by hand, visible in review.
# 2026-12-13: four exact pins audited against c46a1ce, with the same hit counts there and in the candidate:
# BridgeModules.cs|browser-ext=1: explanatory comment about extension ownership, not a module-specific branch.
# BridgeSchedules.cs|meetings=1 and chatFolder.ts|meetings=1: ordinary words in policy/help text.
# MainWindow.cs|files=3: two ordinary UI phrases plus the existing ShareToChat wire field r.files.
# No file/module allowlist or matching rule was broadened; any additional hit still fails.
BASELINE = REPO / "release" / "core-free-baseline.json"


def counts(found: list) -> dict:
    """'file|term' -> number of hit lines."""
    out = {}
    for h in found:
        rel, _, rest = h.split(":", 2)
        key = rel + "|" + rest.strip().split(" (module ")[0]
        out[key] = out.get(key, 0) + 1
    return dict(sorted(out.items()))


def baseline() -> dict:
    return json.loads(BASELINE.read_text(encoding="utf-8")) if BASELINE.is_file() else {}


def above(found: list) -> list:
    base = baseline()
    return [f"{k}: {c} (baseline {base.get(k, 0)})" for k, c in counts(found).items() if c > base.get(k, 0)]


class CoreFreeOfModulesTest(unittest.TestCase):
    def test_pattern_sees_words_and_table_names(self):
        p = pattern(["voice", "m_voice_", "turn"])
        self.assertEqual([m.group(1) for m in p.finditer("voice; SELECT * FROM m_voice_sessions, m_voice_")],
                         ["voice", "m_voice_sessions", "m_voice_"])
        self.assertEqual([m.group(1) for m in p.finditer("voices turnover am_voice_x co-voice")], [])

    def test_core_names_no_new_module_names(self):
        found = hits()
        worse = above(found)
        files = {w.split("|")[0] for w in worse}
        lines = [h for h in found if h.split(":", 1)[0] in files]
        self.assertEqual(worse, [], "new module names in the core (file|term):\n" + "\n".join(worse[:80])
                         + "\n\nlines:\n" + "\n".join(lines[:80]))


if __name__ == "__main__":
    import sys
    found = hits()
    if "--update" in sys.argv[1:]:
        worse = above(found) if BASELINE.is_file() else []
        if worse:
            print("refused: new hits above the baseline (fix them, or raise the pin by hand):\n" + "\n".join(worse))
            sys.exit(2)
        cur = counts(found)
        BASELINE.write_text(json.dumps(cur, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        print(f"baseline: {sum(cur.values())} hits, {len(cur)} file/term pairs")
    else:
        print("\n".join(found) or "core is free of module names")
        worse = above(found)
        print(("NEW:\n" + "\n".join(worse)) if worse else f"no hits above the baseline ({sum(baseline().values())} pinned)")
        sys.exit(2 if worse else 0)
