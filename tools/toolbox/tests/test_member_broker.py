"""toolbox 1.18.0: a household member's job reaches db.php through Bridge's app pipe, never through the host key."""
import io
import json
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import apps  # noqa: E402


class FakePipe(io.RawIOBase):
    """Stands for \\\\.\\pipe\\NAME: records the request line, answers one line."""

    def __init__(self, answer):
        self.sent = b""
        self.out = io.BytesIO((json.dumps(answer) + "\n").encode("utf-8"))

    def write(self, b):
        self.sent += bytes(b)
        return len(b)

    def read(self, n=-1):
        return self.out.read(n)

    def readable(self):
        return True

    def writable(self):
        return True


MEMBER = {"AIWB_JOB_ID": "JOB-1", "AIWB_JOB_ROLE": "member", "AIWB_APP_PIPE": "AIWorkbench.Bridge.Apps.h",
          "AIWB_JOB_NONCE": "n0nce"}


@unittest.skipUnless(os.name == "nt", "Windows named pipe path")
class MemberBroker(unittest.TestCase):
    def run_call(self, env, answer, op="app_list", params=None):
        pipe = FakePipe(answer)
        opened = []

        def fake_open(path, *a, **k):
            opened.append(path)
            return pipe

        def no_key():
            raise AssertionError("member job must not read the host key")

        with patch.dict(os.environ, env, clear=True), patch.object(apps, "open", fake_open, create=True), \
                patch.object(apps, "_key", no_key), patch.object(apps.urllib.request, "urlopen", side_effect=AssertionError("no direct HTTP")):
            res = apps._call(op, params or {})
        return res, opened, pipe

    def test_sends_job_nonce_and_returns_body(self):
        (res, err), opened, pipe = self.run_call(MEMBER, {"status": 200, "body": {"apps": [{"app": "settings"}]}},
                                                 "app_action", {"app": "settings", "action": "x", "args": {}})
        self.assertIsNone(err)
        self.assertEqual(res, {"apps": [{"app": "settings"}]})
        self.assertEqual(opened, [r"\\.\pipe\AIWorkbench.Bridge.Apps.h"])
        sent = json.loads(pipe.sent.decode("utf-8"))
        self.assertEqual(sent, {"jobId": "JOB-1", "nonce": "n0nce", "op": "app_action",
                                "params": {"app": "settings", "action": "x", "args": {}}})
        self.assertTrue(pipe.sent.endswith(b"\n"))

    def test_refusal_keeps_http_shape(self):
        (res, err), _, _ = self.run_call(MEMBER, {"status": 404, "error": "{\"error\":\"no object\"}"}, "obj_job_get", {"addr": "aiwb://x"})
        self.assertIsNone(res)
        self.assertIn("HTTP 404", err)   # _obj maps HTTP 404 to "no object that this job may see"
        self.assertIn("no object", err)

    def test_forbidden(self):
        (res, err), _, _ = self.run_call(MEMBER, {"status": 403, "error": "not a running job of this host"})
        self.assertIsNone(res)
        self.assertIn("HTTP 403", err)

    def test_member_without_pipe_is_clear(self):
        env = {k: v for k, v in MEMBER.items() if k != "AIWB_APP_PIPE"}
        (res, err), opened, _ = self.run_call(env, {"status": 200, "body": {}})
        self.assertIsNone(res)
        self.assertIn("Bridge 1.25.0", err)
        self.assertEqual(opened, [])

    def test_owner_does_not_use_pipe(self):
        with patch.dict(os.environ, {"AIWB_JOB_ID": "JOB-2", "AIWB_JOB_ROLE": "owner"}, clear=True), \
                patch.object(apps, "_broker_call", side_effect=AssertionError("owner must not use the pipe")), \
                patch.object(apps, "_endpoint", return_value="http://127.0.0.1:9/db.php"), \
                patch.object(apps, "_key", return_value="k"):
            res, err = apps._call("app_list", {})
        self.assertIsNone(res)
        self.assertIn("not reachable", err)


if __name__ == "__main__":
    unittest.main()
