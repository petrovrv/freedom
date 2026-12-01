"""toolbox 1.17.0: `apps.py catalog-bind --module files|web` (SPEC §3.4c п. 6.1). The host op and the keeper's action are replaced; nothing
leaves the machine."""
import json
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import apps  # noqa: E402

CHAT = "aiwb://env-a/co/chat/CHAT-20261201000000-AB12"


def cand(i, kind="file", n_ev=1, name=None, count=None, addr_null=()):
    evs = [{"id": "ev-%d-%d" % (i, j), "eventId": "e", "addr": None if j in addr_null else "%s/msg/%d" % (CHAT, j + 1), "quote": "q"} for j in range(n_ev)]
    return {"id": i, "kind": kind, "name": name or "name-%d.pdf" % i, "ambiguous": False, "count": count or n_ev, "chats": [], "evidence": evs}


class Source:
    """catalog_job_list by offset (the site pages by `offset`); records the requests."""

    def __init__(self, items, page=100):
        self.items, self.requests = items, []

    def call(self, op, params):
        self.requests.append((op, dict(params)))
        assert op == "catalog_job_list"
        kind = params["kind"]
        mine = [c for c in self.items if c["kind"] == kind]
        off, lim = params["offset"], params["limit"]
        chunk = mine[off:off + lim]
        return {"ok": True, "items": chunk, "more": off + lim < len(mine)}, None


class Keeper:
    def __init__(self, fail=False):
        self.sent, self.fail = [], fail

    def action(self, args):
        assert args["app"] in ("files", "web") and args["action"] == "catalog_bind"
        items = json.loads(args["args"]["items"])
        self.sent.append((args["app"], items, len(args["args"]["items"])))
        if self.fail:
            return "boom", True
        return json.dumps({"results": [], "counts": {"ok": len(items), "failed": 0, "dup": 0}}), False


class Tests(unittest.TestCase):
    def run_bind(self, module, items, limit=None, fail=False):
        src, kp = Source(items), Keeper(fail)
        out = apps.catalog_bind(module, limit, call=src.call, action=kp.action)
        return out, src, kp

    def test_kind_by_module_paging_and_the_item_shape(self):
        items = [cand(i) for i in range(1, 251)] + [cand(900 + i, kind="web") for i in range(3)]
        out, src, kp = self.run_bind("files", items)
        self.assertTrue(out["ok"])
        self.assertEqual((out["candidates"], out["evidence"], out["sent"]), (250, 250, 250))
        self.assertEqual([r[1]["offset"] for r in src.requests], [0, 100, 200])
        self.assertTrue(all(r[1]["kind"] == "file" and r[1]["evidence"] == 20 and r[1]["limit"] == 100 for r in src.requests))
        first = kp.sent[0][1][0]
        self.assertEqual(first, {"ev_id": "ev-1-0", "msg_addr": CHAT + "/msg/1", "kind": "file", "name": "name-1.pdf"})
        self.assertEqual(out["counts"]["ok"], 250)
        out, src, kp = self.run_bind("web", items)
        self.assertEqual((out["candidates"], kp.sent[0][0], kp.sent[0][1][0]["kind"]), (3, "web", "web"))

    def test_batches_stay_in_the_relay_limit(self):
        items = [cand(i, n_ev=20, name="n" * 100 + str(i)) for i in range(1, 60)]     # 1180 items, long names
        out, src, kp = self.run_bind("files", items)
        self.assertEqual(out["sent"], 59 * 20)
        self.assertGreater(len(kp.sent), 11)
        for _, batch, chars in kp.sent:
            self.assertLessEqual(len(batch), 100)
            self.assertLessEqual(chars, 65_536)
        self.assertEqual(sum(len(b) for _, b, _ in kp.sent), 59 * 20)

    def test_an_evidence_without_an_address_is_skipped_and_over_20_is_counted(self):
        items = [cand(1, n_ev=3, addr_null=(1,)), cand(2, n_ev=20, count=27)]
        out, src, kp = self.run_bind("files", items)
        self.assertEqual((out["evidence"], out["skipped_no_address"], out["skipped_over_20"], out["sent"]), (23, 1, 7, 22))
        self.assertNotIn(None, [i["msg_addr"] for _, b, _ in kp.sent for i in b])

    def test_limit_stops_early(self):
        out, src, kp = self.run_bind("files", [cand(i) for i in range(1, 40)], limit=5)
        self.assertEqual((out["candidates"], out["sent"]), (5, 5))

    def test_a_site_that_ignores_offset_does_not_loop(self):
        page = {"ok": True, "items": [cand(1), cand(2)], "more": True}
        calls = []

        def call(op, params):
            calls.append(params["offset"])
            return page, None
        out = apps.catalog_bind("files", None, call=call, action=Keeper().action)
        self.assertEqual((out["candidates"], len(calls)), (2, 2))

    def test_errors_are_data(self):
        out, _, _ = self.run_bind("files", [cand(1)], fail=True)
        self.assertEqual((out["ok"], out["sent"], out["errors"]), (True, 1, ["boom"]))
        out = apps.catalog_bind("files", None, call=lambda op, p: (None, "no AIWB_JOB_ID"), action=Keeper().action)
        self.assertFalse(out["ok"])
        out = apps.catalog_bind("files", None, call=lambda op, p: ({"ok": True}, None), action=Keeper().action)
        self.assertFalse(out["ok"])
        self.assertFalse(apps.catalog_bind("mail")["ok"])

    def test_the_route_is_looked_up_once_and_a_bad_count_is_harmless(self):   # review P3-14
        listing = {"apps": [{"app": "files", "actions": [{"op": "catalog_bind", "via": "home-relay", "outward": False}]}]}
        calls, relayed = [], []

        def fake_call(op, params):
            calls.append(op)
            return (listing, None) if op == "app_list" else (Source([dict(cand(i, n_ev=20), count="many") for i in range(1, 30)]).call(op, params))

        def fake_relay(app, action, params, outward=False):
            relayed.append((app, action, outward))
            return json.dumps({"counts": {"ok": len(json.loads(params["items"]))}}), False
        with patch.object(apps, "_call", fake_call), patch.object(apps, "_relay_action", fake_relay):
            out = apps.catalog_bind("files")
        self.assertTrue(out["ok"])
        self.assertGreater(len(relayed), 5)
        self.assertEqual(calls.count("app_list"), 1)                  # not once per batch
        self.assertEqual(out["skipped_over_20"], 0)
        self.assertTrue(all(r == ("files", "catalog_bind", False) for r in relayed))
        # a module that does not offer the action in this job: an error as data, nothing relayed
        with patch.object(apps, "_call", lambda op, p: ({"restricted": True, "apps": []}, None) if op == "app_list" else (Source([cand(1)]).call(op, p))),                 patch.object(apps, "_relay_action", fake_relay):
            relayed.clear()
            out = apps.catalog_bind("files")
        self.assertEqual((relayed, len(out["errors"])), ([], 1))

    def test_the_command_works_only_inside_a_job(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AIWB_JOB_ID", None)
            out = apps.catalog_bind("files")
        self.assertFalse(out["ok"])
        self.assertIn("AIWB_JOB_ID", out["error"])

    def test_cli(self):
        with patch.object(apps, "catalog_bind", return_value={"ok": True, "candidates": 0}) as cb, patch("builtins.print") as pr:
            self.assertEqual(apps._cli(["catalog-bind", "--module", "web", "--limit", "7"]), 0)
        cb.assert_called_once_with("web", 7)
        pr.assert_called_once()
        with self.assertRaises(SystemExit):
            apps._cli(["catalog-bind", "--module", "mail"])


if __name__ == "__main__":
    unittest.main()
