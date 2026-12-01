# SPDX-License-Identifier: AGPL-3.0-or-later
"""python modules/whatsapp-app/tests/test_whatsapp_app.py - checks of device/whatsapp_app.py against a fake wa-agent folder and a
fake browser-agent (no WhatsApp, no browser), and of the page's pure parts (node)."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
SCRIPT = HERE / "device" / "whatsapp_app.py"
fail = 0


def ok(name, cond):
    global fail
    fail += 0 if cond else 1
    print(("ok   " if cond else "FAIL ") + name)


FAKE_BA = """
import json, os, sys
TABS = [{"id": "WWWWWWWW11", "site": "web.whatsapp.com"}] if not os.path.exists(os.path.join(os.path.dirname(__file__), "nowa")) else []
a = sys.argv[1:]
assert a[0] == "tab-admin"
if a[1] == "list" and os.path.exists(os.path.join(os.path.dirname(__file__), "listfail")):
    print(json.dumps({"ok": False, "error": "cdp_down"}))
elif a[1] == "list":
    print(json.dumps({"ok": True, "running": True, "tabs": TABS}))
elif a[1] == "open-wa":
    open(os.path.join(os.path.dirname(__file__), "opened.log"), "a").write("open-wa\\n")
    print(json.dumps({"ok": True, "opened": "NEWTAB"}))
elif a[1] == "snapshot":
    print(json.dumps({"ok": False, "error": "never"}))
elif a[1] == "focus":
    print(json.dumps({"ok": True, "focused": a[2]}))
"""

PAGE_JS = """
const fs=require('fs');global.window={__WA_TEST:{}};global.document={getElementById:()=>({}),hidden:false};
eval(fs.readFileSync(process.argv[1],'utf8'));
const T=window.__WA_TEST;
console.log(JSON.stringify({
 none:T.serviceLine({installed:false}).ok,
 down:T.serviceLine({installed:true,service:{alive:false,state:'ready'}}).text,
 up:T.serviceLine({installed:true,service:{alive:true,state:'ready',me:'…3550'},last24h:1}).text,
 qr:T.serviceLine({installed:true,service:{alive:true,state:'qr'}}).ok,
}));
"""


OWNER_CALLER = {"env": "owner-env", "email": "o@example.org", "role": "owner"}


def run(req, env, caller="owner"):
    """caller: the verified person the host would put into the request (K10b); None = an older host without the field."""
    e = dict(os.environ)
    e.update(env)
    req = dict(req)
    if caller is not None:
        req["caller"] = OWNER_CALLER if caller == "owner" else caller
    r = subprocess.run([sys.executable, "-I", str(SCRIPT)], input=json.dumps(req), capture_output=True, text=True,
                       encoding="utf-8", env=e, timeout=120)
    return json.loads(r.stdout) if r.stdout.strip() else None


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def main():
    global fail
    fail = 0
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        lad = t / "lad"
        (lad / "AIWorkbench").mkdir(parents=True)
        wb = t / "drive" / "AI-Workbench"
        (wb / "projects" / "Home" / "chats" / "CHAT-20261130143009-BEGH").mkdir(parents=True)
        (lad / "AIWorkbench" / "install.json").write_text(json.dumps({"drive": {"root": str(t / "drive"), "workbench": "AI-Workbench"}}), encoding="utf-8")
        wa = t / "wa"
        (wa / "state").mkdir(parents=True)
        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]
        (wa / "state" / "status.json").write_text(json.dumps({"state": "ready", "me": "380976803550", "port": port}), encoding="utf-8")
        (wa / "config.json").write_text(json.dumps({"assistant": "A", "chat": "CHAT-20261130143009-BEGH"}), encoding="utf-8")
        now = datetime.now(timezone.utc)
        long_text = "x" * 300 + "\nSECRET-TAIL"
        rows = [{"t": iso(now - timedelta(days=3)), "name": "Old", "contact": True, "text": "old"},
                {"t": iso(now - timedelta(minutes=5)), "name": "Anna", "number": "3247", "contact": True, "group": False, "family": "someone",
                 "from": "3247@c.us", "text": long_text},
                {"t": iso(now - timedelta(minutes=1)), "name": "", "number": "32471234567", "contact": False, "group": True, "type": "image", "text": ""}]
        (wa / "state" / "inbox.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\nnot json\n", encoding="utf-8")
        tools = t / "tools" / "browser-agent"
        tools.mkdir(parents=True)
        (tools / "browser-agent.py").write_text(FAKE_BA, encoding="utf-8")
        env = {"AIWB_WA_AGENT_DIR": str(wa), "AIWB_TOOLS_DIR": str(t / "tools"), "LOCALAPPDATA": str(lad), "AIWB_CO_DIR": str(t / "co")}
        co = t / "co"
        co.mkdir()

        def device(role="owner", account="o@example.org", owner="o@example.org"):
            """device.json as the CO Desktop host writes it from its sign-in (not from the page)."""
            (co / "device.json").write_text(json.dumps({"role": role, "account": account, "ownerEmail": owner}), encoding="utf-8")
        device()

        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("state ok and alive by the service port", r["ok"] and r["installed"] and r["service"]["alive"] is True)
        ok("own number is masked", r["service"]["me"] == "…3550" and "380976803550" not in json.dumps(r))
        ok("last 24 h counted without the old one", r["last24h"] == 2)
        ok("newest first, broken line skipped", [m["name"] for m in r["messages"]][:2] == ["…4567", "Anna"] and len(r["messages"]) == 3)
        pv = [m for m in r["messages"] if m["name"] == "Anna"][0]["preview"]
        ok("preview is 80 characters, one line, no tail", len(pv) == 80 and "SECRET-TAIL" not in json.dumps(r) and "\n" not in pv)
        ok("no message ids or addresses leave", "3247@c.us" not in json.dumps(r))
        ok("media without text shows its kind", [m for m in r["messages"] if m["group"]][0]["preview"] == "[image]")
        ok("chat found in the workbench", r["chat"] == {"chatId": "CHAT-20261130143009-BEGH", "projectId": "Home"})
        srv.close()
        r2 = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("service port closed -> not alive", r2["service"]["alive"] is False)
        r3 = run({"kind": "op", "op": "wa_app_state", "args": {}}, dict(env, AIWB_WA_AGENT_DIR=str(t / "nope")))
        ok("no wa-agent folder -> not installed", r3 == {"ok": True, "installed": False})
        bad = t / "wa-bad"
        shutil.copytree(wa, bad)
        (bad / "state" / "inbox.jsonl").unlink()
        (bad / "state" / "inbox.jsonl").mkdir()  # cannot be opened as a file: an I/O error, not an empty inbox
        r4 = run({"kind": "op", "op": "wa_app_state", "args": {}}, dict(env, AIWB_WA_AGENT_DIR=str(bad)))
        ok("unreadable inbox -> error, not 'no messages'", r4["ok"] is False and "inbox" in r4["error"])
        (bad / "state" / "inbox.jsonl").rmdir()
        r5 = run({"kind": "op", "op": "wa_app_state", "args": {}}, dict(env, AIWB_WA_AGENT_DIR=str(bad)))
        ok("missing inbox -> no messages", r5["ok"] is True and r5["messages"] == [])
        r = run({"kind": "op", "op": "wa_app_personal", "args": {}}, env)
        ok("personal tab seen", r == {"ok": True, "open": True})
        r = run({"kind": "op", "op": "wa_app_personal_open", "args": {}}, env)
        ok("personal open focuses the existing tab", r["ok"] and r["how"] == "focused")
        r = run({"kind": "op", "op": "send", "args": {}}, env)
        ok("no send op exists", r["error"] == "op_unknown")
        ok("a nameless sender is shown masked", [m for m in run({"kind": "op", "op": "wa_app_state", "args": {}}, env)["messages"] if m["group"]][0]["name"] == "…4567"
           and "32471234567" not in json.dumps(run({"kind": "op", "op": "wa_app_state", "args": {}}, env)))
        (tools / "nowa").write_text("", encoding="utf-8")
        r = run({"kind": "op", "op": "wa_app_personal_open", "args": {}}, env)
        ok("no tab -> the fixed address is opened by open-wa, nothing is read", r == {"ok": True, "how": "opened", "error": None})
        device(role="member", account="m@example.org")
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("a member's Desktop is refused", r == {"ok": False, "error": "not_owner"})
        r = run({"kind": "op", "op": "wa_app_state", "args": {"env": "owner-env", "role": "owner", "account": "o@example.org"}}, env)
        ok("what the page sends in args cannot make a member the owner", r["error"] == "not_owner")
        device(role="owner", account="m@example.org", owner="o@example.org")
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("owner role with another account is refused", r["error"] == "not_owner")
        device(account="", owner="")
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("empty account is refused", r["error"] == "not_owner")
        (co / "device.json").unlink()
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("no device.json is refused", r["error"] == "not_owner")
        device()
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("the owner's Desktop passes", r["ok"] is True)
        # K10b: the host's verified caller (request field, not args) is the first check; device.json the second
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env, caller=None)
        ok("an older host sends no caller -> refused", r == {"ok": False, "error": "not_owner"})
        r = run({"kind": "op", "op": "wa_app_state", "args": {"caller": {"env": "owner-env", "email": "o@example.org", "role": "owner"}}}, env, caller=None)
        ok("a caller smuggled in args is not the host's caller", r["error"] == "not_owner")
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env, caller={"env": "member-env", "email": "m@example.org", "role": "member"})
        ok("a verified member caller is refused (owner's device.json does not help)", r["error"] == "not_owner")
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env, caller={"role": "owner"})
        ok("a caller without env is refused", r["error"] == "not_owner")
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, dict(env, AIWB_CALLER_ROLE="member"))
        ok("the environment role must agree with the request caller", r["error"] == "not_owner")
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, dict(env, AIWB_CALLER_ROLE="owner"))
        ok("verified owner caller and owner device pass", r["ok"] is True)

        # the 24 h count does not depend on the size of the file tail (it used to count the last 400 lines / 256 KB only)
        big = t / "wa_big"
        (big / "state").mkdir(parents=True)
        (big / "state" / "status.json").write_text(json.dumps({"state": "ready", "port": 1}), encoding="utf-8")
        rows = [{"t": iso(now - timedelta(days=2, seconds=i)), "name": "Old", "text": "o" * 400} for i in range(300, 0, -1)]
        rows += [{"t": iso(now - timedelta(hours=20) + timedelta(seconds=i)), "name": "N%d" % i, "contact": True, "text": "x" * 600} for i in range(2500)]
        (big / "state" / "inbox.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        ok("test file is bigger than the old 256 KiB tail", (big / "state" / "inbox.jsonl").stat().st_size > 1_500_000)
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, dict(env, AIWB_WA_AGENT_DIR=str(big)))
        ok("2500 messages in 24 h are all counted, not capped", r["last24h"] == 2500 and r["last24hAtLeast"] is False)
        ok("the 12 newest come first", [m["name"] for m in r["messages"]][:2] == ["N2499", "N2498"] and len(r["messages"]) == 12)
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, dict(env, AIWB_WA_AGENT_DIR=str(big), AIWB_WA_MAX_SCAN="1000"))
        ok("hitting the scan ceiling is reported as at least N", r["last24h"] == 1000 and r["last24hAtLeast"] is True)
        r = run({"kind": "op", "op": "wa_app_state", "args": {}}, env)
        ok("a small file is not reported as capped", r["last24hAtLeast"] is False)
        # a failed tab listing is an error, never "not open" and never a second tab
        (tools / "listfail").write_text("", encoding="utf-8")
        (tools / "nowa").write_text("", encoding="utf-8")
        log = tools / "opened.log"
        if log.exists():
            log.unlink()
        r = run({"kind": "op", "op": "wa_app_personal", "args": {}}, env)
        ok("listing failure -> error, not 'closed'", r["ok"] is False and "cdp_down" in r["error"] and "open" not in r)
        r = run({"kind": "op", "op": "wa_app_personal_open", "args": {}}, env)
        ok("listing failure -> no new tab is opened", r["ok"] is False and "cdp_down" in r["error"] and not log.exists())
        (tools / "listfail").unlink()

    node = shutil.which("node")
    if node:
        r = subprocess.run([node, "-e", PAGE_JS, str(HERE / "ui" / "app.js")], capture_output=True, text=True, timeout=30)
        o = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 else {}
        ok("page: not set up", o.get("none") is False)
        ok("page: stopped service named", "not running" in o.get("down", ""))
        ok("page: connected line", o.get("up") == "Connected as …3550 · 1 message in 24 h")
        ok("page: qr is not ok", o.get("qr") is False)

        if node:
            r = subprocess.run([node, str(HERE / "tests" / "page_access.js"), str(HERE / "ui" / "app.js")], capture_output=True, text=True, timeout=60)
            a = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 else {}
            ok("page: a member's context sends no device op, whatever is clicked (Refresh, Open, tabs, chat)",
               all(a.get(k, {}).get("calls") == [] and a[k]["initial"] == [] and a[k]["refreshDisabled"] is True for k in ("member", "unknown", "string")))
            ok("page: the owner's context loads once and Refresh works", a.get("owner", {}).get("initial") == ["wa_app_state"] and a["owner"]["ownerRefreshSent"] is True)
            ok("page: a not_owner answer closes access, later clicks send nothing, Refresh is disabled",
               a.get("revoked", {}).get("afterRevoke") == 0 and a["revoked"]["refreshDisabled"] is True)
    else:
        print("skip page tests (no node)")
    return fail


def test_device():
    assert main() == 0


if __name__ == "__main__":
    sys.exit(1 if main() else 0)
