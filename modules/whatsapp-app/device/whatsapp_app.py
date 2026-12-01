# SPDX-License-Identifier: AGPL-3.0-or-later
"""Device part of the whatsapp-app module (ext/1 device ops, run by CO Desktop on the home PC).

Stdin: one JSON request {"ext":1,"kind":"op","op","args","stateDir",...}; stdout: the answer (JSON).
  wa_app_state          Jarvis (the workbench's own WhatsApp account, service of the module `whatsapp`): is the service up,
                        its state, the last incoming messages with a SHORT preview (80 characters, the same text the owner's
                        pushes show) read from the wa-agent folder of this computer; counts of the last 24 h.
  wa_app_personal       is the owner's WhatsApp Web open in the CO browser (a tab of web.whatsapp.com exists)? Only yes/no.
  wa_app_personal_open  bring that tab to the front, or open the fixed address https://web.whatsapp.com/ in a new tab (browser-agent
                        tab-admin open-wa: no snapshot, no session; agents prepare drafts there later and never send). The personal
                        conversations are not read here.
Every op needs the host's verified caller to be the owner (request field caller, K10b) and the owner's own CO Desktop (device.json),
else {error: not_owner}.
Nothing is stored and nothing goes to the server. Tools: AIWB_TOOLS_DIR, C:\\AIWorkbench\\tools, <drive>\\AI-Workbench\\tools.
Jarvis data: AIWB_WA_AGENT_DIR or %LOCALAPPDATA%\\AIWorkbench\\wa-agent.
"""
import json
import os
import re
import socket
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

CHAT_RE = re.compile(r"^CHAT-\d{14}-[0-9A-Z]{4}$")
PREVIEW = 80
LAST = 12
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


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


def agent_dir():
    e = os.environ.get("AIWB_WA_AGENT_DIR")
    return Path(e) if e else Path(os.environ.get("LOCALAPPDATA", "")) / "AIWorkbench" / "wa-agent"


def read_json(f):
    try:
        d = json.loads(Path(f).read_text(encoding="utf-8-sig"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def lines_reversed(f, chunk=65536):
    """Non-empty lines of a text file from the last to the first, reading it backwards in chunks (never all of it at once)."""
    try:
        h = open(f, "rb")
    except FileNotFoundError:
        return  # no inbox yet = no messages
    except OSError as e:
        raise Fail("could not read the inbox: " + (e.strerror or type(e).__name__))
    with h:
        h.seek(0, 2)
        pos, tail = h.tell(), b""
        while pos > 0:
            step = min(chunk, pos)
            pos -= step
            h.seek(pos)
            buf = h.read(step) + tail
            parts = buf.split(b"\n")
            tail = parts[0]          # may be the end of a line that began in the previous chunk
            for raw in reversed(parts[1:]):
                if raw.strip():
                    yield raw.decode("utf-8", errors="replace")
        if tail.strip():
            yield tail.decode("utf-8", errors="replace")


MAX_SCAN_LINES = int(os.environ.get("AIWB_WA_MAX_SCAN") or 50000)   # ceiling of one scan; hitting it is reported ("at least N"), never silently undercounted


def recent_messages(f, now, last=LAST):
    """(newest-first last `last` messages, count of records younger than 24 h, capped). Reads from the end while the records are
    younger than 24 h (the file is chronological), up to MAX_SCAN_LINES lines; capped=True when the ceiling stopped the scan."""
    msgs, n24, scanned, capped = [], 0, 0, False
    for line in lines_reversed(f):
        scanned += 1
        if scanned > MAX_SCAN_LINES:
            capped = True
            break
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if not isinstance(m, dict):
            continue
        ts = parse_t(m.get("t"))
        young = ts is not None and now - ts <= 86400
        if young:
            n24 += 1
        if len(msgs) < last:
            msgs.append(m)
        if ts is not None and not young and len(msgs) >= last:
            break    # older than 24 h and the newest messages are already collected
    return msgs, n24, capped


def parse_t(s):
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def masked(number):
    n = re.sub(r"\D", "", str(number or ""))
    return ("…" + n[-4:]) if len(n) >= 4 else ""


def preview(text, kind):
    t = re.sub(r"\s+", " ", str(text or "")).strip()
    t = "".join(c for c in t if c.isprintable())
    if not t:
        return "[" + str(kind or "message")[:20] + "]"
    return t if len(t) <= PREVIEW else t[:PREVIEW - 1] + "…"


def tcp_alive(port):
    if not isinstance(port, int) or not 0 < port < 65536:
        return False
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1.5):
            return True
    except OSError:
        return False


def project_of(chat):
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


def op_state(req, a):
    d = agent_dir()
    if not d.is_dir():
        return {"ok": True, "installed": False}
    st = read_json(d / "state" / "status.json")
    cfg = read_json(d / "config.json")
    me = str(st.get("me") or "")
    now = time.time()
    raw, n24, capped = recent_messages(d / "state" / "inbox.jsonl", now)
    msgs = [{"t": m.get("t"), "name": str(m.get("name") or masked(m.get("number")) or "")[:40], "group": bool(m.get("group")),
             "contact": bool(m.get("contact")), "family": m.get("family") or None,
             "preview": preview(m.get("text"), m.get("type"))} for m in raw]
    chat = cfg.get("chat") if isinstance(cfg.get("chat"), str) else None
    proj = project_of(chat) if chat else None
    return {
        "ok": True, "installed": True,
        "service": {"state": st.get("state") or "unknown", "alive": tcp_alive(st.get("port")), "startedAt": st.get("startedAt"),
                    "me": ("…" + me[-4:]) if len(me) >= 4 else "", "error": (str(st["error"])[:120] if st.get("error") else None)},
        "assistant": str(cfg.get("assistant") or "")[:60],
        "last24h": n24, "last24hAtLeast": capped, "messages": msgs,
        "chat": {"chatId": chat, "projectId": proj} if chat and proj else None,
    }


def tab_admin(action, tab_id=None, timeout=40):
    d = tool_dir("browser-agent")
    if not d:
        raise Fail("browser-agent tool not found on this computer")
    cmd = [sys.executable, "-I", str(d / "browser-agent.py"), "tab-admin", action] + ([tab_id] if tab_id else [])
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=timeout, creationflags=NO_WINDOW)
        res = json.loads(r.stdout.strip().splitlines()[-1])
    except (subprocess.TimeoutExpired, ValueError, IndexError):
        raise Fail("the CO browser did not answer (browser-agent 0.18.0+ is needed)")
    if not isinstance(res, dict):
        raise Fail("the CO browser did not answer")
    return res


def wa_tab():
    res = tab_admin("list")
    if not res.get("ok"):   # a failed listing is not "no tab": opening a second WhatsApp Web tab on a guess would duplicate the session
        raise Fail("could not list the browser tabs: " + str(res.get("error") or "unknown")[:80])
    for t in res.get("tabs") or []:
        if t.get("site") == "web.whatsapp.com":
            return t.get("id")
    return None


def op_personal(req, a):
    return {"ok": True, "open": bool(wa_tab())}


def op_personal_open(req, a):
    """The tab if open, else a new tab with the fixed WhatsApp Web address (tab-admin open-wa: no snapshot, no session, the
    page is not read)."""
    tid = wa_tab()
    if tid:
        res = tab_admin("focus", tid)
        return {"ok": bool(res.get("ok")), "how": "focused", "error": res.get("error")}
    res = tab_admin("open-wa")
    if res.get("error") == "not_running":
        tab_admin("open")
        res = tab_admin("open-wa")
    return {"ok": bool(res.get("ok")), "how": "opened", "error": res.get("error")}


OPS = {"wa_app_state": op_state, "wa_app_personal": op_personal, "wa_app_personal_open": op_personal_open}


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
        res = {"ok": False, "error": "could not run the tool: " + str(e)}
    print(json.dumps(res, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
