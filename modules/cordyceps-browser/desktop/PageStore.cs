// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using CO.Core.Auth;
namespace CO.Module.Web;

public sealed record PageCard(string Id, DateTimeOffset Discovered, string[] Versions, string Scope="legacy");
public sealed record PageEvent(string Id,long Seq,string Page,string Kind,DateTimeOffset At,string? Version,int? Characters,string? Target);
public sealed record PageLink(string Id,string From,string To,string Version,long Seq,DateTimeOffset At);
public sealed record PageLedger(int Schema,PageCard[] Cards,PageEvent[] Events,PageLink[] Links,long Seq);

// Device-local keeper. Never persist URLs, titles, page text or caller-supplied descriptions in its index.
public sealed class PageStore
{
    readonly string file, env; readonly ISecretStore secrets;
    readonly object gate=new();
    public PageStore(string directory,string environment,ISecretStore vault) {
        if(!Regex.IsMatch(environment,@"\A[a-z0-9-]{1,40}\z"))throw new ArgumentException("Invalid environment");
        env=environment;secrets=vault;Directory.CreateDirectory(directory);file=Path.Combine(directory,"cards-"+env+".json");
    }
    string Key(string id)=>"aiwb/web/"+env+"/"+id;
    public string Address(PageCard c)=>$"aiwb://{env}/cordyceps-browser/page/{c.Id}";
    public static bool Allowed(string url)=>Uri.TryCreate(url,UriKind.Absolute,out var u) && u.Scheme is "https" or "http" && u.UserInfo.Length==0;
    static bool Id(string? id)=>id is not null && Regex.IsMatch(id,@"\A[0-9a-f]{32}\z");
    static bool Scope(string? s)=>s=="legacy" || Id(s);
    static string Hash(string s)=>"rendered-text-sha256:"+Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(s))).ToLowerInvariant();
    static bool Version(string? v)=>v is not null && Regex.IsMatch(v,@"\Arendered-text-sha256:[0-9a-f]{64}\z");
    PageLedger Read() {
        if(!File.Exists(file))return new(1,[],[],[],0);
        if(new FileInfo(file).Length>16*1024*1024)throw new InvalidDataException("Index too large");
        var text=File.ReadAllText(file);
        var s=text.TrimStart().StartsWith("[")?new PageLedger(1,JsonSerializer.Deserialize<PageCard[]>(text)??[],[],[],0):JsonSerializer.Deserialize<PageLedger>(text);
        if(s is null || s.Schema!=1 || s.Cards is null || s.Events is null || s.Links is null || s.Cards.Length>500 || s.Events.Length>10000 || s.Links.Length>5000 || s.Seq<0
            || s.Cards.Any(c=>c is null || !Id(c.Id) || !Scope(c.Scope) || c.Versions is null || c.Versions.Length>100 || c.Versions.Any(v=>!Version(v)))
            || s.Cards.Select(c=>c.Id).Distinct().Count()!=s.Cards.Length
            || s.Events.Any(e=>e is null || !Id(e.Id) || !Id(e.Page) || e.Seq<=0 || e.Seq>s.Seq || e.Kind is not ("discover" or "read" or "use") || (e.Version is not null && !Version(e.Version)) || e.Characters is <0 or >60000 || (e.Target is not null && !Chat(e.Target)))
            || s.Events.Select(e=>e.Id).Distinct().Count()!=s.Events.Length
            || s.Links.Any(l=>l is null || !Regex.IsMatch(l.Id,@"\Alnk_[0-9A-HJKMNP-TV-Z]{26}\z") || !Id(l.From) || !Chat(l.To) || !Version(l.Version) || l.Seq<=0 || l.Seq>s.Seq))
            throw new InvalidDataException("Invalid card index");
        return s;
    }
    FileStream WriterLock() {
        for(var attempt=0;;attempt++) {
            try{return new FileStream(file+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
            catch(IOException) when(attempt<20){Thread.Sleep(25);}
        }
    }
    void Write(PageLedger s) {
        if(s.Events.Length>10000 || s.Links.Length>5000)throw new InvalidOperationException("Keeper history full");
        var temp=file+".tmp";File.WriteAllText(temp,JsonSerializer.Serialize(s));File.Move(temp,file,true);
    }
    public PageCard[] List(){lock(gate)return Read().Cards;}
    public string? Locator(PageCard c){lock(gate)return List().Any(p=>p.Id==c.Id)?secrets.Read(Key(c.Id)):null;}
    // eventId is generated at the observation boundary; retry the same event, never invent a new one on retry.
    public PageCard Save(string url,string? extractedText=null,string scope="legacy",string? eventId=null) {
        if(!Allowed(url)||Encoding.UTF8.GetByteCount(url)>2000||!Scope(scope)||extractedText?.Length>60000)throw new ArgumentException("Invalid observation");
        eventId??=Guid.NewGuid().ToString("N");if(!Id(eventId))throw new ArgumentException("Invalid event ID");
        lock(gate){using var writer=WriterLock();var state=Read();
            var cards=state.Cards.ToList();var card=cards.FirstOrDefault(c=>c.Scope==scope && secrets.Read(Key(c.Id))==url);
            var version=extractedText is null?null:Hash(extractedText);var kind=extractedText is null?"discover":"read";
            var prior=state.Events.FirstOrDefault(e=>e.Id==eventId);
            if(prior is not null){
                if(card is null||prior.Page!=card.Id||prior.Kind!=kind||prior.Version!=version||prior.Characters!=extractedText?.Length)throw new InvalidOperationException("event_conflict");
                return card;
            }
            bool added=card is null;if(added&&cards.Count>=500)throw new InvalidOperationException("Card limit reached");
            card??=new(Guid.NewGuid().ToString("N"),DateTimeOffset.UtcNow,[],scope);
            if(version is not null&&!card.Versions.Contains(version)){
                if(card.Versions.Length>=100)throw new InvalidOperationException("Version limit reached");
                card=card with {Versions=card.Versions.Append(version).ToArray()};
            }
            cards.RemoveAll(c=>c.Id==card.Id);cards.Add(card);
            var ev=new PageEvent(eventId,state.Seq+1,card.Id,kind,DateTimeOffset.UtcNow,version,extractedText?.Length,null);
            if(added)secrets.Write(Key(card.Id),url);
            try{Write(state with {Cards=cards.ToArray(),Events=state.Events.Append(ev).ToArray(),Seq=ev.Seq});}
            catch{if(added)secrets.Delete(Key(card.Id));throw;}
            return card;
        }
    }
    bool Chat(string addr)=>Regex.IsMatch(addr,@"\Aaiwb://"+Regex.Escape(env)+@"/co/chat/CHAT-[0-9]{14}-[A-Z0-9]{4}\z");
    PageCard Find(PageLedger state,string addr) {
        var prefix=$"aiwb://{env}/cordyceps-browser/page/";
        var part=addr.StartsWith(prefix,StringComparison.Ordinal)?addr[prefix.Length..]:"";
        var pieces=part.Split('@');var id=pieces[0];
        if(pieces.Length>2 || !Id(id))throw new KeyNotFoundException("not_found");
        var card=state.Cards.FirstOrDefault(c=>c.Id==id)??throw new KeyNotFoundException("not_found");
        if(pieces.Length==2 && !card.Versions.Contains(Uri.UnescapeDataString(pieces[1])))throw new KeyNotFoundException("not_found");
        return card;
    }
    static string? RequestedVersion(string addr)=>addr.Contains('@')?Uri.UnescapeDataString(addr[(addr.IndexOf('@')+1)..]):null;
    public string? LatestRead(string addr){lock(gate){var s=Read();var c=Find(s,addr);return s.Events.LastOrDefault(e=>e.Page==c.Id&&e.Kind=="read")?.Version;}}
    // Links stay proposed until the CO keeper verifies the chat and its access; an address is not proof of access.
    public PageLink Use(string addr,string version,string chat,string eventId) {
        if(!Version(version)||!Chat(chat)||!Id(eventId))throw new ArgumentException("Invalid use event");
        lock(gate){using var writer=WriterLock();var s=Read();var card=Find(s,addr);
            if(!card.Versions.Contains(version))throw new ArgumentException("Unknown representation");
            var prior=s.Events.FirstOrDefault(e=>e.Id==eventId);
            if(prior is not null && (prior.Kind!="use"||prior.Page!=card.Id||prior.Version!=version||prior.Target!=chat))throw new InvalidOperationException("event_conflict");
            var link=s.Links.FirstOrDefault(l=>l.From==card.Id&&l.To==chat&&l.Version==version);
            if(prior is not null)return link??throw new InvalidDataException("Missing link");
            var ev=new PageEvent(eventId,s.Seq+1,card.Id,"use",DateTimeOffset.UtcNow,version,null,chat);
            link??=new PageLink(Ulid(),card.Id,chat,version,ev.Seq,ev.At);
            Write(s with {Links=s.Links.Any(l=>l.Id==link.Id)?s.Links:s.Links.Append(link).ToArray(),Events=s.Events.Append(ev).ToArray(),Seq=ev.Seq});return link;
        }
    }
    static string Ulid(){
        const string alphabet="0123456789ABCDEFGHJKMNPQRSTVWXYZ";
        var bytes=RandomNumberGenerator.GetBytes(16);var ms=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        for(int i=5;i>=0;i--){bytes[i]=(byte)ms;ms>>=8;}
        var n=new System.Numerics.BigInteger(bytes,isUnsigned:true,isBigEndian:true);var chars=new char[26];
        for(int i=25;i>=0;i--){chars[i]=alphabet[(int)(n&31)];n>>=5;}return "lnk_"+new string(chars);
    }
    JsonObject LinkView(PageLink l)=>new(){["id"]=l.Id,["from"]=$"aiwb://{env}/cordyceps-browser/page/{l.From}@{Uri.EscapeDataString(l.Version)}",["to"]=l.To,["type"]="cordyceps-browser.used-in",["base"]="related",["by"]="person:"+env,["rule"]="cordyceps-browser.explicit-use",["state"]="proposed",["rev"]=1,["deleted"]=false,["change_seq"]=l.Seq,["at"]=l.At.ToString("O")};
    public JsonObject Get(string addr) {
        lock(gate){var s=Read();var c=Find(s,addr);var v=RequestedVersion(addr);
            return new(){["addr"]=v is null?Address(c):Address(c)+"@"+Uri.EscapeDataString(v),["kind"]="cordyceps-browser.page",["fn"]="Web page "+c.Id[..6],["note"]="Explicitly saved page; private locator held on this device",["status"]="live",["level"]=4,["rev"]=s.Events.Count(e=>e.Page==c.Id),["versions"]=JsonSerializer.SerializeToNode(v is null?c.Versions:new[]{v}),["events"]=JsonSerializer.SerializeToNode(s.Events.Where(e=>e.Page==c.Id&&(v is null||e.Version==v)).TakeLast(100))};
        }
    }
    public JsonObject Links(string addr,int limit=30) {
        if(limit is <1 or >100)throw new ArgumentOutOfRangeException(nameof(limit));
        lock(gate){var s=Read();PageLink[] matches;
            if(Chat(addr))matches=s.Links.Where(l=>l.To==addr).ToArray();
            else {var c=Find(s,addr);matches=s.Links.Where(l=>l.From==c.Id&&(RequestedVersion(addr) is not string v||l.Version==v)).ToArray();}
            return new(){["links"]=new JsonArray(matches.OrderByDescending(l=>l.Seq).Take(limit).Select(l=>(JsonNode)LinkView(l)).ToArray()),["more"]=matches.Length>limit};
        }
    }
    public JsonObject SyncBatch(long since,int limit=50) {
        if(since<0||limit is <1 or >100)throw new ArgumentOutOfRangeException();
        lock(gate){using var writer=WriterLock();var state=Read();
            var sourceFile=file+".source";
            string source;
            if(File.Exists(sourceFile))source=File.ReadAllText(sourceFile);
            else {source=Guid.NewGuid().ToString("N");var temp=sourceFile+"."+Guid.NewGuid().ToString("N")+".tmp";File.WriteAllText(temp,source);File.Move(temp,sourceFile);}
            if(!Id(source))throw new InvalidDataException("Invalid source identity");
            var events=state.Events.Where(e=>e.Seq>since).OrderBy(e=>e.Seq).Take(limit).ToArray();
            var ids=events.Select(e=>e.Page).ToHashSet();var seqs=events.Select(e=>e.Seq).ToHashSet();
            return new(){["source"]=source,["events"]=JsonSerializer.SerializeToNode(events),
                ["cards"]=JsonSerializer.SerializeToNode(state.Cards.Where(c=>ids.Contains(c.Id)).Select(c=>new {c.Id,c.Discovered})),
                ["links"]=JsonSerializer.SerializeToNode(state.Links.Where(l=>seqs.Contains(l.Seq)))};
        }
    }
    public JsonObject Changes(long since,int limit=30) {
        if(since<0||limit is <1 or >100)throw new ArgumentOutOfRangeException();
        lock(gate){var s=Read();var events=s.Events.Where(e=>e.Seq>since).OrderBy(e=>e.Seq).Take(limit+1).ToArray();
            return new(){["events"]=JsonSerializer.SerializeToNode(events.Take(limit)),["next"]=events.Length==0?since:events.Take(limit).Last().Seq,["more"]=events.Length>limit};
        }
    }
}
