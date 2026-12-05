"""toolbox 1.15.1: obj_search / obj_about ask the home keepers (obj_links through the relay path) and merge their links.
app_list / the server call and the relay action are replaced; nothing leaves the machine."""
import json
import os
import sys
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import apps  # noqa: E402

HOME = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "modules", "concierge-mail", "home")
CHAT = "aiwb://env-a/co/chat/CHAT-1"
THREAD = "aiwb://env-a/concierge-mail/thread/acc.t1"


def server_answer(**extra):
    res = {"card": {"addr": CHAT, "level": 4}, "links": [
        {"id": "lnk_S1", "dir": "out", "type": "related", "state": "proposed", "by": "secretary", "at": "2026-11-30T10:00:00Z", "w": 0.5, "other": {"addr": "aiwb://env-a/co/chat/CHAT-2"}},
        {"id": "lnk_S2", "dir": "out", "type": "related", "state": "confirmed", "by": "person:env-a", "at": "2026-11-29T10:00:00Z", "w": 1.0, "other": {"addr": "aiwb://env-a/co/chat/CHAT-3"}}],
        "more": False, "keepers": [{"module": "concierge-mail", "env": "env-a", "keeper": "home", "via": "carrier", "prefix": "aiwb://env-a/concierge-mail/"},
                                   {"module": "calendar", "env": "env-a", "keeper": "home", "via": "carrier", "prefix": "aiwb://env-a/calendar/"}]}
    res.update(extra)
    return res


def listing(*apps_):
    return {"apps": [{"app": a, "actions": [{"op": "obj_links", "via": "home-relay", "outward": False}, {"op": "thread", "via": "home-relay", "outward": False}]} for a in apps_]}


def keeper_row(i, **kw):
    r = {"id": "lnk_K%d" % i, "from": CHAT, "to": THREAD, "type": "about", "base": "about", "by": "module:concierge-mail", "rule": "mail.chat-link",
         "state": "confirmed", "rev": 1, "at": "2026-11-28T10:00:00Z", "deleted": False, "dir": "out"}
    r.update(kw)
    return r


class KeeperTest(unittest.TestCase):
    def run_tool(self, name, server, app_list, relay, args=None):
        calls = []

        def fake_call(op, params):
            calls.append((op, params))
            if op == "app_list":
                return app_list, None
            if op == "obj_job_get":
                return {"addr": params["addr"], "level": 4}, None
            if params.get("addr", "").split("/")[3:4] == ["concierge-mail"] and params.get("addr") != (args or {}).get("addr"):
                return {"x": {"module": "concierge-mail", "keeper": "home", "reach": True, "via": "home-relay"}}, None
            return server, None

        def fake_relay(app, action, params, outward=False):
            calls.append(("relay", app, action, params, outward))
            return relay(app, action, params)

        with patch.object(apps, "_call", fake_call), patch.object(apps, "_relay_action", fake_relay):
            text, err = apps.HANDLERS[name](args or {"addr": CHAT})
        return text, err, calls

    def test_merge(self):
        rows = [keeper_row(1), keeper_row(2, state="proposed", by="agent:job", w=0.3, to=THREAD + "2")]
        text, err, calls = self.run_tool("obj_search", server_answer(), listing("concierge-mail"),
                                         lambda a, act, p: (json.dumps({"addr": CHAT, "links": rows}), False))
        self.assertFalse(err)
        res = json.loads(text)
        self.assertEqual([l["id"] for l in res["links"]], ["lnk_S2", "lnk_K1", "lnk_S1", "lnk_K2"])  # weight 1.0 (newer first), 1.0 confirmed, 0.5, 0.3
        k = [l for l in res["links"] if l["id"] == "lnk_K1"][0]
        self.assertEqual((k["source"], k["keeper"], k["other"]["addr"]), ("keeper", "concierge-mail", THREAD))
        self.assertEqual([l["source"] for l in res["links"] if l["id"].startswith("lnk_S")], ["server", "server"])
        self.assertEqual(res["keepersAsked"], ["concierge-mail"])   # calendar declares no obj_links: not asked
        self.assertNotIn("keeperErrors", res)
        relay = [c for c in calls if c[0] == "relay"]
        self.assertEqual(len(relay), 1)
        self.assertEqual(relay[0][1:], ("concierge-mail", "obj_links", {"addr": CHAT, "dir": "both", "limit": 30, "live": True}, False))

    def test_only_declared_modules_and_not_outward(self):
        lst = {"apps": [{"app": "concierge-mail", "actions": [{"op": "obj_links", "via": "home-relay", "outward": True}]},
                        {"app": "calendar", "actions": [{"op": "obj_links", "via": None, "outward": False}]}]}
        text, err, calls = self.run_tool("obj_search", server_answer(), lst, lambda *a: ("{}", False))
        self.assertFalse(err)
        self.assertEqual(json.loads(text)["keepersAsked"], [])
        self.assertFalse([c for c in calls if c[0] == "relay"])

    def test_errors_are_data(self):
        def relay(app, action, params):
            return "relay client unavailable or encrypted response invalid; no automatic retry", True
        text, err, _ = self.run_tool("obj_search", server_answer(), listing("concierge-mail"), relay)
        self.assertFalse(err)
        res = json.loads(text)
        self.assertEqual(len(res["links"]), 2)   # the server's links stay
        self.assertEqual(res["keeperErrors"][0]["module"], "concierge-mail")
        self.assertIn("unavailable", res["keeperErrors"][0]["error"])
        for bad in ("not json", json.dumps({"x": 1}), json.dumps({"links": "no"})):
            text, err, _ = self.run_tool("obj_search", server_answer(), listing("concierge-mail"), lambda a, act, p, bad=bad: (bad, False))
            self.assertFalse(err)
            self.assertEqual(len(json.loads(text)["keeperErrors"]), 1)

    def test_exception_text_not_shown(self):
        def relay(app, action, params):
            raise KeyError("secret subject of a letter")
        text, err, _ = self.run_tool("obj_search", server_answer(), listing("concierge-mail"), relay)
        self.assertFalse(err)
        self.assertNotIn("secret subject", text)
        self.assertIn("KeyError", json.loads(text)["keeperErrors"][0]["error"])

    def test_timeout(self):
        gate = threading.Event()

        def relay(app, action, params):
            gate.wait(5)
            return json.dumps({"links": [keeper_row(1)]}), False
        with patch.object(apps, "KEEPER_TIMEOUT", 0.2):
            t0 = time.time()
            text, err, _ = self.run_tool("obj_search", server_answer(), listing("concierge-mail"), relay)
            self.assertLess(time.time() - t0, 3)
        gate.set()
        self.assertFalse(err)
        res = json.loads(text)
        self.assertIn("no answer", res["keeperErrors"][0]["error"])
        self.assertEqual(len(res["links"]), 2)

    def test_only_link_fields_and_no_rejected_or_foreign(self):
        rows = [keeper_row(1, subject="Secret letter", body="text", snippet="x", tainted=1, sensitive=1, extra={"a": 1}),
                keeper_row(2, state="rejected"), keeper_row(3, deleted=True), keeper_row(4, to="file:///private/x"),
                keeper_row(5, **{"from": ""}), "junk", keeper_row(6, w=True)]
        text, err, _ = self.run_tool("obj_search", server_answer(), listing("concierge-mail"),
                                     lambda a, act, p: (json.dumps({"links": rows}), False))
        res = json.loads(text)
        got = [l for l in res["links"] if l.get("source") == "keeper"]
        self.assertEqual([l["id"] for l in got], ["lnk_K1", "lnk_K6"])
        for l in got:
            for field in ("subject", "body", "snippet", "tainted", "sensitive", "extra"):
                self.assertNotIn(field, l)
        self.assertNotIn("w", got[1])    # a bool is no weight
        self.assertNotIn("Secret letter", text)

    def test_limit_more_and_dedup(self):
        rows = [keeper_row(i) for i in range(1, 6)] + [keeper_row(1)]
        text, err, calls = self.run_tool("obj_search", server_answer(), listing("concierge-mail"),
                                         lambda a, act, p: (json.dumps({"links": rows}), False), {"addr": CHAT, "limit": 3})
        res = json.loads(text)
        keeper_links = [l for l in res["links"] if l.get("source") == "keeper"]
        self.assertEqual(len(keeper_links), 3)
        self.assertTrue(res["more"])
        self.assertEqual([c for c in calls if c[0] == "relay"][0][3]["limit"], 3)

    def test_more_from_keeper_and_old_keeper(self):
        rows = [keeper_row(i) for i in range(1, 4)]
        run = lambda payload: json.loads(self.run_tool(
            "obj_search", server_answer(), listing("concierge-mail"),
            lambda a, act, p: (json.dumps(payload), False), {"addr": CHAT, "limit": 3})[0])
        self.assertFalse(run({"links": rows, "more": False})["more"])      # exactly limit rows, the keeper says: that is all
        self.assertTrue(run({"links": rows, "more": True})["more"])
        self.assertTrue(run({"links": rows})["more"])                      # old keeper, limit rows: maybe more
        self.assertFalse(run({"links": rows[:2]})["more"])

    @unittest.skipUnless(os.path.isdir(HOME), "needs the concierge-mail keeper code of the core repository")
    def test_31_links_with_the_real_keeper(self):
        sys.path.insert(0, HOME)
        try:
            import sqlite3
            import objlinks
        finally:
            sys.path.remove(HOME)
        db = sqlite3.connect(":memory:", check_same_thread=False)
        db.row_factory = sqlite3.Row
        objlinks.ensure(db)
        objlinks.begin(db)
        chat = objlinks.chat_addr("env-a", "CHAT-20261125100000-AB12")
        for i in range(31):
            objlinks.linked(db, "env-a", "me@example.org", "t%02d" % i, "CHAT-20261125100000-AB12", "person:env-a")
        db.commit()

        def keeper(app, act, p):
            return json.dumps(objlinks.links(db, "env-a", p["addr"], p["dir"], p["limit"], live=p.get("live") is True)), False
        text, err, _ = self.run_tool("obj_search", server_answer(links=[], card={"addr": chat, "level": 4}, keepers=server_answer()["keepers"][:1]),
                                     listing("concierge-mail"), keeper, {"addr": chat})
        res = json.loads(text)
        self.assertEqual((len(res["links"]), res["more"]), (30, True))
        self.assertTrue(res["links"][0]["to"].endswith(".t30"))            # the newest link is not the one cut off
        text, err, _ = self.run_tool("obj_search", server_answer(links=[], card={"addr": chat, "level": 4}, keepers=server_answer()["keepers"][:1]),
                                     listing("concierge-mail"), keeper, {"addr": chat, "limit": 31})
        res = json.loads(text)
        self.assertEqual((len(res["links"]), res["more"]), (31, False))

    def test_asks_for_live_links(self):
        _, _, calls = self.run_tool("obj_search", server_answer(), listing("concierge-mail"),
                                    lambda a, act, p: (json.dumps({"links": [], "more": False}), False))
        self.assertTrue([c for c in calls if c[0] == "relay"][0][3]["live"])

    def test_obj_about_with_keepers_and_without(self):
        text, err, calls = self.run_tool("obj_about", server_answer(), listing("concierge-mail"),
                                         lambda a, act, p: (json.dumps({"links": [keeper_row(1)]}), False))
        self.assertIn("lnk_K1", text)
        res = server_answer()
        res.pop("keepers")
        text, err, calls = self.run_tool("obj_about", res, listing("concierge-mail"), lambda *a: ("{}", False))
        self.assertFalse(err)
        self.assertEqual(calls[:1], [("obj_job_about", {"addr": CHAT, "depth": 1, "limit": 30})])   # nothing asked, no app_list
        self.assertNotIn("keepersAsked", json.loads(text))

    def test_home_address_and_restricted(self):
        # a home address: the server answers without a card - nothing is asked, the keepers are left as they came
        res = {"x": {"keeper": "home"}, "card": None, "links": [], "more": False, "keepers": server_answer()["keepers"]}
        text, err, calls = self.run_tool("obj_search", res, listing("concierge-mail"), lambda *a: ("{}", False), {"addr": THREAD})
        self.assertFalse(err)
        self.assertEqual(len(calls), 1)
        # a restricted job: app_list says so - nobody is asked
        text, err, calls = self.run_tool("obj_search", server_answer(), {"restricted": True, "apps": []}, lambda *a: ("{}", False))
        self.assertFalse([c for c in calls if c[0] == "relay"])
        self.assertEqual(json.loads(text)["keepersAsked"], [])
        # app_list fails: the tool still answers
        with patch.object(apps, "_call", lambda op, params: ({"addr": params["addr"], "level": 4}, None) if op == "obj_job_get" else ((server_answer(), None) if op != "app_list" else (None, "boom"))):
            text, err = apps.obj_search({"addr": CHAT})
        self.assertFalse(err)
        self.assertEqual(len(json.loads(text)["links"]), 2)


if __name__ == "__main__":
    unittest.main()
