# SPDX-License-Identifier: AGPL-3.0-or-later
# install/freedom_modules.py (Freedom F16b-5, SPEC §3.4a п. 3, 9a, 11): provides.objects.kinds / linkTypes of a manifest -
# every rule of the check, the conflict of two modules on one link type, and the base list kept equal to the server's.
# Pure functions: nothing is installed, no local modules folder is touched.
import copy
import json
import pathlib
import re
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import freedom_modules as fm  # noqa: E402

REPO = pathlib.Path(__file__).resolve().parents[2]


def manifest(**objects) -> dict:
    return {"id": "demo-objects", "requires": {"modules": ["home-relay"]}, "provides": {"objects": objects}}


KIND = {"kind": "note", "title": {"en": "Note", "ru": "Заметка"}, "icon": "📝", "plate": "generic"}
LINK = {"type": "demo-objects.attached", "base": "part-of", "title": {"en": "attached to"}, "inverseTitle": {"en": "has attachment"}}


def problems(**objects) -> list:
    return fm.check_object_types(manifest(**objects))


class ObjectTypesTest(unittest.TestCase):
    def test_good_declaration(self):
        self.assertEqual(problems(keeper="home-relay", kinds=[KIND], linkTypes=[LINK]), [])
        self.assertEqual(problems(kinds=[{"kind": "note", "title": {"en": "Note"}}]), [])

    def test_unknown_key_is_refused_by_check_ext1(self):
        m = manifest(keeper="home-relay", extra=1)
        self.assertTrue(any("only {keeper, kinds, linkTypes, calls}" in s for s in fm.check_ext1(m, REPO)))
        self.assertEqual(fm.check_ext1(manifest(keeper="home-relay", kinds=[KIND], linkTypes=[LINK]), REPO), [])
        self.assertTrue(any("keeper must be one of requires.modules" in s for s in fm.check_ext1(manifest(keeper="other"), REPO)))

    def test_kind_rules(self):
        def bad(change, text):
            k = {**KIND, **change}
            self.assertTrue(any(text in s for s in problems(kinds=[k])), (change, problems(kinds=[k])))
        bad({"kind": "Note"}, "kind [a-z0-9-]")
        bad({"kind": "x" * 33}, "kind [a-z0-9-]")
        bad({"kind": "chat"}, "kind of the core")
        bad({"kind": "msg"}, "kind of the core")
        bad({"kind": "project"}, "kind of the core")
        bad({"title": {"ru": "Заметка"}}, "needs en")
        bad({"title": {"en": "x" * 61}}, "1-60 characters")
        bad({"title": {"en": "Note", "Russian": "x"}}, "language code")
        bad({"title": "Note"}, "title must be an object")
        bad({"icon": "ab"}, "one emoji")
        bad({"icon": "x" * 20}, "one emoji")
        bad({"plate": "full"}, "plate is default or generic")
        bad({"plate": "level2"}, "never widen")
        bad({"color": "red"}, "only kind, title, icon, plate")
        self.assertTrue(any("declared twice" in s for s in problems(kinds=[KIND, KIND])))
        self.assertTrue(any("module id co" in s for s in fm.check_object_types({**manifest(kinds=[KIND]), "id": "co"})))

    def test_link_type_rules(self):
        def bad(change, text):
            t = {**LINK, **change}
            self.assertTrue(any(text in s for s in problems(linkTypes=[t])), (change, problems(linkTypes=[t])))
        bad({"type": "Attached"}, "type [a-z0-9.-]")
        bad({"type": "about"}, "cannot be redefined")
        bad({"type": "part-of"}, "cannot be redefined")
        bad({"type": "merged-into"}, "cannot be redefined")
        bad({"base": "my-own"}, "base must be one of")
        bad({"title": {"ru": "x"}}, "needs en")
        bad({"inverseTitle": {"ru": "x"}}, "inverseTitle needs en")
        bad({"inverseTitle": {"en": "y" * 61}}, "inverseTitle.en must be")
        bad({"directed": "yes"}, "directed is true or false")
        bad({"order": 1}, "only type, base")
        t = dict(LINK)
        del t["inverseTitle"]
        self.assertTrue(any("inverseTitle" in s for s in problems(linkTypes=[t])))          # directed by default
        self.assertEqual(problems(linkTypes=[{**t, "directed": False}]), [])               # not directed: none needed
        self.assertEqual(problems(linkTypes=[{k: v for k, v in LINK.items() if k != "base"}]), [])   # base is optional
        self.assertTrue(any("declared twice" in s for s in problems(linkTypes=[LINK, LINK])))

    def test_limits(self):
        many = [{"kind": f"k{i}", "title": {"en": "K"}} for i in range(33)]
        self.assertTrue(any("at most 32" in s for s in problems(kinds=many)))
        self.assertEqual(problems(kinds=many[:32]), [])
        links = [{**LINK, "type": f"demo-objects.t{i}"} for i in range(65)]
        self.assertTrue(any("at most 64" in s for s in problems(linkTypes=links)))
        self.assertEqual(problems(linkTypes=links[:64]), [])
        self.assertTrue(any("must be a list" in s for s in problems(kinds={"kind": "note"})))

    def test_link_type_prefix(self):
        def bad(t):
            self.assertTrue(any("<module id>.<name>" in s for s in problems(linkTypes=[{**LINK, "type": t}])), (t, problems(linkTypes=[{**LINK, "type": t}])))
        bad("calendar.invite-for")          # another module's prefix
        bad("co.app-for")                   # the core's
        bad("attached")                     # no prefix at all
        bad("demo-objects.")                # no name
        bad("demo-objects-two.x")           # a longer id is not our prefix
        self.assertEqual(problems(linkTypes=[{**LINK, "type": "demo-objects.a.b"}]), [])

    def test_trailing_newline_is_no_way_round(self):
        self.assertTrue(any("kind [a-z0-9-]" in s for s in problems(kinds=[{**KIND, "kind": "chat\n"}])))
        self.assertTrue(any("kind [a-z0-9-]" in s for s in problems(kinds=[{**KIND, "kind": "note\n"}])))
        self.assertTrue(any("type [a-z0-9.-]" in s for s in problems(linkTypes=[{**LINK, "type": "about\n"}])))
        self.assertTrue(any("type [a-z0-9.-]" in s for s in problems(linkTypes=[{**LINK, "type": "demo-objects.x\n"}])))
        self.assertTrue(any("language code" in s for s in problems(kinds=[{**KIND, "title": {"en": "Note", "ru\n": "x"}}])))

    def test_control_and_format_characters(self):
        for bad in ("Note\u202egnp", "No\u200bte", "Line\nbreak", "Tab\there", "No\u0000te"):
            self.assertTrue(any("characters" in s for s in problems(kinds=[{**KIND, "title": {"en": bad}}])), repr(bad))
            self.assertTrue(any("inverseTitle.en" in s for s in problems(linkTypes=[{**LINK, "inverseTitle": {"en": bad}}])), repr(bad))
        for bad in ("\u200b", "\u202e📝", "\ufe0f", "x📝"):
            self.assertTrue(any("one emoji" in s for s in problems(kinds=[{**KIND, "icon": bad}])), repr(bad))
        self.assertEqual(problems(kinds=[{**KIND, "icon": "👨\u200d👩"}]), [])           # a joiner sequence is one emoji
        self.assertEqual(problems(kinds=[{**KIND, "icon": "✉\ufe0f"}]), [])

    def test_bases_equal_the_servers(self):
        php = (REPO / "co-agent" / "web" / "agent" / "objstore-lib.php").read_text(encoding="utf-8")
        bases = re.search(r"const CO_OBJ_BASES = \[(.*?)\];", php, re.S).group(1)
        self.assertEqual(tuple(re.findall(r"'([^']+)'", bases)), fm.OBJ_BASES)
        post = re.search(r"const CO_OBJ_POSTHUMOUS = \[(.*?)\];", php, re.S).group(1)
        # the table also has types that are base types (derived-from, copy-of …): only the others are the core's own names
        self.assertEqual(set(re.findall(r"'([^']+)' =>", post)) - set(fm.OBJ_BASES), set(fm.OBJ_POSTHUMOUS_TYPES))
        self.assertEqual(set(re.findall(r"'([^']+)'", re.search(r"const CO_OBJ_CORE_KINDS = \[(.*?)\];", php, re.S).group(1))),
                         set(fm.OBJ_CORE_KINDS))

    def test_project_hint_of_an_app_page(self):
        # F17a.3 (SPEC §3.6c п. 5.2): ui.page app project: {fn: {en, ru…}, match: [names]}
        page = {"slot": "ui.page", "id": "home", "app": True, "project": {"fn": {"en": "Smart home", "ru": "Умный дом"}, "match": ["Умный дом"]}}
        self.assertEqual(fm.project_hint_problems(page), [])
        self.assertEqual(fm.project_hint_problems({**page, "project": {"fn": {"en": "Home"}}}), [])
        for bad in ({"match": ["x"]}, {"fn": {"ru": "Дом"}}, {"fn": {"en": "Home"}, "match": "x"}, {"fn": {"en": "Home"}, "match": [""]},
                    {"fn": {"en": "Home"}, "match": ["‮"]}, {"fn": {"en": "Home"}, "match": ["x"] * 9}, {"fn": {"en": "Home"}, "other": 1}, "x"):
            self.assertTrue(fm.project_hint_problems({**page, "project": bad}), repr(bad))
        self.assertTrue(fm.project_hint_problems({**page, "app": False}))
        self.assertTrue(fm.project_hint_problems({**page, "slot": "ui.header"}))

    def test_shipped_modules_declare_valid_types(self):
        for f in sorted((REPO / "modules").glob("*/module.json")):
            m = json.loads(f.read_text(encoding="utf-8"))
            self.assertEqual(fm.check_object_types(m), [], f.parent.name)


if __name__ == "__main__":
    unittest.main()
