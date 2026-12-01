# SPDX-License-Identifier: AGPL-3.0-or-later
"""python modules/browser-tabs/tests/test_browser_tabs.py - checks of device/browser_tabs.py with a fake browser-agent
(no real browser, no CO) and of the page's row model (node)."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
SCRIPT = HERE / "device" / "browser_tabs.py"
fail = 0


def ok(name, cond):
    global fail
    fail += 0 if cond else 1
    print(("ok   " if cond else "FAIL ") + name)


FAKE = r'''
import json, sys
a = sys.argv[1:]
assert a[0] == "tab-admin"
if a[1] == "list":
    print(json.dumps({"ok": True, "running": True, "locksKnown": True, "tabs": [
        {"id": "AAAAAAAA11", "holder": "agent", "chat": "CHAT-20261130143009-BEGH", "free": False, "locked": False, "typed": True,
         "captchaPending": True, "site": "x.com", "url": "https://x.com/a", "title": "T"},
        {"id": "BBBBBBBB22", "holder": "user", "chat": None, "free": True, "locked": True}]}))
elif a[1] == "open":
    print(json.dumps({"ok": True, "running": True, "tabs": []}))
elif a[1] == "close" and a[2] == "BBBBBBBB22":
    print(json.dumps({"ok": False, "error": "tab_locked", "hint": "pinned"}))
elif a[1] in ("focus", "close"):
    print(json.dumps({"ok": True, a[1] + ("ed" if a[1] == "focus" else "d"): a[2]}))
'''


OWNER_CALLER = {"env": "owner-env", "email": "o@example.org", "role": "owner"}


def run(req, env, caller="owner"):
    """caller: the verified person the host would put into the request (K10b); None = an older host without the field."""
    e = dict(os.environ)
    e.update(env)
    req = dict(req)
    if caller is not None:
        req["caller"] = OWNER_CALLER if caller == "owner" else caller
    r = subprocess.run([sys.executable, "-I", str(SCRIPT)], input=json.dumps(req), capture_output=True, text=True,
                       encoding="utf-8", env=e, timeout=60)
    return r.returncode, (json.loads(r.stdout) if r.stdout.strip() else None), r.stderr


def main():
    global fail
    fail = 0
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        tools = t / "tools" / "browser-agent"
        tools.mkdir(parents=True)
        (tools / "browser-agent.py").write_text(FAKE, encoding="utf-8")
        (tools / "SKILL.md").write_text("---\nname: browser-agent\nversion: 0.18.3\n---\n", encoding="utf-8")
        # a workbench with the project of the chat
        wb = t / "drive" / "AI-Workbench"
        (wb / "projects" / "Freedom" / "chats" / "CHAT-20261130143009-BEGH").mkdir(parents=True)
        lad = t / "lad" / "AIWorkbench"
        lad.mkdir(parents=True)
        (lad / "install.json").write_text(json.dumps({"drive": {"root": str(t / "drive"), "workbench": "AI-Workbench"}}), encoding="utf-8")
        env = {"AIWB_TOOLS_DIR": str(t / "tools"), "LOCALAPPDATA": str(t / "lad"), "AIWB_CO_DIR": str(t / "co")}
        co = t / "co"
        co.mkdir()

        def device(role="owner", account="o@example.org", owner="o@example.org"):
            """device.json as the CO Desktop host writes it from its sign-in (not from the page)."""
            (co / "device.json").write_text(json.dumps({"role": role, "account": account, "ownerEmail": owner}), encoding="utf-8")
        device()
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env)
        ok("tabs listed with the project of the chat", code == 0 and r["ok"] and r["tabs"][0]["project"] == "Freedom" and r["tabs"][1]["project"] is None)
        code, r, _ = run({"kind": "op", "op": "ab_open", "args": {}}, env)
        ok("open answers the listing", r["ok"] and r["running"] is True)
        code, r, _ = run({"kind": "op", "op": "ab_focus", "args": {"id": "AAAAAAAA11"}}, env)
        ok("focus", r["ok"] and r["focused"] == "AAAAAAAA11")
        code, r, _ = run({"kind": "op", "op": "ab_close", "args": {"id": "AAAAAAAA11"}}, env)
        ok("close", r["ok"] and r["closed"] == "AAAAAAAA11")
        code, r, _ = run({"kind": "op", "op": "ab_close", "args": {"id": "BBBBBBBB22"}}, env)
        ok("a locked tab is refused by the tool", r["ok"] is False and r["error"] == "tab_locked")
        # gate: close only through a browser-agent that has the guards (0.18.3+); focus still works with an older one
        (tools / "SKILL.md").write_text("---\nname: browser-agent\nversion: 0.18.2\n---\n", encoding="utf-8")
        code, r, _ = run({"kind": "op", "op": "ab_close", "args": {"id": "AAAAAAAA11"}}, env)
        ok("close refused with browser-agent older than 0.18.3", r["ok"] is False and r["error"] == "browser_agent_old")
        code, r, _ = run({"kind": "op", "op": "ab_focus", "args": {"id": "AAAAAAAA11"}}, env)
        ok("focus works with an older browser-agent", r["ok"] and r["focused"] == "AAAAAAAA11")
        (tools / "SKILL.md").unlink()
        code, r, _ = run({"kind": "op", "op": "ab_close", "args": {"id": "AAAAAAAA11"}}, env)
        ok("close refused when the browser-agent version is unknown", r["error"] == "browser_agent_old")
        (tools / "SKILL.md").write_text("---\nname: browser-agent\nversion: 0.19.0\n---\n", encoding="utf-8")
        code, r, _ = run({"kind": "op", "op": "ab_close", "args": {"id": "AAAAAAAA11"}}, env)
        ok("close with a newer browser-agent", r["ok"] and r["closed"] == "AAAAAAAA11")
        for bad in ("", "../x", "a b", "x" * 80, 5, None):
            code, r, _ = run({"kind": "op", "op": "ab_close", "args": {"id": bad}}, env)
            ok("bad id refused: %r" % (bad,), r["ok"] is False and r["error"] == "bad_id")
        code, r, _ = run({"kind": "op", "op": "rm_rf", "args": {}}, env)
        ok("unknown op", r["error"] == "op_unknown")
        device(role="member", account="m@example.org")
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env)
        ok("a member's Desktop is refused", r == {"ok": False, "error": "not_owner"})
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {"env": "owner-env", "role": "owner", "account": "o@example.org"}}, env)
        ok("what the page sends in args cannot make a member the owner", r["error"] == "not_owner")
        device(role="owner", account="m@example.org", owner="o@example.org")
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env)
        ok("owner role with another account is refused", r["error"] == "not_owner")
        device(account="", owner="")
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env)
        ok("empty account is refused", r["error"] == "not_owner")
        (co / "device.json").unlink()
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env)
        ok("no device.json is refused", r["error"] == "not_owner")
        device()
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env)
        ok("the owner's Desktop passes", r["ok"] is True)
        # K10b: the host's verified caller (request field, not args) is the first check; device.json the second
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env, caller=None)
        ok("an older host sends no caller -> refused", r == {"ok": False, "error": "not_owner"})
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {"caller": {"env": "owner-env", "email": "o@example.org", "role": "owner"}}}, env, caller=None)
        ok("a caller smuggled in args is not the host's caller", r["error"] == "not_owner")
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env, caller={"env": "member-env", "email": "m@example.org", "role": "member"})
        ok("a verified member caller is refused (owner's device.json does not help)", r["error"] == "not_owner")
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, env, caller={"role": "owner"})
        ok("a caller without env is refused", r["error"] == "not_owner")
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, dict(env, AIWB_CALLER_ROLE="member"))
        ok("the environment role must agree with the request caller", r["error"] == "not_owner")
        code, r, _ = run({"kind": "op", "op": "ab_tabs", "args": {}}, dict(env, AIWB_CALLER_ROLE="owner"))
        ok("verified owner caller and owner device pass", r["ok"] is True)

    node = shutil.which("node")
    if node:
        js = r'''
    const fs=require('fs');global.window={__AB_TEST:{}};global.document={getElementById:()=>({}),hidden:false};
    eval(fs.readFileSync(process.argv[1],'utf8'));
    const m=window.__AB_TEST.rowModel;
    const a=m({holder:'agent',free:false,chat:'CHAT-20261130143009-BEGH',project:'Freedom',typed:true,captchaPending:true,locked:false,title:'<b>x</b>',url:'https://a/b'});
    const l=m({holder:'user',free:true,locked:true,chat:null,site:'s.com'});
const u=m({holder:'user',free:true,locked:null});
const w=m({holder:'agent',free:false,locked:false});
const f=m({holder:'agent',free:true,locked:false});
const k=m({holder:'kept',free:true,locked:false});
    const out={a_chat:a.chat&&a.chat.projectId,a_badges:a.badges.map(b=>b.t).join('|'),a_close:a.canClose,a_note:a.note,a_title:a.title,l_close:l.canClose,l_title:l.title,
     e1:window.__AB_TEST.errText({error:'tab_locked'}).includes('pinned'),
 u_close:u.canClose,w_close:w.canClose,f_close:f.canClose,k_close:k.canClose,k_note:k.note,e2:window.__AB_TEST.errText({error:'locks_unknown'}).includes('unknown'),e3:window.__AB_TEST.errText({error:'agent_busy'}).includes('working')};
    console.log(JSON.stringify(out));
    '''
        r = subprocess.run([node, "-e", js, str(HERE / "ui" / "app.js")], capture_output=True, text=True, timeout=30)
        o = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 else {}
        ok("page: chat link needs a project", o.get("a_chat") == "Freedom")
        ok("page: badges of an agent tab", "agent working" in o.get("a_badges", "") and "captcha" in o["a_badges"] and "typed" in o["a_badges"])
        ok("page: typed text warned before close", "lost" in o.get("a_note", ""))
        ok("page: pinned tab cannot be closed", o.get("a_close") is False and o.get("l_close") is False)
        ok("page: title is plain text", o.get("a_title") == "<b>x</b>" and o.get("l_title") == "s.com")
        ok("page: tab_locked wording", o.get("e1") is True)
        ok("page: unknown lock cannot be closed", o.get("u_close") is False)
        ok("page: tab of a working agent cannot be closed, a finished one can", o.get("w_close") is False and o.get("f_close") is True)
        ok("page: kept drafts warn before close", o.get("k_close") is True and "drafts" in o.get("k_note", ""))
        ok("page: refusal wording", o.get("e2") is True and o.get("e3") is True)

        if node:
            r = subprocess.run([node, str(HERE / "tests" / "page_access.js"), str(HERE / "ui" / "app.js")], capture_output=True, text=True, timeout=60)
            a = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 else {}
            ok("page: a member's context sends no device op, whatever is clicked (Refresh, Open, tabs, chat)",
               all(a.get(k, {}).get("calls") == [] and a[k]["initial"] == [] and a[k]["refreshDisabled"] is True for k in ("member", "unknown", "string")))
            ok("page: the owner's context loads once and Refresh works", a.get("owner", {}).get("initial") == ["ab_tabs"] and a["owner"]["ownerRefreshSent"] is True)
            ok("page: a not_owner answer closes access, later clicks send nothing, Refresh is disabled",
               a.get("revoked", {}).get("afterRevoke") == 0 and a["revoked"]["refreshDisabled"] is True)
    else:
        print("skip page tests (no node)")
    return fail


def test_device():
    assert main() == 0


if __name__ == "__main__":
    sys.exit(1 if main() else 0)
