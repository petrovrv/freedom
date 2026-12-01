# SPDX-License-Identifier: AGPL-3.0-or-later
"""Private metadata keeper. Bound environment comes only from the relay service, never a request."""
import json, os, re, sqlite3, sys
from urllib.parse import unquote, quote

ID = re.compile(r'[0-9a-f]{32}')
VERSION = re.compile(r'rendered-text-sha256:[0-9a-f]{64}')
LINK = re.compile(r'lnk_[0-9A-HJKMNP-TV-Z]{26}')
def exact(pattern, value): return isinstance(value,str) and pattern.fullmatch(value) is not None
def integer(n, low, high): return type(n) is int and low <= n <= high
def canonical(value): return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=True)

class Keeper:
    def __init__(self, path, env):
        if not re.fullmatch(r'[a-z0-9-]{1,40}',env): raise ValueError('bad_binding')
        self.env=env
        self.chat=re.compile(r'aiwb://'+re.escape(env)+r'/co/chat/CHAT-[0-9]{14}-[A-Z0-9]{4}')
        self.db=sqlite3.connect(path)
        self.db.executescript("""
CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pages(id TEXT PRIMARY KEY,source TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,source TEXT NOT NULL,local_seq INTEGER NOT NULL,page TEXT NOT NULL,kind TEXT NOT NULL,version TEXT,target TEXT,payload TEXT NOT NULL,change_seq INTEGER NOT NULL UNIQUE,UNIQUE(source,local_seq));
CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,source TEXT NOT NULL,from_id TEXT NOT NULL,to_addr TEXT NOT NULL,version TEXT NOT NULL,at TEXT NOT NULL,change_seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS links_to ON links(to_addr);
""")
        self.db.commit()
    def source(self, args):
        source=args.get('source')
        if not exact(ID,source): raise ValueError('bad_source')
        row=self.db.execute('SELECT seq FROM sources WHERE id=?',(source,)).fetchone()
        return {'source':source,'since':row[0] if row else 0}
    def ingest(self,args):
        source=args.get('source');events=args.get('events');cards=args.get('cards');links=args.get('links')
        if not exact(ID,source) or not isinstance(events,list) or not 1<=len(events)<=100 or not isinstance(cards,list) or len(cards)>100 or not isinstance(links,list) or len(links)>100: raise ValueError('bad_batch')
        if len(canonical(args))>512000: raise ValueError('batch_too_large')
        # Reject unrecognised data instead of accidentally persisting a URL, title, text, or access token.
        if set(args)!={'source','events','cards','links'}:raise ValueError('bad_batch')
        for c in cards:
            if not isinstance(c,dict) or set(c)!={'Id','Discovered'} or not exact(ID,c['Id']) or not self.time(c['Discovered']):raise ValueError('bad_card')
        for e in events:
            if not isinstance(e,dict) or set(e)!={'Id','Seq','Page','Kind','At','Version','Characters','Target'}:raise ValueError('bad_event')
            if not exact(ID,e['Id']) or not exact(ID,e['Page']) or not integer(e['Seq'],1,1000000000) or not self.time(e['At']):raise ValueError('bad_event')
            if e['Kind']=='discover':
                if any(e[k] is not None for k in ('Version','Characters','Target')):raise ValueError('bad_discover')
            elif e['Kind']=='read':
                if not exact(VERSION,e['Version']) or not integer(e['Characters'],0,60000) or e['Target'] is not None:raise ValueError('bad_read')
            elif e['Kind']=='use':
                if not exact(VERSION,e['Version']) or e['Characters'] is not None or not exact(self.chat,e['Target']):raise ValueError('bad_use')
            else:raise ValueError('bad_kind')
        for l in links:
            if not isinstance(l,dict) or set(l)!={'Id','From','To','Version','Seq','At'} or not exact(LINK,l['Id']) or not exact(ID,l['From']) or not exact(self.chat,l['To']) or not exact(VERSION,l['Version']) or not integer(l['Seq'],1,1000000000) or not self.time(l['At']):raise ValueError('bad_link')
        self.db.execute('BEGIN IMMEDIATE')
        try:
            count=self.db.execute('SELECT count(*) FROM events').fetchone()[0]
            since=self.source({'source':source})['since']
            seq=self.db.execute('SELECT coalesce(max(change_seq),0) FROM events').fetchone()[0]
            for c in cards:
                prior=self.db.execute('SELECT source,created FROM pages WHERE id=?',(c['Id'],)).fetchone()
                if prior and prior!=(source,c['Discovered']):raise ValueError('page_conflict')
                self.db.execute('INSERT OR IGNORE INTO pages VALUES(?,?,?)',(c['Id'],source,c['Discovered']))
            for e in events:
                raw=canonical(e);prior=self.db.execute('SELECT source,payload FROM events WHERE id=?',(e['Id'],)).fetchone()
                if prior:
                    if prior!=(source,raw):raise ValueError('event_conflict')
                    continue
                if count>=100000:raise ValueError('history_full')
                count+=1
                if e['Seq']!=since+1:raise ValueError('sequence_gap')
                owner=self.db.execute('SELECT source FROM pages WHERE id=?',(e['Page'],)).fetchone()
                if owner!=(source,):raise ValueError('unknown_page')
                if e['Kind']=='use' and not self.db.execute("SELECT 1 FROM events WHERE page=? AND kind='read' AND version=?",(e['Page'],e['Version'])).fetchone():raise ValueError('unknown_version')
                seq+=1;since=e['Seq']
                self.db.execute('INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)',(e['Id'],source,since,e['Page'],e['Kind'],e['Version'],e['Target'],raw,seq))
            for l in links:
                matching=self.db.execute("SELECT change_seq FROM events WHERE source=? AND local_seq=? AND page=? AND kind='use' AND version=? AND target=?",(source,l['Seq'],l['From'],l['Version'],l['To'])).fetchone()
                if not matching:raise ValueError('link_without_use')
                data=(source,l['From'],l['To'],l['Version'],l['At'],matching[0]);prior=self.db.execute('SELECT source,from_id,to_addr,version,at,change_seq FROM links WHERE id=?',(l['Id'],)).fetchone()
                if prior and prior!=data:raise ValueError('link_conflict')
                self.db.execute('INSERT OR IGNORE INTO links VALUES(?,?,?,?,?,?,?)',(l['Id'],)+data)
            for e in events:
                if e['Kind']=='use' and not self.db.execute('SELECT 1 FROM links WHERE source=? AND from_id=? AND version=? AND to_addr=?',(source,e['Page'],e['Version'],e['Target'])).fetchone():raise ValueError('use_without_link')
            self.db.execute('INSERT INTO sources VALUES(?,?) ON CONFLICT(id) DO UPDATE SET seq=excluded.seq',(source,since));self.db.commit()
            return {'source':source,'since':since}
        except Exception:self.db.rollback();raise
    @staticmethod
    def time(value):return isinstance(value,str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(?:Z|[+-][0-9]{2}:[0-9]{2})',value) is not None and len(value)<=40
    def address(self,pid,version=None):return f'aiwb://{self.env}/cordyceps-browser/page/{pid}'+('' if version is None else '@'+quote(version,safe=''))
    def resolve(self,addr):
        if not isinstance(addr,str):raise ValueError('not_found')
        m=re.fullmatch(r'aiwb://'+re.escape(self.env)+r'/cordyceps-browser/page/([0-9a-f]{32})(?:@([^/#?]+))?',addr)
        if not m:raise ValueError('not_found')
        pid=m[1];version=unquote(m[2]) if m[2] else None
        if not self.db.execute('SELECT 1 FROM pages WHERE id=?',(pid,)).fetchone():raise ValueError('not_found')
        if version and not self.db.execute('SELECT 1 FROM events WHERE page=? AND version=?',(pid,version)).fetchone():raise ValueError('not_found')
        return pid,version
    def get(self,args):
        pid,v=self.resolve(args.get('addr'))
        rows=self.db.execute('SELECT payload FROM events WHERE page=? ORDER BY change_seq',(pid,)).fetchall()
        events=[json.loads(x[0]) for x in rows];events=[e for e in events if v is None or e['Version']==v]
        versions=list(dict.fromkeys(e['Version'] for e in events if e['Kind']=='read'))
        return {'addr':self.address(pid,v),'kind':'cordyceps-browser.page','fn':'Web page '+pid[:6],'status':'live','level':4,'rev':len(events),'note':'Private page; locator stays on its browser device','versions':versions,'events':events[-100:]}
    def link_view(self,row):
        lid,pid,to,version,at,seq=row
        return {'id':lid,'from':self.address(pid,version),'to':to,'type':'cordyceps-browser.used-in','base':'related','by':'person:'+self.env,'rule':'cordyceps-browser.explicit-use','state':'proposed','rev':1,'at':at,'deleted':False,'change_seq':seq,'w':0.5}
    def links(self,args):
        addr=args.get('addr');limit=args.get('limit',30)
        if not integer(limit,1,100):raise ValueError('bad_limit')
        if exact(self.chat,addr):where='to_addr=?';params=[addr]
        else:
            pid,v=self.resolve(addr);where='from_id=?';params=[pid]
            if v:where+=' AND version=?';params.append(v)
        rows=self.db.execute('SELECT id,from_id,to_addr,version,at,change_seq FROM links WHERE '+where+' ORDER BY change_seq DESC LIMIT ?',params+[limit+1]).fetchall()
        return {'links':[self.link_view(x) for x in rows[:limit]],'more':len(rows)>limit}
    def changes(self,args):
        since=args.get('since',0);limit=args.get('limit',30)
        if not integer(since,0,1000000000) or not integer(limit,1,100):raise ValueError('bad_cursor')
        rows=self.db.execute('SELECT change_seq,payload FROM events WHERE change_seq>? ORDER BY change_seq LIMIT ?',(since,limit+1)).fetchall()
        return {'events':[dict(json.loads(p),change_seq=s) for s,p in rows[:limit]],'next':rows[min(len(rows),limit)-1][0] if rows else since,'more':len(rows)>limit}
    def search(self,args):
        query=args.get('query','');limit=args.get('limit',30)
        if not isinstance(query,str) or len(query)>80 or not integer(limit,1,100):raise ValueError('bad_query')
        # No page titles/content are mirrored. Search opaque ID or canonical address only.
        if query.startswith('aiwb://'):
            try:needle=self.resolve(query)[0]
            except ValueError:return {'cards':[],'more':False}
        else:needle=query
        if needle and not re.fullmatch(r'[0-9a-f]{1,32}',needle):return {'cards':[],'more':False}
        rows=self.db.execute('SELECT id FROM pages WHERE id LIKE ? ORDER BY created DESC LIMIT ?',(needle+'%',limit+1)).fetchall()
        return {'cards':[self.get({'addr':self.address(p[0])}) for p in rows[:limit]],'more':len(rows)>limit}
    def call(self,action,args):
        methods={'sync_status':self.source,'ingest':self.ingest,'obj_get':self.get,'obj_links':self.links,'obj_changes':self.changes,'search':self.search}
        if action not in methods or not isinstance(args,dict):raise ValueError('bad_action')
        return methods[action](args)

def main():
    env=os.environ.get('AIWB_ENV','')
    if env!=os.environ.get('HOME_RELAY_ENV') or os.environ.get('HOME_RELAY_MODULE')!='cordyceps-browser':raise SystemExit('bad_binding')
    root=os.environ['WEB_STORE'];os.makedirs(root,mode=0o700,exist_ok=True);keeper=Keeper(os.path.join(root,'web.sqlite3'),env)
    for line in sys.stdin:
        try:
            if len(line)>700000:raise ValueError('request_too_large')
            request=json.loads(line)
            if request.get('op')=='status':answer={'status':{'bound':True}}
            elif request.get('op')=='call':answer={'ok':True,'result':keeper.call(request.get('action'),request.get('args',{}))}
            else:raise ValueError('bad_request')
        except ValueError as e:answer={'ok':False,'error':str(e) if str(e) in {'not_found','event_conflict','sequence_gap','bad_binding','history_full'} else 'bad_request'}
        except Exception:answer={'ok':False,'error':'keeper_error'}
        print(json.dumps(answer,separators=(',',':')),flush=True)
if __name__=='__main__':main()
