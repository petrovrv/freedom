# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper of the web page cards on the home server, managed from a PC over SSH (Linux host with systemd). SPEC §3.4c, stage F16d.1.

  plan                        print what deploy and add would do (no connection, nothing changed) - read it before the first deploy
  deploy                      copy home/keeper.py and home/cardstore.py to /opt/web-keeper, register the handler with the home relay
                              (module home-relay): the person's page may call the six actions and confirm/reject links, an agent only the six
  add SLUG --env E            person user aiwb-SLUG (provider-accounts), /srv/data/web/SLUG (0700),
                              /etc/web-keeper/SLUG.env (AIWB_ENV of the owner's environment)
  status [SLUG]               counters only (objects, events, links, limits, error codes) and the relay worker state
  forget SLUG ADDR            delete one page with its locators, versions, aliases, events and links (SPEC §3.4c п. 7)
  catalog-bind SLUG [--job JOB | --candidates FILE]
                              bind candidates of the register of mentions (V1, kind web) to the cards: the candidates come from the
                              host op catalog_job_list of the site (the id of an agent job of that environment, push key of this PC)
                              or from a file; the keeper decides (SPEC §3.4c п. 6.3)

The cards (URLs, titles) live only in /srv/data/web/SLUG/cards.sqlite3 of the person user; the site carries end-to-end encrypted
envelopes. NOTHING here has been run against homehub by the developer of this file; see the deployment order in the report of F16d.1.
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

NAME = 'web'
KIND = 'web'
CODE = f'/opt/{NAME}-keeper'
CLI = f'{CODE}/keeper.py'
CONF = f'/etc/{NAME}-keeper'
DATA = f'/srv/data/{NAME}'
HANDLER = ['/usr/bin/python3', CLI, '--root', DATA + '/{slug}', 'relay-handler']
PAGE_ACTIONS = keeper.PAGE_ACTIONS
AGENT_ACTIONS = keeper.AGENT_ACTIONS
AGENT_HANDLERS = keeper.AGENT_HANDLERS
CODE_FILES = ('keeper.py', 'cardstore.py')
PAGE = 100  # candidates per request of catalog_job_list


def agent_rules():
    return relayctl.agent_rules(MODULE / 'module.json', AGENT_ACTIONS, AGENT_HANDLERS)


def _tar():
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz') as tar:
        for name in CODE_FILES:
            info = tar.gettarinfo(MODULE / 'home' / name, name)
            info.uid = info.gid = 0
            info.mode = 0o644
            with (MODULE / 'home' / name).open('rb') as fh:
                tar.addfile(info, fh)
    return buf.getvalue()


def plan_of(args=None) -> dict:
    rules = agent_rules()
    return {'module': NAME, 'copy': {n: len((MODULE / 'home' / n).read_bytes()) for n in CODE_FILES}, 'to': CODE,
            'handler': HANDLER, 'envFile': f'{CONF}/{{slug}}.env', 'write': [f'{DATA}/{{slug}}'], 'onlyIf': f'{CONF}/{{slug}}.env',
            'pageActions': list(PAGE_ACTIONS), 'agentActions': sorted(rules), 'dataDir': f'{DATA}/{{slug}} (0700, owner aiwb-<slug>)',
            'add': 'add SLUG --env E writes the env file with AIWB_ENV=E; the handler refuses every call whose HOME_RELAY_ENV differs',
            'runsAgainstHomehub': False}


def plan(args):
    print(json.dumps(plan_of(args), indent=1))


def people(args):
    return [n.removesuffix('.env') for n in ssh(args, f'ls {CONF} 2>/dev/null || true').split()
            if n.endswith('.env') and relayctl.SLUG.match(n.removesuffix('.env'))]


def deploy(args):
    rules = agent_rules()  # before anything changes on the hub: a bad manifest ends the deploy here
    ssh(args, f'set -e; t=$(mktemp -d); sudo tar -xzf - -C "$t"; sudo rm -rf {CODE}.new; sudo mkdir -p {CODE}.new;'
              f' sudo cp -a "$t"/. {CODE}.new/; sudo rm -rf "$t" {CODE}.old; [ -d {CODE} ] && sudo mv {CODE} {CODE}.old;'
              f' sudo mv {CODE}.new {CODE}; sudo chmod -R a+rX,go-w {CODE}; sudo mkdir -p {CONF} {DATA};'
              f' sudo chmod 755 {CONF}; sudo chmod 711 {DATA}', _tar())
    failed = relayctl.register(args, NAME, HANDLER, env_file=f'{CONF}/{{slug}}.env', write=[f'{DATA}/{{slug}}'],
                               only_if=f'{CONF}/{{slug}}.env', page_actions=PAGE_ACTIONS, agent_actions=rules)
    print(json.dumps({'deployed': CODE, 'people': people(args), 'relayHandler': NAME, 'notStarted': sorted(set(failed or []))}))


def add(args):
    slug = slug_ok(args.slug)
    if not relayctl.ENV_RE.match(args.env):
        sys.exit('env: an environment id')
    user = accountctl.person_user(slug)
    accountctl.ensure_person(args, slug)
    ssh(args, f'set -e; sudo install -d -m 0700 -o {user} -g {user} {DATA}/{slug};'
              f' sudo tee {CONF}/{slug}.env >/dev/null; sudo chown root:{user} {CONF}/{slug}.env;'
              f' sudo chmod 0640 {CONF}/{slug}.env', f'AIWB_ENV={args.env}\n'.encode())
    ssh(args, f'sudo systemctl try-restart home-relay@{slug}.service', check=False)  # the worker serves the module only with an env file
    print(json.dumps({'slug': slug, 'user': user, 'data': f'{DATA}/{slug}', 'env': args.env}))


def keeper_cmd(args, slug, rest, data=None):
    """keeper.py as the person user with the person's env file (what the relay handler is bound to)."""
    slug = slug_ok(slug)
    user = accountctl.person_user(slug)
    cmd = ('sudo systemd-run --quiet --wait --pipe --collect'
           f' -p User={user} -p Group={user} -p EnvironmentFile={CONF}/{slug}.env'
           f' -p ProtectSystem=strict -p ReadWritePaths={DATA}/{slug} -p ProtectHome=yes -p PrivateTmp=yes'
           f' /usr/bin/python3 {CLI} --root {DATA}/{slug} ' + ' '.join(shlex.quote(a) for a in rest))
    return ssh(args, cmd, data=data)


def co_call(op, params, timeout=40):
    """Host op of db.php with the home PC's key (keyring aiwb/co-push, account default). Same way as wactl.co_call."""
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
        sys.exit('catalog-bind: no site address or no host key (keyring aiwb/co-push)')
    raw = gzip.compress(json.dumps({'op': op, **params}, ensure_ascii=False).encode())
    req = urllib.request.Request(url, data=json.dumps({'gz': base64.b64encode(raw).decode()}).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', 'X-CO-Push-Key': key, 'User-Agent': 'webctl/0.1.0'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        sys.exit(f'catalog-bind: site answered http {e.code}')


def fetch_candidates(job, kind=KIND, call=None, limit=PAGE, max_pages=50):
    """All candidates of `kind` of the job's environment from catalog_job_list, page by page (SPEC §3.4c п. 6.1). The environment and
    the scope come from the job's row on the site; a restricted job gets nothing. `call` is replaceable for tests."""
    call = call or co_call
    items, offset = [], 0
    for _ in range(max_pages):
        page = call('catalog_job_list', {'jobId': job, 'kind': kind, 'limit': limit, 'offset': offset})
        if not isinstance(page, dict) or page.get('ok') is not True or not isinstance(page.get('items'), list):
            sys.exit('catalog-bind: the register did not answer (' + str((page or {}).get('error') if isinstance(page, dict) else 'bad answer')[:60] + ')')
        items += page['items']
        if page.get('more') is not True:
            break
        offset += limit
    return [c for c in items if isinstance(c, dict) and c.get('kind') == kind]


def catalog_bind(args, fetch=None, run=None):
    if args.candidates:
        items = json.loads(Path(args.candidates).read_text(encoding='utf-8'))
    else:
        job = args.job or os.environ.get('AIWB_JOB_ID', '')
        if not job:
            sys.exit('catalog-bind: --job JOB (an agent job of the environment) or --candidates FILE')
        items = (fetch or fetch_candidates)(job)
    raw = (run or keeper_cmd)(args, args.slug, ['catalog-bind', '-'], data=json.dumps(items, ensure_ascii=False).encode('utf-8'))
    sys.stdout.write(raw)
    return raw


def forget(args):
    sys.stdout.write(keeper_cmd(args, args.slug, ['forget', args.addr]))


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


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--host', default=os.environ.get('HOMEHUB_HOST', 'homehub'))
    p.add_argument('--user', default=os.environ.get('HOMEHUB_USER', os.environ.get('USERNAME', 'root')).lower())
    p.add_argument('--key', default=os.environ.get('HOMEHUB_KEY', '~/.ssh/id_ed25519'))
    sub = p.add_subparsers(dest='cmd', required=True)
    sub.add_parser('plan')
    sub.add_parser('deploy')
    a = sub.add_parser('add')
    a.add_argument('slug')
    a.add_argument('--env', required=True)
    s = sub.add_parser('status')
    s.add_argument('slug', nargs='?')
    f = sub.add_parser('forget')
    f.add_argument('slug')
    f.add_argument('addr')
    c = sub.add_parser('catalog-bind')
    c.add_argument('slug')
    c.add_argument('--job', default='')
    c.add_argument('--candidates', default='')
    args = p.parse_args(argv)
    {'plan': plan, 'deploy': deploy, 'add': add, 'status': status, 'forget': forget, 'catalog-bind': catalog_bind}[args.cmd](args)


if __name__ == '__main__':
    main()
