# SPDX-License-Identifier: AGPL-3.0-or-later
"""Deploy the private web keeper using the existing home-relay administration layer.
Only plan is read-only. deploy and add change the host and require owner authorization.
"""
import argparse,json,os,re,sys
from pathlib import Path
MODULE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(MODULE.parent/'home-relay/home/hub'))
import relayctl
PAGE=('sync_status','ingest','obj_get','obj_links','obj_changes','search')
AGENT=('obj_get','obj_links','obj_changes','search')
def registration():
 return dict(exec=['/usr/bin/python3','/opt/web/keeper.py'],envFile='/etc/web/{slug}.env',
             pageActions=list(PAGE),agentActions=relayctl.agent_rules(MODULE/'module.json',AGENT))
def deploy(a):
 r=registration()
 relayctl.ssh(a,'set -e; sudo install -d -m 0755 /opt/web /etc/web; sudo install -d -m 0711 /srv/data/web; '
  'sudo tee /opt/web/keeper.py.new >/dev/null; sudo chmod 0644 /opt/web/keeper.py.new; '
  'if [ -f /opt/web/keeper.py ]; then sudo cp -p /opt/web/keeper.py /opt/web/keeper.py.previous; fi; '
  'sudo mv /opt/web/keeper.py.new /opt/web/keeper.py',(MODULE/'home/keeper.py').read_bytes())
 failed=relayctl.register(a,'cordyceps-browser',r['exec'],env_file=r['envFile'],write=['/srv/data/web/{slug}'],
  only_if=r['envFile'],page_actions=PAGE,agent_actions=r['agentActions'])
 print(json.dumps({'deployed':'cordyceps-browser','notStarted':failed or []}))
def add(a):
 slug=relayctl.slug_ok(a.slug)
 if not re.fullmatch(r'[a-z0-9-]{1,40}',a.env):raise SystemExit('invalid environment')
 # An existing person record is authoritative; never invent or change a binding.
 record=json.loads(relayctl.ssh(a,f'sudo cat /etc/freedom-accounts/{slug}.json'))
 if record.get('env')!=a.env:raise SystemExit('person environment does not match')
 user=relayctl.accountctl.person_user(slug)
 body=f'AIWB_ENV={a.env}\nWEB_STORE=/srv/data/web/{slug}\n'.encode()
 relayctl.ssh(a,f'set -e; sudo install -d -m 0700 -o {user} -g {user} /srv/data/web/{slug}; '
  f'sudo tee /etc/web/{slug}.env.new >/dev/null; sudo chown root:{user} /etc/web/{slug}.env.new; '
  f'sudo chmod 0640 /etc/web/{slug}.env.new; sudo mv /etc/web/{slug}.env.new /etc/web/{slug}.env',body)
 relayctl.ssh(a,f'sudo systemctl try-restart home-relay@{slug}.service')
 print(json.dumps({'configured':slug,'env':a.env}))
def main():
 p=argparse.ArgumentParser(description=__doc__)
 p.add_argument('--host',default=os.environ.get('HOMEHUB_HOST','homehub'))
 p.add_argument('--user',default=os.environ.get('HOMEHUB_USER',os.environ.get('USERNAME','root')).lower())
 p.add_argument('--key',default=os.environ.get('HOMEHUB_KEY','~/.ssh/id_ed25519'))
 sub=p.add_subparsers(dest='cmd',required=True);sub.add_parser('plan');sub.add_parser('deploy')
 a=sub.add_parser('add');a.add_argument('slug');a.add_argument('--env',required=True)
 a=p.parse_args()
 if a.cmd=='plan':print(json.dumps(registration(),indent=2))
 elif a.cmd=='deploy':deploy(a)
 else:add(a)
if __name__=='__main__':main()
