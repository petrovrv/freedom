"""A new version of a module with home-relay actions needs its hub handler redeployed (pinned version on the hub)."""
import json
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import freedom_modules as fm  # noqa: E402

M = {"id": "demo", "version": "1.1.0", "provides": {"actions": [{"op": "read", "via": "demo-relay", "outward": False}]}}


class HubRedeploy(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        (self.root / "home" / "hub").mkdir(parents=True)
        (self.root / "home" / "hub" / "test_democtl.py").write_text("relayctl.register(\n", encoding="utf-8")
        self.ctl = self.root / "home" / "hub" / "democtl.py"
        self.ctl.write_text("failed = relayctl.register(args, 'demo', HANDLER)\n", encoding="utf-8")

    def test_new_version_says_redeploy_needed(self):
        with mock.patch("sys.stderr"):
            r = fm.hub_redeploy(self.root, M, {"version": "1.0.0"}, run_it=False)
        self.assertIn("democtl.py", r["needed"])
        self.assertTrue(r["needed"].endswith(" deploy"))

    def test_same_version_or_no_relay_actions_is_quiet(self):
        self.assertEqual(fm.hub_redeploy(self.root, M, {"version": "1.1.0"}, run_it=False), {})
        self.assertEqual(fm.hub_redeploy(self.root, dict(M, provides={}), None, run_it=False), {})
        self.ctl.unlink()
        self.assertEqual(fm.hub_redeploy(self.root, M, None, run_it=False), {})

    def test_hub_deploy_runs_module_script(self):
        done = mock.Mock(returncode=0, stdout='{"deployed": "demo"}', stderr="")
        with mock.patch.object(fm.subprocess, "run", return_value=done) as run:
            r = fm.hub_redeploy(self.root, M, {"version": "1.0.0"}, run_it=True)
        self.assertEqual(run.call_args[0][0][1:], [str(self.ctl), "deploy"])
        self.assertTrue(r["ok"])

    def test_hub_deploy_retry_runs_although_server_has_this_version(self):
        done = mock.Mock(returncode=0, stdout="ok", stderr="")
        with mock.patch.object(fm.subprocess, "run", return_value=done) as run:
            r = fm.hub_redeploy(self.root, M, {"version": "1.1.0"}, run_it=True)
        run.assert_called_once()
        self.assertTrue(r["ok"])

    def test_hub_deploy_timeout_is_a_result_not_a_crash(self):
        with mock.patch.object(fm.subprocess, "run", side_effect=fm.subprocess.TimeoutExpired("x", 600)):
            r = fm.hub_redeploy(self.root, M, {"version": "1.0.0"}, run_it=True)
        self.assertFalse(r["ok"])
        self.assertIn("TimeoutExpired", r["error"])


class StaleRows(unittest.TestCase):
    def test_pinned_version_against_manifest(self):
        sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "modules" / "home-relay" / "home" / "hub"))
        import relayctl
        with tempfile.TemporaryDirectory() as t:
            root = pathlib.Path(t)
            for mid, ver in (("a", "2.0.0"), ("b", "1.0.0")):
                (root / mid / "home").mkdir(parents=True)
                (root / mid / "module.json").write_text(json.dumps({"id": mid, "version": ver}), encoding="utf-8")
                (root / mid / "home" / "ctl.py").write_text("relayctl.register(a)\n", encoding="utf-8")
            rows = {r["module"]: r for r in relayctl.stale_rows({
                "a": {"agentActions": {"x": {"version": "1.0.0"}}},
                "b": {"agentActions": {"x": {"version": "1.0.0"}}, "outwardActions": {}},
                "c": {}, "d": None}, root)}
        self.assertEqual(rows["a"]["state"], "stale")
        self.assertIn("ctl.py", rows["a"]["fix"])
        self.assertEqual(rows["b"]["state"], "ok")
        self.assertEqual(rows["c"]["state"], "unknown_module")
        self.assertEqual(rows["d"]["state"], "unreadable")


if __name__ == "__main__":
    unittest.main()
