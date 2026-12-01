"""Keeper of the WhatsApp message-card drafts on the home server, managed from a PC over SSH (Linux host with systemd).

  deploy                      copy home/keeper.py to /opt/whatsapp-keeper, register the card handler with the home relay
                              (module home-relay): the page may call the card ops, an agent only wa_draft_create
  add SLUG --env E            person user aiwb-SLUG (provider-accounts), /srv/data/whatsapp/SLUG (0700),
                              /etc/whatsapp-keeper/SLUG.env (AIWB_ENV of the owner's environment)
  outbox SLUG                 drafts whose delay is over, claimed for sending: one JSON line (what home/outbox.py of the PC calls)
  done SLUG --id ID --result sent|failed|unknown|not_sent [--error E] [--to NAME]   the PC's report on a claimed draft
  migrate SLUG                rollout 0.6 -> 0.7: the site's open drafts (host op wa_drafts_export, home PC key) go into the
                              keeper of SLUG (same id, queued ones as drafts), then the site scrubs exactly those; other
                              drafts keep the site's file unchanged (the scrub is refused while any is left)
  status [SLUG]               counters only (open, queued, sending) and the relay worker state; never text or recipient

The drafts (recipient, text, purpose) live only in /srv/data/whatsapp/SLUG/drafts.sqlite3 of the person user; the site
carries end-to-end encrypted envelopes. outbox / done are not relay actions: they run here as the person user, only over SSH
from the owner's PC, which runs the WhatsApp service.
"""
from __future__ import annotations
import argparse
import io
import json
import os
import shlex
import sys
import tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODULE = HERE.parents[1]
sys.path.insert(0, str(MODULE.parent / 'provider-accounts' / 'home' / 'hub'))
sys.path.insert(0, str(MODULE.parent / 'home-relay' / 'home' / 'hub'))
sys.path.insert(0, str(MODULE / 'home'))
import accountctl  # noqa: E402  (module provider-accounts)
import relayctl  # noqa: E402  (module home-relay)
import keeper  # noqa: E402  (home/keeper.py: the one list of page and agent actions)
from relayctl import slug_ok, ssh  # noqa: E402

CODE = '/opt/whatsapp-keeper'
CLI = f'{CODE}/keeper.py'
HANDLER = ['/usr/bin/python3', CLI, '--root', '/srv/data/whatsapp/{slug}', 'relay-handler']
PAGE_ACTIONS = keeper.PAGE_ACTIONS
AGENT_ACTIONS = keeper.AGENT_ACTIONS
AGENT_HANDLERS = keeper.AGENT_HANDLERS


def agent_rules():
    return relayctl.agent_rules(MODULE / 'module.json', AGENT_ACTIONS, AGENT_HANDLERS)


def _tar():
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz') as tar:
        info = tar.gettarinfo(MODULE / 'home' / 'keeper.py', 'keeper.py')
        info.uid = info.gid = 0
        info.mode = 0o644
        with (MODULE / 'home' / 'keeper.py').open('rb') as fh:
            tar.addfile(info, fh)
    return buf.getvalue()


def people(args):
    return [n.removesuffix('.env') for n in ssh(args, 'ls /etc/whatsapp-keeper 2>/dev/null || true').split()
            if n.endswith('.env') and relayctl.SLUG.match(n.removesuffix('.env'))]


def deploy(args):
    rules = agent_rules()  # before anything changes on the hub: a bad manifest ends the deploy here
    ssh(args, f'set -e; t=$(mktemp -d); sudo tar -xzf - -C "$t"; sudo rm -rf {CODE}.new; sudo mkdir -p {CODE}.new;'
              f' sudo cp -a "$t"/. {CODE}.new/; sudo rm -rf "$t" {CODE}.old; [ -d {CODE} ] && sudo mv {CODE} {CODE}.old;'
              f' sudo mv {CODE}.new {CODE}; sudo chmod -R a+rX,go-w {CODE}; sudo mkdir -p /etc/whatsapp-keeper /srv/data/whatsapp;'
              ' sudo chmod 755 /etc/whatsapp-keeper; sudo chmod 711 /srv/data/whatsapp', _tar())
    failed = relayctl.register(args, 'whatsapp', HANDLER, env_file='/etc/whatsapp-keeper/{slug}.env',
                               write=['/srv/data/whatsapp/{slug}'], only_if='/etc/whatsapp-keeper/{slug}.env',
                               page_actions=PAGE_ACTIONS, agent_actions=rules)
    print(json.dumps({'deployed': CODE, 'people': people(args), 'relayHandler': 'whatsapp', 'notStarted': sorted(set(failed or []))}))


def add(args):
    slug = slug_ok(args.slug)
    if not relayctl.ENV_RE.match(args.env):
        sys.exit('env: an environment id')
    user = accountctl.person_user(slug)
    accountctl.ensure_person(args, slug)
    ssh(args, f'set -e; sudo install -d -m 0700 -o {user} -g {user} /srv/data/whatsapp/{slug};'
              f' sudo tee /etc/whatsapp-keeper/{slug}.env >/dev/null; sudo chown root:{user} /etc/whatsapp-keeper/{slug}.env;'
              f' sudo chmod 0640 /etc/whatsapp-keeper/{slug}.env', f'AIWB_ENV={args.env}\n'.encode())
    ssh(args, f'sudo systemctl try-restart home-relay@{slug}.service', check=False)  # the worker serves the module only with an env file
    print(json.dumps({'slug': slug, 'user': user, 'data': f'/srv/data/whatsapp/{slug}', 'env': args.env}))


def co_call(op, params, timeout=30):
    """Host op of db.php with the home PC's key (keyring aiwb/co-push, account default)."""
    import base64
    import gzip
    import urllib.error
    import urllib.request
    import keyring
    key = keyring.get_password('aiwb/co-push', 'default')
    inst = Path(os.environ['AIWB_INSTALL']) if os.environ.get('AIWB_INSTALL') else \
        Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'AIWorkbench' / 'install.json'
    try:
        site = (json.loads(inst.read_text(encoding='utf-8-sig')).get('site') or {}).get('url', '')
    except (OSError, ValueError):
        site = ''
    url = os.environ.get('AIWB_DB_URL') or (site.rstrip('/') + '/agent/db.php')
    if not key or not url.startswith('https://'):
        sys.exit('migrate: no site address or no host key (keyring aiwb/co-push)')
    raw = gzip.compress(json.dumps({'op': op, **params}, ensure_ascii=False).encode())
    req = urllib.request.Request(url, data=json.dumps({'gz': base64.b64encode(raw).decode()}).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', 'X-CO-Push-Key': key, 'User-Agent': 'wactl/0.7.0'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        sys.exit(f'migrate: site answered http {e.code}')


def keeper_cmd(args, slug, rest, data=None):
    """keeper.py as the person user with the person's env file (what the relay handler is bound to)."""
    slug = slug_ok(slug)
    user = accountctl.person_user(slug)
    cmd = ('sudo systemd-run --quiet --wait --pipe --collect'
           f' -p User={user} -p Group={user} -p EnvironmentFile=/etc/whatsapp-keeper/{slug}.env'
           f' -p ProtectSystem=strict -p ReadWritePaths=/srv/data/whatsapp/{slug} -p ProtectHome=yes -p PrivateTmp=yes'
           f' /usr/bin/python3 {CLI} --root /srv/data/whatsapp/{slug} ' + ' '.join(shlex.quote(a) for a in rest))
    return ssh(args, cmd, data=data)


def migrate(args):
    exp = co_call('wa_drafts_export', {})
    if not isinstance(exp.get('items'), list):
        sys.exit(f"migrate: export failed: {exp.get('error') or 'no items'}")
    out = {'ok': True, 'exported': len(exp['items']), 'ids': [], 'skipped': 0}
    if exp['items']:
        raw = keeper_cmd(args, args.slug, ['import'], data=json.dumps(exp['items'], ensure_ascii=False).encode('utf-8'))
        try:
            imp = json.loads(raw.strip().splitlines()[-1])
        except (ValueError, IndexError):
            sys.exit('migrate: the keeper did not answer; nothing was scrubbed')
        if imp.get('ok') is not True:
            sys.exit(f"migrate: import failed ({imp.get('error')}); nothing was scrubbed")
        out['ids'], out['skipped'] = imp['ids'], imp['skipped']
    scrub = co_call('wa_drafts_scrub', {'migrated': out['ids']})
    out['scrub'] = scrub
    out['ok'] = scrub.get('cleaned', -1) >= 0
    print(json.dumps(out))


def outbox(args):
    sys.stdout.write(keeper_cmd(args, args.slug, ['outbox']))


def done(args):
    rest = ['done', '--id', args.id, '--result', args.result, '--error', args.error, '--to', args.to]
    sys.stdout.write(keeper_cmd(args, args.slug, rest))


def status(args):
    out = []
    for slug in ([slug_ok(args.slug)] if args.slug else people(args)):
        try:
            counters = json.loads(keeper_cmd(args, slug, ['status']).strip().splitlines()[-1])
        except (ValueError, IndexError, SystemExit):
            counters = None
        out.append({'slug': slug, 'counters': counters,
                    'worker': ssh(args, f'systemctl is-active home-relay@{slug}.service', check=False).strip()})
    print(json.dumps(out, indent=1, ensure_ascii=False))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--host', default=os.environ.get('HOMEHUB_HOST', 'homehub'))
    p.add_argument('--user', default=os.environ.get('HOMEHUB_USER', os.environ.get('USERNAME', 'root')).lower())
    p.add_argument('--key', default=os.environ.get('HOMEHUB_KEY', '~/.ssh/id_ed25519'))
    sub = p.add_subparsers(dest='cmd', required=True)
    sub.add_parser('deploy')
    a = sub.add_parser('add')
    a.add_argument('slug')
    a.add_argument('--env', required=True)
    sub.add_parser('outbox').add_argument('slug')
    d = sub.add_parser('done')
    d.add_argument('slug')
    d.add_argument('--id', required=True)
    d.add_argument('--result', required=True, choices=keeper.RESULTS)
    d.add_argument('--error', default='')
    d.add_argument('--to', default='')
    sub.add_parser('migrate').add_argument('slug')
    s = sub.add_parser('status')
    s.add_argument('slug', nargs='?')
    args = p.parse_args()
    {'deploy': deploy, 'add': add, 'outbox': outbox, 'done': done, 'migrate': migrate, 'status': status}[args.cmd](args)


if __name__ == '__main__':
    main()
