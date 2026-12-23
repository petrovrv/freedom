#!/usr/bin/env python3
"""whatsapp-agent: the agent's own WhatsApp account (linked device, headless) - login, status, send, read, inbox.

The service (service.mjs, whatsapp-web.js in headless Edge) keeps the session; this CLI starts it and talks to its
local API. Output: one JSON line. Exit 0 ok, 1 refused/failed, 2 cannot run.
"""
import argparse
import json
import os
import secrets
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "AIWorkbench" / "wa-agent"
RUNTIME = BASE / "runtime"
STATE = BASE / "state"
PORT = int(os.environ.get("WA_AGENT_PORT", "8789"))
KR_SERVICE, KR_ACCOUNT = "aiwb/whatsapp-agent", "local-api"
WWEBJS = "whatsapp-web.js@1.34.8"


def out(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False))
    sys.exit(code)


def token():
    import keyring
    t = keyring.get_password(KR_SERVICE, KR_ACCOUNT)
    if not t:
        t = secrets.token_urlsafe(32)
        keyring.set_password(KR_SERVICE, KR_ACCOUNT, t)
    return t


def api(path, body=None, timeout=60):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=json.dumps(body or {}).encode(),
                                 headers={"x-token": token(), "content-type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b'{"ok":false}')
    except OSError:
        return None


def job_id():
    """0.6.5: AIWB_JOB_ID of the current job ("by" of a send). A warm Claude process (Bridge) serves several jobs of one
    chat and its PowerShell keeps the first job's environment: toolbox/jobenv.py reads the file Bridge rewrites before
    each job (AIWB_ENV_FILE). Without the helper or the file: the plain environment."""
    try:
        import importlib.util
        spec = importlib.util.spec_from_file_location("aiwb_jobenv", HERE.parent / "toolbox" / "jobenv.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod.job_env("AIWB_JOB_ID") or None
    except (OSError, ImportError, AttributeError, SyntaxError):
        return os.environ.get("AIWB_JOB_ID")


def file_status():
    try:
        return json.loads((STATE / "status.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def cmd_setup(a):
    RUNTIME.mkdir(parents=True, exist_ok=True)
    if not (RUNTIME / "package.json").exists():
        (RUNTIME / "package.json").write_text('{"name":"wa-agent-runtime","private":true}', encoding="utf-8")
    env = dict(os.environ, PUPPETEER_SKIP_DOWNLOAD="1")
    npm = "npm.cmd" if os.name == "nt" else "npm"
    r = subprocess.run([npm, "install", WWEBJS, "qrcode@1", "--no-audit", "--no-fund"], cwd=RUNTIME, env=env,
                       capture_output=True, text=True)
    out({"ok": r.returncode == 0, "runtime": str(RUNTIME), "log": (r.stdout + r.stderr)[-800:]}, 0 if r.returncode == 0 else 2)


def service_cmd(a):
    node = "node"
    cmd = [node, str(HERE / "service.mjs"), "--state", str(STATE), "--runtime", str(RUNTIME), "--port", str(PORT)]
    if a.pair_phone:
        cmd += ["--pair-phone", a.pair_phone]
    if a.qr_out:
        cmd += ["--qr-out", a.qr_out]
    if a.forward:
        # "co" = the CO module whatsapp: this script's `forward` puts the message into the configured chat
        fwd = f'"{sys.executable}" "{Path(__file__).resolve()}" forward' if a.forward == "co" else a.forward
        cmd += ["--forward", fwd]
        if a.forward == "co":
            cmd += ["--pushes", f'"{sys.executable}" "{Path(__file__).resolve()}" pushes']
    # voice notes become text through the voice hub (module voice); without a hub they stay "[ptt]"
    cmd += ["--transcribe", f'"{sys.executable}" "{Path(__file__).resolve()}" transcribe --file']
    if a.headless:
        cmd += ["--headless"]
    return cmd


def cmd_run(a):
    """Foreground (for a module service / scheduled task): restarts the session when it drops."""
    if not (RUNTIME / "node_modules" / "whatsapp-web.js").exists():
        out({"ok": False, "error": "runtime_missing", "hint": "whatsapp-agent.py setup"}, 2)
    env = dict(os.environ, WA_AGENT_TOKEN=token())
    while True:
        r = subprocess.run(service_cmd(a), env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if r.returncode in (0, 2) and not a.forever:
            sys.exit(r.returncode)
        time.sleep(3)


def cmd_start(a):
    s = api("/status", timeout=5)
    if s and s.get("ok"):
        out({"ok": True, "already": True, **{k: s.get(k) for k in ("state", "me", "pairingCode")}})
    if not (RUNTIME / "node_modules" / "whatsapp-web.js").exists():
        out({"ok": False, "error": "runtime_missing", "hint": "whatsapp-agent.py setup"}, 2)
    STATE.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, WA_AGENT_TOKEN=token())
    logf = open(STATE / "service.log", "ab")
    subprocess.Popen(service_cmd(a), env=env, stdout=logf, stderr=logf, stdin=subprocess.DEVNULL,
                     creationflags=getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0))
    deadline = time.time() + a.timeout
    s = None
    while time.time() < deadline:
        time.sleep(2)
        s = file_status()
        if s and s.get("state") in ("ready", "login_required", "auth_failure", "start_failed") and (
                s.get("state") != "login_required" or not a.pair_phone or s.get("pairingCode")):
            break
    s = s or {}
    res = {"ok": s.get("state") in ("ready", "login_required", "authenticated"), "state": s.get("state"), "me": s.get("me"),
           "error": s.get("error")}
    if s.get("state") == "login_required":
        res["pairingCode"] = s.get("pairingCode")
        res["qr"] = str(STATE / "qr.png")
    out(res, 0 if res["ok"] else 1)


def cmd_status(a):
    s = api("/status", timeout=5)
    if s is None:
        out({"ok": False, "state": "stopped", "last": file_status()}, 1)
    out(s)


def cmd_stop(a):
    s = file_status()
    if not s or not s.get("pid"):
        out({"ok": True, "stopped": False})
    subprocess.run(["taskkill", "/PID", str(s["pid"]), "/T", "/F"], capture_output=True)
    out({"ok": True, "stopped": True, "pid": s["pid"]})


def cmd_send(a):
    # household members' jobs may not speak through the owner's agent account
    if os.environ.get("AIWB_JOB_ROLE", "owner") not in ("owner", ""):
        out({"ok": False, "error": "forbidden_role"}, 1)
    if a.file:
        f = Path(a.file).resolve()
        if not f.is_file():
            out({"ok": False, "error": "no_file"}, 1)
        r = api("/send-file", {"to": a.to, "file": str(f), "caption": a.caption, "by": job_id()}, timeout=120)
        if r is None:
            out({"ok": False, "error": "service_stopped"}, 2)
        if r.get("ok") and not a.no_note:
            add_note(note_target(a.to, r["to"]), f"The owner asked you to send the file {f.name} here: {a.purpose or a.caption or ''}")
        out(r, 0 if r.get("ok") else 1)
    text = Path(a.text_file).read_text(encoding="utf-8") if a.text_file else a.text
    if not text or not text.strip():
        out({"ok": False, "error": "empty_text"}, 1)
    r = api("/send", {"to": a.to, "text": text, "by": job_id()}, timeout=60)
    if r is None:
        out({"ok": False, "error": "service_stopped"}, 2)
    if r.get("ok") and not a.no_note:
        # the owner started this conversation: the agent may carry it on within what was asked
        add_note(note_target(a.to, r["to"]), f"The owner asked you to write here: {a.purpose or text}")
    out(r, 0 if r.get("ok") else 1)


def note_key(chat_id):
    """Notes of a direct chat are kept by phone number (incoming messages may come from a @lid id), of a group by its id."""
    if chat_id == "*":  # the owner's rules for every conversation
        return "*"
    return chat_id if chat_id.endswith("@g.us") else "".join(ch for ch in chat_id.split("@")[0] if ch.isdigit())


def note_target(given, resolved):
    """A +number given by the owner keys the note itself: WhatsApp may resolve it to a @lid id, but turns look notes up by phone."""
    digits = "".join(ch for ch in given if ch.isdigit())
    return f"{digits}@c.us" if len(digits) >= 8 and all(ch in "+0123456789 ()-" for ch in given) else resolved


def add_note(chat_id, text):
    c = load_config()
    notes = c.setdefault("notes", {})
    notes.setdefault(note_key(chat_id), []).append({"t": time.strftime("%Y-%m-%d %H:%M"), "text": text[:600]})
    notes[note_key(chat_id)] = notes[note_key(chat_id)][-8:]
    BASE.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(c, ensure_ascii=False, indent=1), encoding="utf-8")


def cmd_note(a):
    """The owner's instruction or permission for one conversation (contact or group), read by its isolated turns."""
    if os.environ.get("AIWB_JOB_ROLE", "owner") not in ("owner", ""):
        out({"ok": False, "error": "forbidden_role"}, 1)
    to = a.to
    if not (to == "*" or to.endswith("@g.us") or to.endswith("@c.us")):
        r = api("/resolve", {"to": to}, timeout=60)
        if r is None:
            out({"ok": False, "error": "service_stopped"}, 2)
        if not r.get("ok"):
            out(r, 1)
        to = note_target(to, r["id"])
    if a.clear:
        c = load_config()
        c.get("notes", {}).pop(note_key(to), None)
        CONFIG.write_text(json.dumps(c, ensure_ascii=False, indent=1), encoding="utf-8")
        out({"ok": True, "cleared": note_key(to)})
    if not a.text:
        out({"ok": True, "notes": load_config().get("notes", {}).get(note_key(to), [])})
    add_note(to, a.text)
    out({"ok": True, "key": note_key(to), "notes": load_config()["notes"][note_key(to)]})


def simple(path, body):
    r = api(path, body, timeout=60)
    if r is None:
        out({"ok": False, "error": "service_stopped"}, 2)
    out(r, 0 if r.get("ok") else 1)


def cmd_inbox(a):
    p = STATE / "inbox.jsonl"
    rows = [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()] if p.exists() else []
    if a.contacts_only:
        rows = [r for r in rows if r.get("contact")]
    out({"ok": True, "messages": rows[-a.limit:]})


CONFIG = BASE / "config.json"
FORWARD_WAIT_S = 600


def load_config():
    try:
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def install_get(key, default=None):
    try:
        d = json.loads((BASE.parent / "install.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default
    for part in key.split("."):
        d = d.get(part) if isinstance(d, dict) else None
    return d if d is not None else default


def co_call(op, params, timeout=30):
    """Host op of db.php with the home PC's key (keyring aiwb/co-push), as aiwb-chat does."""
    import base64
    import gzip
    import keyring
    key = keyring.get_password("aiwb/co-push", "default")
    url = os.environ.get("AIWB_DB_URL") or ((install_get("site.url") or "").rstrip("/") + "/agent/db.php")
    if not key or not url.startswith("https://"):
        raise RuntimeError("co_unconfigured")
    raw = gzip.compress(json.dumps({"op": op, **params}, ensure_ascii=False).encode())
    req = urllib.request.Request(url, data=json.dumps({"gz": base64.b64encode(raw).decode()}).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "X-CO-Push-Key": key,
                                          "User-Agent": "whatsapp-agent/0.4.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())
        except ValueError:
            return {"error": f"http_{e.code}"}


def cmd_config(a):
    c = load_config()
    for k, key in (("env", "env"), ("assistant", "assistant"), ("owner_name", "ownerName")):
        v = getattr(a, k)
        if v is not None:
            c[key] = v
    for spec in a.family or []:
        number, _, env = spec.partition("=")
        number = "".join(ch for ch in number if ch.isdigit())
        if number:
            if env:
                c.setdefault("family", {})[number] = env
            else:
                c.setdefault("family", {}).pop(number, None)
    if a.pushes is not None:
        c["pushes"] = [e.strip() for e in a.pushes.split(",") if e.strip()]
    if a.push_mode is not None:
        c["pushMode"] = a.push_mode
    if a.keeper_slug is not None:  # 0.6.3: the person's slug on the home server, where the drafts of the message cards are kept
        c["keeperSlug"] = a.keeper_slug.strip().lower()
    if a.names is not None:
        c["names"] = [n.strip() for n in a.names.split(",") if n.strip()]
    for k, v in (("family", a.title_family), ("contacts", a.title_contacts)):
        if v:
            c.setdefault("titles", {})[k] = v
    if a.limit_hour or a.limit_day:
        c["limits"] = {"hour": a.limit_hour or c.get("limits", {}).get("hour", 20),
                       "day": a.limit_day or c.get("limits", {}).get("day", 80)}
    if not c.get("env"):
        owner = next((m for m in install_get("members", []) or [] if m.get("role") == "owner"), {})
        if owner.get("env"):
            c["env"] = owner["env"]
    BASE.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(c, ensure_ascii=False, indent=1), encoding="utf-8")
    out({"ok": True, "config": c})


def cmd_forward(a):
    """Called by the service per contact turn: message JSON on stdin -> {"reply", "jobId"} after the CO job ends."""
    item = json.loads(sys.stdin.read() or "{}")
    c = load_config()
    if not c.get("env"):
        out({"error": "no_env", "hint": "whatsapp-agent.py config --env OWNER_ENV"}, 1)
    kind = item.get("kind") or "contact"
    titles = c.get("titles") or {}
    payload = {"kind": kind, "env": item.get("family") if kind == "family" else c["env"], "contact": item.get("from"),
               "name": item.get("name"), "number": item.get("number"), "text": item.get("text"),
               "chatTitle": titles.get("family" if kind == "family" else "contacts")}
    if kind != "family":
        key = item.get("from") if kind == "group" else item.get("number") or ""
        notes = ((c.get("notes") or {}).get("*") or []) + ((c.get("notes") or {}).get(key) or [])
        payload.update({"assistant": c.get("assistant"), "ownerName": c.get("ownerName"), "groupName": item.get("groupName"),
                        "ownerPresent": bool(item.get("ownerPresent")), "history": item.get("history"),
                        "note": "\n".join(f"- {n['t']}: {n['text']}" for n in notes)})
    deadline = time.time() + FORWARD_WAIT_S
    job = {}
    while time.time() < deadline:
        job = co_call("wa_ask", payload)
        if "busy" not in job:
            break
        time.sleep(5)
    if not job.get("jobId"):
        out({"error": job.get("error") or "busy"}, 1)
    while time.time() < deadline:
        time.sleep(3)
        try:
            r = co_call("wa_answer", {"jobId": job["jobId"]})
        except OSError:
            continue
        if r.get("state") in ("completed", "failed", "cancelled", "canceled") or r.get("error"):
            reply = (r.get("answer") or "").strip()
            out({"reply": reply or None, "jobId": job["jobId"], "state": r.get("state"), "failure": r.get("failure")},
                0 if reply else 1)
    out({"error": "timeout", "jobId": job["jobId"]}, 1)


VOICE_TYPES = {".ogg": "audio/ogg", ".opus": "audio/ogg", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac",
               ".wav": "audio/wav", ".amr": "audio/amr", ".webm": "audio/webm"}


def cmd_transcribe(a):
    """Speech to text of an audio file through the voice hub of this PC (voice-point.json hub, key aiwb/voice-hub).
    The recording stays at home: the hub runs speaches on the family server."""
    if a.msg:
        r = api("/voice", {"id": a.msg}, timeout=a.timeout)
        if r is None:
            out({"ok": False, "error": "service_stopped"}, 2)
        out(r, 0 if r.get("ok") else 1)
    vc = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "AIWorkbench" / "voice-point.json"
    try:
        hub = (json.loads(vc.read_text(encoding="utf-8")).get("hub") or "").rstrip("/")
    except (OSError, ValueError):
        hub = ""
    hub = os.environ.get("VOICE_HUB_URL", hub).rstrip("/")
    try:
        import keyring
        key = os.environ.get("VOICE_HUB_KEY") or keyring.get_password("aiwb/voice-hub", "default") or ""
    except Exception:  # noqa: BLE001 - no keyring = no hub
        key = ""
    if not hub or not key:
        out({"ok": False, "error": "no_voice_hub", "hint": "voice.py point-config / pair on this PC"}, 2)
    f = Path(a.file)
    data = f.read_bytes()
    typ = VOICE_TYPES.get(f.suffix.lower(), "audio/ogg")
    url = hub + "/v1/voice/transcribe" + (f"?lang={a.lang}" if a.lang else "")
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"Authorization": f"Bearer {key.strip()}", "Content-Type": typ})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=a.timeout) as r:
            d = json.loads(r.read())
    except urllib.error.HTTPError as e:
        out({"ok": False, "error": f"hub HTTP {e.code}", "body": (e.read() or b"")[:200].decode("utf-8", "replace")}, 1)
    except OSError as e:
        out({"ok": False, "error": f"hub unreachable: {e}"}, 1)
    out({"ok": True, "text": (d.get("text") or "").strip(), "lang": d.get("lang"), "seconds": round(time.time() - t0, 1)})


PUSH_CURSOR = STATE / "push-cursor.json"


def push_text(item, site):
    """One WhatsApp message of a CO push: title, body, link."""
    lines = [f"🔔 {item.get('title') or 'CO'}"]
    if item.get("body"):
        lines.append(item["body"])
    url = item.get("url") or ""
    if site and url.startswith("/") and url != "/":
        lines.append(site + url)
    return "\n".join(lines)


def push_wanted(item, mode):
    """pushMode 'important' (default) drops the '✓ chat' pushes of finished jobs: the user opens CO for those.
    Failed jobs (✗), confirmations, family chats and outages stay. 'all' keeps everything."""
    return mode == "all" or not (item.get("title") or "").startswith("✓")


def cmd_pushes(a):
    """Fetch copies of CO pushes (module op wa_pushes) for config pushes [env] and write them to the env's number.
    Pushes about the WhatsApp chats themselves are skipped: their answer already came here."""
    c = load_config()
    envs = [e for e in c.get("pushes") or [] if isinstance(e, str)]
    numbers = {env: num for num, env in (c.get("family") or {}).items()}
    envs = [e for e in envs if e in numbers]
    try:
        cur = json.loads(PUSH_CURSOR.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        cur = {}
    params = {"envs": envs}
    if isinstance(cur.get("last"), int) and cur.get("envs") == envs:
        params["after"] = cur["last"]
    try:
        r = co_call("wa_pushes", params)
    except (OSError, RuntimeError) as e:
        out({"ok": False, "error": str(e)}, 1)
    if "items" not in r:
        out({"ok": False, "error": r.get("error") or "bad_answer"}, 1)
    skip = [t for t in (c.get("titles") or {}).values() if t] or ["💬 WhatsApp"]
    site = (install_get("site.url") or "").rstrip("/")
    sent, skipped, last = 0, 0, cur.get("last") if "after" in params else None
    for it in r["items"]:
        title = it.get("title") or ""
        if any(t in title for t in skip) or not push_wanted(it, c.get("pushMode") or "important"):
            skipped += 1
        elif a.dry_run:
            print(push_text(it, site))
        else:
            res = api("/send", {"to": f"{numbers[it['env']]}@c.us", "text": push_text(it, site), "by": "push"}, timeout=60)
            if not res or not res.get("ok"):
                break  # service not ready: keep the position, the next run retries
            sent += 1
        last = it["id"]
    else:
        last = r.get("last", last)
    if not a.dry_run:
        STATE.mkdir(parents=True, exist_ok=True)
        PUSH_CURSOR.write_text(json.dumps({"envs": envs, "last": last}), encoding="utf-8")
    out({"ok": True, "envs": envs, "sent": sent, "skipped": skipped, "last": last})


def to_user_desktop():
    """Bridge 1.26+ runs agent jobs on a hidden desktop (AIWB_AGENT_DESKTOP); a window meant for the person must open
    on the desktop WinSta0/Default. Call on the thread that makes the window, before its first window."""
    if os.name != "nt" or not os.environ.get("AIWB_AGENT_DESKTOP"):
        return
    import ctypes
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.OpenDesktopW.restype = ctypes.c_void_p
    user32.OpenDesktopW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint, ctypes.c_bool, ctypes.c_uint]
    user32.SetThreadDesktop.argtypes = [ctypes.c_void_p]
    h = user32.OpenDesktopW("Default", 0, False, 0x01FF)  # DESKTOP_* rights, window creation included
    if h:
        user32.SetThreadDesktop(h)


def cmd_qr_window(a):
    """Small topmost window on the PC desktop with the live QR (WhatsApp changes it every ~20 s); closes on login."""
    if not a.child:
        exe = Path(sys.executable).with_name("pythonw.exe")
        subprocess.Popen([str(exe if exe.exists() else sys.executable), str(Path(__file__)), "qr-window", "--child"],
                         creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))
        out({"ok": True, "window": True})
    to_user_desktop()
    import tkinter as tk
    root = tk.Tk()
    root.title("WhatsApp агента CO - вход")
    root.attributes("-topmost", True)
    tk.Label(root, text="Телефон агента: WhatsApp > Настройки > Связанные устройства >\nПривязка устройства, наведите на код",
             font=("Segoe UI", 10)).pack(padx=10, pady=6)
    pic = tk.Label(root)
    pic.pack(padx=10, pady=6)
    note = tk.Label(root, text="", font=("Segoe UI", 9), fg="#a00")
    note.pack(pady=4)
    state = {"m": 0}

    def tick():
        s = file_status() or {}
        if s.get("state") in ("authenticated", "ready"):
            root.destroy()
            return
        q = STATE / "qr.png"
        try:
            m = q.stat().st_mtime
            note.configure(text="" if time.time() - m < 25 else "Код устарел, жду новый...")
            pic.configure(state="normal" if time.time() - m < 25 else "disabled")
            if m != state["m"]:
                state["m"] = m
                img = tk.PhotoImage(file=str(q))
                pic.configure(image=img)
                pic.image = img
        except OSError:
            note.configure(text="Жду новый код...")
            pic.configure(state="disabled")
        except tk.TclError:
            pass
        root.after(1500, tick)

    tick()
    root.mainloop()
    sys.exit(0)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("setup")
    for name in ("start", "run"):
        p = sub.add_parser(name)
        p.add_argument("--pair-phone", help="number of the agent account: log in by an 8-letter code instead of QR")
        p.add_argument("--qr-out", help="also copy the QR picture here")
        p.add_argument("--forward", help="command that answers a contact: JSON message on stdin, {\"reply\"} on stdout")
        p.add_argument("--timeout", type=int, default=90)
        p.add_argument("--forever", action="store_true")
        p.add_argument("--headless", action="store_true", help="no window at all (WhatsApp may refuse to link it)")
    sub.add_parser("status")
    sub.add_parser("stop")
    p = sub.add_parser("send")
    p.add_argument("--to", required=True, help="contact name, +number or chat id")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--text")
    g.add_argument("--text-file")
    g.add_argument("--file", help="send this local file as a document (--caption for its text)")
    p.add_argument("--caption")
    p.add_argument("--purpose", help="what the owner wants from this conversation (kept as a note for the replies)")
    p.add_argument("--no-note", action="store_true", help="do not keep the owner's request as a note")
    p = sub.add_parser("chats")
    p.add_argument("--limit", type=int, default=30)
    p = sub.add_parser("read")
    p.add_argument("--chat", required=True)
    p.add_argument("--limit", type=int, default=30)
    sub.add_parser("contacts")
    p = sub.add_parser("config", help="policy of the CO module whatsapp")
    p.add_argument("--env", help="owner's environment (contacts and groups go to the owner's chat)")
    p.add_argument("--owner-name", help="how the agent names the owner")
    p.add_argument("--assistant", help="how the agent introduces itself")
    p.add_argument("--family", action="append", help="NUMBER=ENV household member writing directly (NUMBER= removes)")
    p.add_argument("--keeper-slug", help="slug of the owner on the home server (keeper of the message-card drafts; home/outbox.py asks it)")
    p.add_argument("--names", help="comma-separated words that call the agent in a group")
    p.add_argument("--title-family", help="chat title in a member's environment (default 💬 WhatsApp)")
    p.add_argument("--title-contacts", help="owner's chat title for contacts and groups")
    p.add_argument("--limit-hour", type=int)
    p.add_argument("--limit-day", type=int)
    p.add_argument("--pushes", help="comma-separated envs whose CO pushes are written to their family number (\"\" = none)")
    p.add_argument("--push-mode", choices=["important", "all"],
                   help="important (default): no '✓ chat' pushes of finished jobs; all: every push")
    p = sub.add_parser("note", help="owner's instruction/permission for one conversation ('*' = every conversation)")
    p.add_argument("--to", required=True, help="contact name, +number, or chat/group id")
    p.add_argument("--text")
    p.add_argument("--clear", action="store_true")
    sub.add_parser("forward", help=argparse.SUPPRESS)
    p = sub.add_parser("pushes", help="write new CO pushes of the envs in config pushes to their numbers (the service runs it)")
    p.add_argument("--dry-run", action="store_true", help="fetch and show, send nothing, keep the position")
    p = sub.add_parser("transcribe", help="audio file -> text through the voice hub (the service runs it on voice notes)")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--file", help="audio file (ogg/opus, mp3, m4a, wav)")
    g.add_argument("--msg", help="id of a WhatsApp voice note (the service downloads it; nothing is sent)")
    p.add_argument("--lang", help="language hint (ru, en, nl, uk); default: detected")
    p.add_argument("--timeout", type=int, default=180)
    p = sub.add_parser("qr-window")
    p.add_argument("--child", action="store_true", help=argparse.SUPPRESS)
    p = sub.add_parser("media", help="save the document/photo of one message (id from read) into a folder")
    p.add_argument("--id", required=True)
    p.add_argument("--dir", required=True)
    p = sub.add_parser("inbox")
    p.add_argument("--limit", type=int, default=30)
    p.add_argument("--contacts-only", action="store_true")
    a = ap.parse_args()
    {"setup": cmd_setup, "start": cmd_start, "run": cmd_run, "status": cmd_status, "stop": cmd_stop, "send": cmd_send,
     "chats": lambda a: simple("/chats", {"limit": a.limit}),
     "read": lambda a: simple("/read", {"chat": a.chat, "limit": a.limit}),
     "media": lambda a: simple("/media", {"id": a.id, "dir": str(Path(a.dir).resolve())}),
     "contacts": lambda a: simple("/contacts", {}), "qr-window": cmd_qr_window, "inbox": cmd_inbox,
     "config": cmd_config, "forward": cmd_forward, "note": cmd_note, "pushes": cmd_pushes,
     "transcribe": cmd_transcribe}[a.cmd](a)


if __name__ == "__main__":
    main()
