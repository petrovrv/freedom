"""Delivery of the morning briefing (section 13) to the channels the person chose.

The core knows where a push can go (push.php op=channels): the subscribed devices of CO and every notify hook of an
enabled module (a messenger, a speaker...). This module names none of them: it lists what the workbench has, suggests
the ready ones and keeps the person's choice (and the archive it reads) in concierge-mail/delivery.json next to
install.json, where the schedule finds it. Nothing goes anywhere until the
person chose; `tick` (schedule of the module, every few minutes) sends once a day after the chosen time.
"""
import json
import os
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

CONFIG = 'delivery.json'
TAG = 'concierge-mail-briefing'
WATCHER = {'module': 'concierge-mail', 'id': 'briefing'}  # provides.watchers of module.json
WATCHER_TIMEOUT = 5  # seconds: a silent site must not hold the schedule (two calls per tick)
TICK = timedelta(minutes=10)  # every of the service 'briefing'
BODY_MAX = 400  # push.php keeps 400 characters of a body
LINE_MAX = 160
LATE = timedelta(hours=3)  # a PC woken up later than this skips the day instead of a stale briefing
TITLE = {'en': 'Mail this morning', 'ru': 'Почта утром'}


def install_path():
    if os.environ.get('AIWB_INSTALL'):
        return Path(os.environ['AIWB_INSTALL'])
    if os.name == 'nt' and os.environ.get('LOCALAPPDATA'):
        return Path(os.environ['LOCALAPPDATA']) / 'AIWorkbench' / 'install.json'
    return Path.home() / '.config' / 'aiwb' / 'install.json'


def load_install():
    try:
        return json.loads(install_path().read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return {}


def config_dir():
    return install_path().parent / 'concierge-mail'


def default_root():
    return config_dir() / 'archive'


def default_env(install=None):
    """The env of the job that runs this, else the owner of the install."""
    if os.environ.get('AIWB_JOB_ENV'):
        return os.environ['AIWB_JOB_ENV']
    install = load_install() if install is None else install
    return next((m.get('env', '') for m in install.get('members', []) if isinstance(m, dict) and m.get('role') == 'owner'), '')


class Site:
    """push.php of the own site with the push key of this PC (keyring aiwb/co-push)."""

    def __init__(self, url=None, key=None, timeout=20):
        self.url = (url if url is not None else str((load_install().get('site') or {}).get('url') or '')).rstrip('/')
        self.key = key
        self.timeout = timeout

    def call(self, payload, timeout=None):
        if not self.url:
            raise RuntimeError('install.json: site.url is needed')
        if self.key is None:
            import keyring
            self.key = keyring.get_password('aiwb/co-push', 'default')
        if not self.key:
            raise RuntimeError('no key in keyring aiwb/co-push (account default)')
        req = urllib.request.Request(self.url + '/agent/push.php', data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                     method='POST', headers={'Content-Type': 'application/json', 'X-CO-Push-Key': self.key,
                                                             'User-Agent': 'freedom-concierge-mail/1'})
        with urllib.request.urlopen(req, timeout=timeout or self.timeout) as r:
            return json.loads(r.read().decode('utf-8') or '{}')

    def channels(self, env):
        return self.call({'op': 'channels', 'env': env}).get('channels', [])

    def notify(self, env, title, body, channels):
        return self.call({'op': 'notify', 'env': env, 'title': title, 'body': body, 'url': '/', 'tag': TAG, 'channels': channels})

    def watcher_state(self, env):
        """Whether the person paused this watcher (watchers-lib.php, SPEC section 3.6b item 7)."""
        return self.call({'op': 'watcher_state', 'env': env, **WATCHER}, timeout=WATCHER_TIMEOUT)

    def watcher_report(self, env, status, summary, text='', next_utc=None):
        """A run of the watcher: without text only the state moves (a heartbeat), with text a report is added too."""
        return self.call({'op': 'watcher_report', 'env': env, **WATCHER, 'status': status, 'summary': summary, 'text': text,
                          'nextUtc': next_utc}, timeout=WATCHER_TIMEOUT)


def load(root):
    try:
        return json.loads((Path(root) / CONFIG).read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return {}


def save(root, cfg):
    path = Path(root) / CONFIG
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding='utf-8')
    tmp.replace(path)
    return cfg


def channels(site, env):
    """What the workbench offers, with `suggested` = the ready ones (a person picks; nothing is chosen for them)."""
    found = site.channels(env)
    return {'env': env, 'channels': found, 'suggested': [c['id'] for c in found if c.get('ready')]}


def configure(root, site, env, chosen=None, at=None, lang=None, accounts=None, off=False, archive=None):
    """Store the person's choice; channels are checked against what the workbench has now."""
    cfg = load(root)
    cfg['env'] = env or cfg.get('env') or ''
    if not cfg['env']:
        raise ValueError('no env: pass --env')
    warnings = []
    if chosen is not None:
        known = {c['id']: c for c in site.channels(cfg['env'])}
        unknown = [c for c in chosen if c not in known]
        if unknown:
            raise ValueError('unknown channels: ' + ', '.join(unknown) + '; known: ' + ', '.join(known))
        for c in chosen:
            if known[c].get('ready') is False:
                warnings.append(f"{c}: not ready ({known[c].get('note') or 'no subscribed device'})")
        cfg['channels'] = list(dict.fromkeys(chosen))
    if at is not None:
        datetime.strptime(at, '%H:%M')
        cfg['at'] = at
    if lang is not None:
        cfg['lang'] = lang
    if accounts is not None:
        cfg['accounts'] = accounts
    if archive is not None:
        cfg['archive'] = str(archive)
    cfg['enabled'] = not off and bool(cfg.get('channels'))
    cfg.setdefault('at', '07:30')
    cfg.setdefault('lang', 'en')
    save(root, cfg)
    return {'config': cfg, 'warnings': warnings}


def body(lines, limit=BODY_MAX):
    """The briefing lines in at most `limit` characters, most urgent first; what does not fit as '… +N'."""
    lines = [ln if len(ln) <= LINE_MAX else ln[:LINE_MAX - 1] + '…' for ln in lines]
    for n in range(len(lines), -1, -1):
        rest = len(lines) - n
        text = '\n'.join(lines[:n] + ([f'… +{rest}'] if rest else []))
        if len(text) <= limit:
            return text
    return ''


def send(root, site, briefing, sync=None, dry_run=False, day=None):
    """Sync (when accounts are set), build the briefing and push it to the chosen channels."""
    cfg = load(root)
    if not cfg.get('channels'):
        return {'sent': False, 'reason': 'no channels chosen: deliver channels, then deliver set --channels ...'}
    synced = []
    if sync is not None:
        for account in cfg.get('accounts') or []:
            try:
                sync(account)
                synced.append(account)
            except Exception as e:  # noqa: BLE001 - a failed sync still gives yesterday's briefing, and says so
                synced.append(f'{account}: sync failed ({type(e).__name__})')
    lines = briefing(cfg.get('accounts') or None, cfg.get('lang', 'en'))
    lang = cfg.get('lang', 'en')
    text = body(lines)
    result = {'channels': cfg['channels'], 'title': TITLE.get(lang, TITLE['en']), 'body': text, 'synced': synced}
    if dry_run:
        return result | {'sent': False, 'reason': 'dry run'}
    # a module channel took it when its hook ran without an error (push result `modules`) and it does not say it is
    # not ready now (a hook may skip a person it does not reach)
    state = {c['id']: c.get('ready') for c in site.channels(cfg['env'])}
    result['push'] = site.notify(cfg['env'], result['title'], text, cfg['channels'])
    took = (result['push'] or {}).get('modules') or {}
    modules = [c for c in cfg['channels'] if took.get(c) is True and state.get(c) is not False]
    if not modules and not (result['push'] or {}).get('sent'):
        # nothing took it: the next tick tries again
        return result | {'sent': False, 'reason': 'no chosen channel accepted the briefing now'}
    latest = load(root)  # a `set` during the sync or the push wins; only lastSent is ours
    latest['lastSent'] = day or datetime.now().strftime('%Y-%m-%d')
    save(root, latest)
    return result | {'sent': True}


def latest_day(cfg, now):
    """(day, time) of the latest scheduled time of the briefing: a window that crosses midnight counts for yesterday."""
    at = datetime.combine(now.date(), datetime.strptime(cfg.get('at', '07:30'), '%H:%M').time())
    if at > now:
        at -= timedelta(days=1)
    return at.strftime('%Y-%m-%d'), at


def missed_day(cfg, now):
    """The day of a briefing that was due, went out with an error or not at all, and has not been made up since - else None.
    A day is made up by a later successful send (lastSent is a later day); the day of the first set-up is never "missed"."""
    if not cfg.get('enabled') or not cfg.get('channels'):
        return None
    day, at = latest_day(cfg, now)
    bad = cfg.get('badDay')
    if bad and (cfg.get('lastSent') or '') < bad:
        return bad
    if cfg.get('lastSent') and cfg['lastSent'] < day and now >= at + LATE:
        return day  # the PC was off or asleep past the window: the day is skipped, and the dot must not turn green
    return None


def watched_tick(root, site, briefing, sync=None, now=None):
    """`tick` as a watcher of the core (SPEC section 3.6b item 7): does nothing while the person paused it, tells the site what
    happened (a heartbeat every run, a report when a briefing went out or could not), and never lets the watching break the
    delivery - a site that does not answer only means no report. What goes to the site is a status and counters only: the
    briefing (who wrote, about what) stays at home, and so does the text of an exception (it may hold an address or a path)."""
    env = load(root).get('env') or ''
    if not env:
        return tick(root, site, briefing, sync=sync, now=now)
    now = now or datetime.now()
    nxt = (datetime.now(timezone.utc) + TICK).strftime('%Y-%m-%dT%H:%M:%SZ')

    def tell(*args):
        try:
            site.watcher_report(env, *args, next_utc=nxt)
        except Exception:  # noqa: BLE001 - the report is a courtesy of the watcher, the briefing is the job
            pass

    def bad(day):  # remembered until a later send makes the day up
        latest = load(root)
        latest['badDay'] = day
        save(root, latest)

    def warn_once(day, status, summary, text):
        """The report with a text once for a missed day; the following ticks only keep the dot with a heartbeat (no text)."""
        latest = load(root)
        first = latest.get('warnedDay') != day
        if first:
            latest['warnedDay'] = day
            save(root, latest)
        tell(status, summary, text if first else '')

    try:
        if site.watcher_state(env).get('paused'):
            return {'sent': False, 'reason': 'paused by the person'}
    except Exception:  # noqa: BLE001 - the site cannot be asked: do the work, a pause cannot be read
        pass
    day = due(load(root), now)
    try:
        r = tick(root, site, briefing, sync=sync, now=now)
    except Exception as e:  # noqa: BLE001 - reported by its class only, then it goes on as before
        if day:
            bad(day)
        warn_once(day or 'none', 'fail', type(e).__name__, f'The briefing failed: {type(e).__name__}')
        raise
    if r.get('sent'):
        lines = (r.get('body') or '').count(chr(10)) + 1 if r.get('body') else 0
        syncs = len(r.get('synced') or [])
        tell('ok', 'Briefing sent to ' + ', '.join(r.get('channels') or []),
             f"Sent: {lines} lines to {', '.join(r.get('channels') or [])}" + (f'; {syncs} account(s) synced' if syncs else ''))
    elif r.get('reason') == 'not due':
        cfg = load(root)
        miss = missed_day(cfg, now)
        if miss:
            warn_once(miss, 'warn', f'Briefing of {miss} was not sent', f'The briefing of {miss} was not sent and has not been made up.')
        else:
            tell('ok', 'Waiting for ' + cfg.get('at', '07:30') if cfg.get('enabled') else 'Delivery is off', '')
    else:
        if day:
            bad(day)
        warn_once(day or 'none', 'warn', str(r.get('reason') or 'not sent')[:200], 'The briefing was not sent: ' + str(r.get('reason') or 'unknown reason'))
    return r


def due(cfg, now):
    """The date of the latest scheduled time when it is still to send (once, within LATE after it), else None."""
    if not cfg.get('enabled') or not cfg.get('channels'):
        return None
    at = datetime.combine(now.date(), datetime.strptime(cfg.get('at', '07:30'), '%H:%M').time())
    if at > now:
        at -= timedelta(days=1)  # a window that crosses midnight
    day = at.strftime('%Y-%m-%d')
    return day if cfg.get('lastSent') != day and now < at + LATE else None


def tick(root, site, briefing, sync=None, now=None):
    now = now or datetime.now()
    day = due(load(root), now)
    if day is None:
        return {'sent': False, 'reason': 'not due'}
    return send(root, site, briefing, sync=sync, day=day)
