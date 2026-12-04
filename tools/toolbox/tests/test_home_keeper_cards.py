"""SPEC §3.4c п. 8.8: the real keepers of `files` and `web` behind a synthetic relay. `obj_get` / `obj_about` of a home address return the
card the keeper gives (toolbox 1.16.x asks `obj_get` through the declared home-relay action); `obj_search` of a chat gets the keeper's links
through `obj_links`; a job with no reach (restricted, module off) never reaches the keeper. Nothing leaves the machine."""
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import apps  # noqa: E402

MODULES = Path(__file__).resolve().parents[3] / "modules"
ENV = "alice"
CHAT = "aiwb://alice/co/chat/CHAT-20261201000000-AB12"
MSG = CHAT + "/msg/3"


def load(module):
    """modules/<m>/home/keeper.py under its own name (both are called keeper.py and import `cardstore` from their own folder)."""
    home = str(MODULES / module / "home")
    sys.path.insert(0, home)
    try:
        for name in ("cardstore", "keeper"):
            sys.modules.pop(name, None)
        spec = importlib.util.spec_from_file_location("keeper_" + module, MODULES / module / "home" / "keeper.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path.remove(home)


def event(n, obj, **kw):
    e = {"contract": 1, "event_id": "%032x" % n, "type": "use", "observed_utc": "2026-12-01T10:00:00Z", "tool": "t", "tool_version": "1",
         "actor": "person", "object": obj, "message": MSG}
    e.update(kw)
    return e


class Relay:
    """The relay as the toolbox sees it: app_list lists the module's declared actions, `_relay_action` runs the keeper's handler."""

    def __init__(self, module, open_keeper):
        self.module, self.open_keeper = module, open_keeper   # a call is a handler of its own (as the relay worker starts one), not this thread's
        manifest = json.loads((MODULES / module / "module.json").read_text(encoding="utf-8"))
        self.listing = {"apps": [{"app": module, "actions": [{"op": a["op"], "via": a["via"], "outward": a["outward"]} for a in manifest["provides"]["actions"]]}]}
        self.relayed = []

    def call(self, op, params):
        if op == "app_list":
            return self.listing, None
        addr = params.get("addr", "")
        if op == "obj_job_get" and addr == MSG:           # the neighbour in the core: a card of a message
            return {"addr": MSG, "level": 4, "fn": "message"}, None
        if addr.startswith("aiwb://alice/%s/" % self.module):
            return {"x": {"env": ENV, "module": self.module, "keeper": "home", "reach": True, "via": "home-relay"}}, None
        if op == "obj_job_search" and addr == CHAT:       # a chat of the core: the card and the keepers to ask
            return {"card": {"addr": CHAT, "level": 4}, "links": [], "more": False, "keepers": [{"module": self.module, "env": ENV, "keeper": "home", "via": "home-relay"}]}, None
        return None, "HTTP 404"

    def relay_action(self, app, action, params, outward=False):
        self.relayed.append((app, action, outward))
        keeper = self.open_keeper()
        try:
            return json.dumps(keeper.handle({"action": action, "args": params})), False
        except ValueError as exc:    # a refusal of the keeper is a code, never a card
            return "%s/%s: %s" % (app, action, exc), True   # what _relay_action makes of RelayError.worker_code
        finally:
            keeper.close()


class Cards(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def setup_module(self, module, obj):
        mod = load(module)
        root = Path(self.tmp.name) / module
        k = mod.Keeper(root, ENV)
        res = k.store.observe([event(1, obj, version={"fetched_utc": "2026-12-01T10:00:00Z", "sha256": "a" * 64} if module == "web"
                                     else {"revision": "r1", "modified_utc": "2026-12-01T10:00:00Z"})],
                              (k.web if module == "web" else k.files).process, "agent")["results"][0]
        self.assertTrue(res["ok"], res)
        k.close()
        return k, Relay(module, lambda: mod.Keeper(root, ENV)), res["addr"]

    def run_tool(self, relay, name, args):
        with patch.object(apps, "_call", relay.call), patch.object(apps, "_relay_action", relay.relay_action):
            return apps.HANDLERS[name](args)

    def check(self, module, obj, kind):
        k, relay, addr = self.setup_module(module, obj)
        text, err = self.run_tool(relay, "obj_get", {"addr": addr})
        self.assertFalse(err, text)
        card = json.loads(text)
        self.assertEqual((card["addr"], card["level"], card["kind"]), (addr, 4, kind))
        self.assertIn(("%s" % module, "obj_get", False), relay.relayed)
        # everything about the object: its card and the link to the message, with the neighbour's card
        text, err = self.run_tool(relay, "obj_about", {"addr": addr, "depth": 1, "limit": 30})
        self.assertFalse(err, text)
        about = json.loads(text)
        self.assertEqual(about["card"]["addr"], addr)
        self.assertEqual([(l["type"], l["other"]["fn"]) for l in about["links"]], [("%s.used-in" % module, "message")])
        # obj_search of the chat: the links of this keeper come through obj_links, merged and marked as a keeper's
        text, err = self.run_tool(relay, "obj_search", {"addr": CHAT, "depth": 1, "limit": 30})
        self.assertFalse(err, text)
        res = json.loads(text)
        self.assertEqual(res["keepersAsked"], [module])
        self.assertEqual([(l["source"], l["keeper"], l["type"], l["state"], l["w"]) for l in res["links"]], [("keeper", module, "%s.used-in" % module, "proposed", 0.5)])
        self.assertEqual(res["links"][0]["other"]["addr"], addr)
        self.assertNotIn("keeperErrors", res)

    def test_a_chat_search_shows_the_file_not_the_message_at_both_link_kinds(self):   # SPEC §3.4c п. 5.4
        k, relay, addr = self.setup_module("files", {"drive": {"account": "a" * 12, "provider_id": "FID1"}, "name": "plan.pdf"})
        keeper = relay.open_keeper()
        try:   # the register's candidate: a message that mentions the file (message -> file), next to used-in (file -> message)
            out = keeper.files.catalog_bind([{"ev_id": "E1", "msg_addr": MSG, "kind": "file", "name": "plan.pdf"}], "agent")
        finally:
            keeper.close()
        self.assertTrue(out["results"][0]["ok"], out)
        text, err = self.run_tool(relay, "obj_search", {"addr": CHAT, "depth": 1, "limit": 30})
        self.assertFalse(err, text)
        links = json.loads(text)["links"]
        self.assertEqual(sorted(l["type"] for l in links), ["files.mentions", "files.used-in"])
        self.assertEqual({l["other"]["addr"] for l in links}, {addr})      # never the message of the chat itself
        self.assertEqual({(l["from"] == MSG) for l in links}, {True, False})

    def test_keeper_links_other_end_rule(self):
        row = {"id": "lnk_1", "type": "t", "state": "proposed"}
        obj = "aiwb://alice/files/file/" + "0" * 26
        cases = [(CHAT, [(MSG, obj), (obj, MSG), (obj, CHAT)], [obj, obj, obj]),
                 (obj, [(obj, MSG), (MSG, obj), (obj + "@v1", CHAT)], [MSG, MSG, CHAT])]
        for addr, ends, want in cases:
            rows = [dict(row, id="lnk_%d" % i, **{"from": f, "to": t}) for i, (f, t) in enumerate(ends)]
            with patch.object(apps, "_relay_action", lambda *a, **kw: (json.dumps({"links": rows, "more": False}), False)):
                links, more, err = apps._keeper_links("files", addr, 30)
            self.assertIsNone(err)
            self.assertEqual([l["other"]["addr"] for l in links], want)

    def test_files_card_and_links(self):
        self.check("files", {"drive": {"account": "a" * 12, "provider_id": "FID1"}, "name": "plan.pdf"}, "files.file")

    def test_web_card_and_links(self):
        self.check("web", {"url": "https://example.org/page"}, "web.page")

    def test_a_card_for_another_address_is_not_accepted(self):
        k, relay, addr = self.setup_module("files", {"drive": {"account": "a" * 12, "provider_id": "FID1"}})
        other = addr[:-1] + ("0" if addr[-1] != "0" else "1")
        text, err = self.run_tool(relay, "obj_get", {"addr": other})
        self.assertFalse(err)   # the keeper refuses (not_found) - no card is made up, and the agent hears "no object", not a relay failure
        self.assertEqual(text, "no object at %s that this job may see" % other)

    def test_a_forgotten_object_is_no_object_for_both_keepers(self):   # bug keeper-not-found-as-relay-error
        for module, obj in (("files", {"drive": {"account": "a" * 12, "provider_id": "FID1"}}), ("web", {"url": "https://example.org/page"})):
            k, relay, addr = self.setup_module(module, obj)
            text, err = self.run_tool(relay, "obj_get", {"addr": addr})
            self.assertFalse(err, text)
            keeper = relay.open_keeper()
            try:
                keeper.store.forget(addr)
            finally:
                keeper.close()
            text, err = self.run_tool(relay, "obj_get", {"addr": addr})
            self.assertEqual((text, err), ("no object at %s that this job may see" % addr, False))

    def test_no_reach_never_asks_the_keeper(self):
        k, relay, addr = self.setup_module("web", {"url": "https://example.org/page"})
        # restricted job, module off or another person's environment: the server gives no route (keeper null) and a 404
        calls = []

        def call(op, params):
            if op == "app_list":
                return {"restricted": True, "apps": []}, None
            return None, "HTTP 404"
        with patch.object(apps, "_call", call), patch.object(apps, "_relay_action", lambda *a, **kw: calls.append(a) or ("{}", False)):
            text, err = apps.obj_get({"addr": addr})
        self.assertFalse(err)
        self.assertIn("no object", text)
        self.assertEqual(calls, [])

    def test_home_address_search_returns_only_the_server_route(self):
        # obj_search of a home address: the server says whose keeper it is; the card comes only from the keeper's obj_get
        k, relay, addr = self.setup_module("files", {"drive": {"account": "a" * 12, "provider_id": "FID1"}})
        text, err = self.run_tool(relay, "obj_search", {"addr": addr, "depth": 1, "limit": 5})
        self.assertFalse(err, text)
        self.assertEqual(json.loads(text)["card"]["addr"], addr)


if __name__ == "__main__":
    unittest.main()
