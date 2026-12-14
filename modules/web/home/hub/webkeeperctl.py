# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper of the web page cards on the home server, managed from a PC over SSH (Linux host with systemd). SPEC §3.4c, stage F16d.1.

  plan                        print what deploy and add would do (no connection, nothing changed) - read it before the first deploy
  deploy                      copy home/keeper.py, home/cardstore.py and home/exclusions.py to /opt/aiwb-web, register the handler with the home relay
                              (module home-relay): the page: resolve, obj_get, obj_links, obj_changes, status, link_decide, recent and proposed (NOT observe); an agent: the seven actions of the manifest, observe and catalog_bind through their `_agent` handlers
  add SLUG --env E            person user aiwb-SLUG (provider-accounts), /srv/data/aiwb-web/SLUG (0700),
                              /etc/aiwb-web/SLUG.env (AIWB_ENV of the owner's environment)
  status [SLUG]               counters only (objects, events, links, limits, error codes) and the relay worker state
  forget SLUG ADDR            delete one object with its locators, versions, events and links; retain a reversible no-reregister rule (SPEC §3.4c п. 7)

The cards (URLs, titles) live only in /srv/data/aiwb-web/SLUG/cards.sqlite3 of the person user; the channel of the relay is encrypted.
catalog-bind is NOT here: the site's register is read by an agent job on the home PC (tools/toolbox/apps.py catalog-bind), the homehub has no host key.
The prefix aiwb- and the name webkeeperctl.py keep this apart from cordyceps-browser (webctl.py, /opt/web, /etc/web, /srv/data/web). NOTHING here has been run against homehub by the developer of this file; see the deployment order in the report of F16d.1.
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
CODE = f'/opt/aiwb-{NAME}'
CLI = f'{CODE}/keeper.py'
CONF = f'/etc/aiwb-{NAME}'
DATA = f'/srv/data/aiwb-{NAME}'
HANDLER = ['/usr/bin/python3', CLI, '--root', DATA + '/{slug}', 'relay-handler']
PAGE_ACTIONS = keeper.PAGE_ACTIONS
AGENT_ACTIONS = keeper.AGENT_ACTIONS
AGENT_HANDLERS = keeper.AGENT_HANDLERS
CODE_FILES = ('aiwb_objaddr.py', 'keeper.py', 'cardstore.py', 'link_decay.py', 'exclusions.py', 'enrichment.py')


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
    args = p.parse_args(argv)
    {'plan': plan, 'deploy': deploy, 'add': add, 'status': status, 'forget': forget}[args.cmd](args)


if __name__ == '__main__':
    main()
