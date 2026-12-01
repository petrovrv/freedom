# SPDX-License-Identifier: AGPL-3.0-or-later
"""Device part of the browser-tabs module (ext/1 device ops, run by CO Desktop on the home PC).

Stdin: one JSON request {"ext":1,"kind":"op","op","args","stateDir",...}; stdout: the answer (JSON).
Everything goes through the library tool browser-agent 0.18.0+ (`tab-admin list|open|focus|close`, straight over CDP,
no session needed): this script only adds the project of each tab's chat (found in the workbench folders) so the page can
open the chat. Nothing is stored and nothing leaves the computer except what the page shows the person: tab id, site,
URL without query, title, chat id, holder, lock, captcha, expiry. Page content is never read.
Every op needs the host's verified caller to be the owner (request field caller, K10b) and the owner's own CO Desktop (device.json),
else {error: not_owner}.
Finding the tool: AIWB_TOOLS_DIR, C:\\AIWorkbench\\tools, <drive>\\AI-Workbench\\tools (via install.json).
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ID_RE = re.compile(r"^[A-Za-z0-9]{8,64}$")
CHAT_RE = re.compile(r"^CHAT-\d{14}-[0-9A-Z]{4}$")
TIMEOUT = 40
CLOSE_MIN = (0, 18, 3)  # browser-agent with the pinned-tab and working-agent guards of tab-admin close


class Fail(Exception):
    pass


def owner_caller(req):
    """The host's verified person (K10b): request field "caller" {env, email, role}, put there by CO Desktop after it checked the
    Google token of the calling CO Web window - never from args. A host without it (older than K10b) sends no such field:
    refused. AIWB_CALLER_ROLE, when set, must agree."""
    c = req.get("caller")
    if not isinstance(c, dict) or c.get("role") != "owner" or not c.get("env"):
        return False
    return os.environ.get("AIWB_CALLER_ROLE", "owner") == "owner"


def owner_device():
    """Second check: the PC is the owner's own CO Desktop: %LOCALAPPDATA%\\CO\\device.json (written by the host from its Google
    sign-in) has role "owner" and an account equal to its ownerEmail. AIWB_CO_DIR overrides the folder (tests)."""
    d = Path(os.environ.get("AIWB_CO_DIR") or Path(os.environ.get("LOCALAPPDATA", "")) / "CO")
    try:
        st = json.loads((d / "device.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return False
    if not isinstance(st, dict):
        return False
    acc, own = str(st.get("account") or "").strip().lower(), str(st.get("ownerEmail") or "").strip().lower()
    return st.get("role") == "owner" and bool(acc) and acc == own


def workbench():
    f = Path(os.environ.get("LOCALAPPDATA", "")) / "AIWorkbench" / "install.json"
    try:
        d = json.loads(f.read_text(encoding="utf-8")).get("drive") or {}
    except (OSError, ValueError):
        d = {}
    root, wb = d.get("root"), d.get("workbench") or "AI-Workbench"
    return Path(root) / wb if root else None


def tool_dir(name):
    cands = []
    if os.environ.get("AIWB_TOOLS_DIR"):
        cands.append(Path(os.environ["AIWB_TOOLS_DIR"]))
    cands.append(Path("C:/AIWorkbench/tools"))
    wb = workbench()
    if wb:
        cands.append(wb / "tools")
    for c in cands:
        if (c / name).is_dir():
            return c / name
    return None


def project_of(chat):
    """Project folder name of a chat id (projects/<project>/chats/<chat>), or None."""
    wb = workbench()
    if not wb or not isinstance(chat, str) or not CHAT_RE.match(chat):
        return None
    try:
        for p in (wb / "projects").iterdir():
            if (p / "chats" / chat).is_dir():
                return p.name
    except OSError:
        pass
    return None


def tool_version(d):
    """Version of a library tool from the front matter of its SKILL.md, or None."""
    try:
        for line in (d / "SKILL.md").read_text(encoding="utf-8").splitlines()[:30]:
            m = re.match(r"^version:\s*(\d+)\.(\d+)\.(\d+)\s*$", line.strip())
            if m:
                return tuple(int(x) for x in m.groups())
    except OSError:
        pass
    return None


def tab_admin(action, tab_id=None):
    d = tool_dir("browser-agent")
    if not d:
        raise Fail("browser-agent tool not found on this computer")
    if action == "close":
        v = tool_version(d)
        if v is None or v < CLOSE_MIN:
            # an older tab-admin close lacks the pinned-tab and working-agent guards: never close through it
            return {"ok": False, "error": "browser_agent_old", "hint": "update the library tool browser-agent to 0.18.3+"}
    cmd = [sys.executable, "-I", str(d / "browser-agent.py"), "tab-admin", action]
    if tab_id:
        cmd.append(tab_id)
    flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=TIMEOUT, creationflags=flags)
    except subprocess.TimeoutExpired:
        raise Fail("the CO browser did not answer in time")
    try:
        res = json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        res = None
    if not isinstance(res, dict):
        raise Fail("browser-agent has no tab-admin (update it to 0.18.0): " + (r.stderr or r.stdout).strip()[-160:])
    return res


def listing(res):
    tabs = res.get("tabs") if isinstance(res.get("tabs"), list) else []
    cache = {}
    for t in tabs:
        c = t.get("chat")
        if c and c not in cache:
            cache[c] = project_of(c)
        t["project"] = cache.get(c) if c else None
    return {"ok": True, "running": bool(res.get("running")), "locksKnown": bool(res.get("locksKnown")), "tabs": tabs}


def op_tabs(req, a):
    res = tab_admin("list")
    if not res.get("ok"):
        return {"ok": False, "error": res.get("error") or "list_failed"}
    return listing(res)


def op_open(req, a):
    res = tab_admin("open")
    if not res.get("ok"):
        return {"ok": False, "error": res.get("error") or "open_failed", "hint": res.get("message")}
    return listing(res)


def one(action, key):
    def op(req, a):
        tid = a.get("id")
        if not isinstance(tid, str) or not ID_RE.match(tid):
            return {"ok": False, "error": "bad_id"}
        res = tab_admin(action, tid)
        return {"ok": bool(res.get("ok")), key: res.get(key), "error": res.get("error"), "hint": res.get("hint")}
    return op


OPS = {"ab_tabs": op_tabs, "ab_open": op_open, "ab_focus": one("focus", "focused"), "ab_close": one("close", "closed")}


def main():
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        req = {}
    a = req.get("args") if isinstance(req.get("args"), dict) else {}
    f = OPS.get(req.get("op")) if req.get("kind") == "op" else None
    try:
        if f and not (owner_caller(req) and owner_device()):
            res = {"ok": False, "error": "not_owner"}
        else:
            res = f(req, a) if f else {"ok": False, "error": "op_unknown"}
    except Fail as e:
        res = {"ok": False, "error": str(e)}
    except OSError as e:
        res = {"ok": False, "error": "could not run browser-agent: " + str(e)}
    print(json.dumps(res, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
