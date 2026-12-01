# SPDX-License-Identifier: AGPL-3.0-or-later
# Manifests of the keepers `files` and `web` (SPEC §3.4c п. 1.1, 8; F16d.1) through install/freedom_modules.py, in a throwaway folder:
# the whole check, provides.objects (keeper, kinds, linkTypes) and the declared actions. No install into the real modules folder.
import copy
import json
import pathlib
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import freedom_modules as fm  # noqa: E402

MODULES = pathlib.Path(__file__).resolve().parents[2] / "modules"
SEVEN = {"observe", "catalog_bind", "resolve", "obj_get", "obj_links", "obj_changes", "status"}
EXPECT = {"files": ("file", {"files.used-in": "related", "files.mentions": "mentions", "files.possibly-same": "related"}),
          "web": ("page", {"web.used-in": "related", "web.mentions": "mentions", "web.possibly-same": "related"})}


class KeeperManifests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def copy(self, mid):
        dst = pathlib.Path(self.tmp.name) / mid
        shutil.copytree(MODULES / mid, dst, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        return dst

    def test_whole_check_is_clean(self):
        for mid in EXPECT:
            with self.subTest(module=mid):
                root = self.copy(mid)
                self.assertEqual(fm.check(root), [])
                m = fm.load_manifest(root)
                self.assertEqual((m["id"], m["version"]), (mid, "0.2.0"))
                self.assertEqual(m["requires"]["modules"], ["home-relay"])
                self.assertEqual(fm.check_object_types(m), [])

    def test_provides_objects_and_routing_facts(self):
        for mid, (kind, types) in EXPECT.items():
            with self.subTest(module=mid):
                m = fm.load_manifest(self.copy(mid))
                objs = m["provides"]["objects"]
                self.assertEqual(objs["keeper"], "home-relay")            # co_obj_keeper: the carrier must be one of requires.modules
                self.assertEqual([k["kind"] for k in objs["kinds"]], [kind])   # address aiwb://<env>/<module>/<kind>/<id>
                self.assertEqual({t["type"]: t["base"] for t in objs["linkTypes"]}, types)
                self.assertNotIn("calls", objs)

    def test_actions_are_the_seven_through_home_relay_never_outward(self):
        for mid in EXPECT:
            with self.subTest(module=mid):
                m = fm.load_manifest(self.copy(mid))
                acts = {a["op"]: a for a in m["provides"]["actions"]}
                self.assertEqual(set(acts), SEVEN)
                self.assertNotIn("link_decide", acts)           # the page's action is declared apart (pageActions), not offered to an agent
                self.assertEqual([a["op"] for a in m["pageActions"]], ["link_decide"])
                for a in acts.values():
                    self.assertEqual((a["via"], a["outward"]), ("home-relay", False))
                    self.assertEqual(a["args"]["type"], "object")
                    for k, v in a["args"]["properties"].items():
                        self.assertIn(v["type"], ("string", "integer", "number", "boolean"), k)   # the flat schema of п. 4.1 / ext1
                self.assertEqual(acts["obj_links"]["args"]["required"], ["addr"])
                self.assertEqual(acts["observe"]["args"]["required"], ["events"])
                self.assertEqual(acts["observe"]["args"]["properties"]["events"]["maxLength"], 65536)   # the relay counts characters
                self.assertEqual(acts["catalog_bind"]["args"]["required"], ["items"])
                self.assertEqual(acts["obj_links"]["args"]["properties"]["state"]["type"], "string")
                self.assertEqual(acts["obj_changes"]["args"]["properties"].keys(), {"after", "limit"})

    def test_negative_manifests_are_caught(self):
        root = self.copy("files")
        base = fm.load_manifest(root)
        bad = copy.deepcopy(base)
        bad["provides"]["objects"]["kinds"][0]["kind"] = "chat"                       # a kind of the core
        self.assertTrue(fm.check_object_types(bad))
        bad = copy.deepcopy(base)
        bad["provides"]["objects"]["linkTypes"][0]["type"] = "web.used-in"            # another module's prefix
        self.assertTrue(fm.check_object_types(bad))
        bad = copy.deepcopy(base)
        bad["provides"]["actions"][0]["outward"] = "no"
        self.assertTrue(any("outward" in p for p in fm.check_ext1(bad, root)))
        bad = copy.deepcopy(base)
        bad["provides"]["actions"][0]["via"] = "calendar"                              # a carrier that is not required
        self.assertTrue(any("via must be one of requires.modules" in p for p in fm.check_ext1(bad, root)))

    def test_whole_check_catches_a_broken_copy(self):
        root = self.copy("web")
        m = json.loads((root / "module.json").read_text(encoding="utf-8"))
        m["requires"]["modules"] = []
        (root / "module.json").write_text(json.dumps(m), encoding="utf-8")
        problems = fm.check(root)
        self.assertTrue(any("requires.modules" in p for p in problems), problems)

    def test_keeper_action_lists_equal_the_manifests(self):
        for mid in EXPECT:
            with self.subTest(module=mid):
                text = (MODULES / mid / "home" / "keeper.py").read_text(encoding="utf-8")
                self.assertIn("AGENT_ACTIONS = ('observe', 'catalog_bind', 'resolve', 'obj_get', 'obj_links', 'obj_changes', 'status')", text)

    def test_the_two_names_do_not_collide_with_other_modules(self):
        ids = {p.parent.name for p in MODULES.glob("*/module.json")}
        self.assertTrue({"files", "web"} <= ids)
        public = {json.loads(p.read_text(encoding="utf-8"))["id"] for p in MODULES.glob("*/module.json")}
        self.assertEqual(len(public), len(ids))   # every module id is unique


if __name__ == "__main__":
    unittest.main()
