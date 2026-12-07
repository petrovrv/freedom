// SPDX-License-Identifier: AGPL-3.0-or-later
using CO.Core.Auth;
using CO.Module.Web;
var root=Path.Combine(Path.GetTempPath(),"web-store-tests-"+Guid.NewGuid());
try {
    var vault=new MemorySecretStore();var store=new PageStore(root,"test",vault);
    var url="https://example.test/a?token=synthetic-secret#section";
    var first=store.Save(url);var second=store.Save(url,"visible text");
    void Check(bool ok,string name){if(!ok)throw new Exception(name);Console.WriteLine("PASS "+name);}
    Check(AddressInput.Resolve("  weather Gent  ")=="https://www.google.com/search?q=weather%20Gent","words search Google");
    Check(AddressInput.Resolve("кошка & собака")=="https://www.google.com/search?q="+Uri.EscapeDataString("кошка & собака"),"Unicode and reserved search characters encoded");
    Check(AddressInput.Resolve("example.org/path?q=1")=="https://example.org/path?q=1","bare domain opens directly");
    Check(AddressInput.Resolve("https://example.org/a#b")=="https://example.org/a#b","explicit URL preserved");
    Check(AddressInput.Resolve("localhost:8080/a")=="https://localhost:8080/a","local human URL remains a URL");
    Check(AddressInput.Resolve("javascript:alert(1)")==null && AddressInput.Resolve("file:///c:/secret")==null && AddressInput.Resolve("https://user:pass@example.org")==null,"unsafe URLs never search or navigate");
    Check(AddressInput.Resolve("  ")==null,"empty input does nothing");
    // MailRelay (0.10.0): the sealed call of the mail handler; a fake site plays the worker with its own key
    var worker=System.Security.Cryptography.ECDiffieHellman.Create(System.Security.Cryptography.ECCurve.NamedCurves.nistP256);
    var workerPub=MailRelay.RawPublic(worker);var online=true;var sawPlain=false;System.Text.Json.Nodes.JsonNode? asked=null;
    var relay=new MailRelay(async (op,body,ct)=>{
        await Task.Yield();
        if(op=="mail_status")return new System.Text.Json.Nodes.JsonObject{["env"]="test",["paired"]=true,["online"]=online,["pub"]=Convert.ToBase64String(workerPub)};
        sawPlain|=body.ToJsonString().Contains("github");
        var id=(string)body["id"]!;var page=Convert.FromBase64String((string)body["pk"]!);
        asked=MailRelay.Open(worker,page,"test",id,(string)body["iv"]!,(string)body["ct"]!,"req");
        var ans=MailRelay.Seal(worker,page,"test",id,(string?)asked!["args"]!["site"]=="bad.example"
            ?new System.Text.Json.Nodes.JsonObject{["ok"]=false,["error"]="rate_limited"}
            :new System.Text.Json.Nodes.JsonObject{["ok"]=true,["result"]=new System.Text.Json.Nodes.JsonObject{["codes"]=new System.Text.Json.Nodes.JsonArray()}},"res");
        return new System.Text.Json.Nodes.JsonObject{["iv"]=ans["iv"]!.DeepClone(),["ct"]=ans["ct"]!.DeepClone()};
    });
    var got=relay.CallAsync("codes",new System.Text.Json.Nodes.JsonObject{["site"]="github.com"},CancellationToken.None).GetAwaiter().GetResult();
    Check(got?["codes"] is System.Text.Json.Nodes.JsonArray && (string?)asked?["action"]=="codes" && asked?["ts"]?.GetValue<long>()>0,"mail relay call round trip");
    Check(!sawPlain,"mail relay request is sealed");
    try{relay.CallAsync("codes",new System.Text.Json.Nodes.JsonObject{["site"]="bad.example"},CancellationToken.None).GetAwaiter().GetResult();throw new Exception("worker error ignored");}
    catch(MailRelay.RelayError e) when(e.Code=="rate_limited"){Check(true,"mail relay worker error code");}
    online=false;
    try{relay.CallAsync("codes",new System.Text.Json.Nodes.JsonObject{["site"]="github.com"},CancellationToken.None).GetAwaiter().GetResult();throw new Exception("offline ignored");}
    catch(MailRelay.RelayError e) when(e.Code=="offline"){Check(true,"mail relay offline");}
    Check(first.Id==second.Id,"discover/read share identity");
    store=new PageStore(root,"test",vault);
    Check(store.List().Length==1 && store.Locator(store.List()[0])==url,"restart and exact locator");
    Check(!File.ReadAllText(Path.Combine(root,"cards-test.json")).Contains("synthetic-secret"),"locator never in index");
    Check(store.Save(url,"visible text").Versions.Length==1 && store.Save(url,"changed text").Versions.Length==2,"idempotent representation and version change");
    Check(new PageStore(root,"other",vault).Locator(second)==null,"environment isolation");
    Check(!PageStore.Allowed("file:///c:/secret") && !PageStore.Allowed("javascript:alert(1)") && !PageStore.Allowed("https://user:pass@example.test"),"reject privileged schemes and embedded credentials");
    Check(store.Save("https://example.test/a?token=other#section").Id!=first.Id,"query identity preserved");
    Parallel.For(0,20,i=>new PageStore(root,"parallel",vault).Save("https://example.test/"+i));
    Check(new PageStore(root,"parallel",vault).List().Length==20,"concurrent writers preserve all cards");
    File.WriteAllText(Path.Combine(root,"cards-invalid.json"),"[{\"Id\":\"x\",\"Versions\":[]}]");
    try {new PageStore(root,"invalid",vault).List();throw new Exception("invalid index accepted");}catch(InvalidDataException){Check(true,"reject malformed card IDs");}

    var eid=Guid.NewGuid().ToString("N");var scope=Guid.NewGuid().ToString("N");
    var scoped=store.Save(url,"scoped text",scope,eid);
    var sequence=store.Changes(0,100)["next"]!.GetValue<long>();
    Check(store.Save(url,"scoped text",scope,eid).Id==scoped.Id && store.Changes(0,100)["next"]!.GetValue<long>()==sequence,"event retry is idempotent");
    try {store.Save(url,"different",scope,eid);throw new Exception("conflict accepted");}catch(InvalidOperationException e) when(e.Message=="event_conflict"){Check(true,"changed retry payload rejected");}
    Check(store.Save(url,"scoped text",Guid.NewGuid().ToString("N")).Id!=scoped.Id,"isolated contexts never merge by URL");
    var chat="aiwb://test/co/chat/CHAT-20261201000000-TEST";var useId=Guid.NewGuid().ToString("N");
    var link=store.Use(store.Address(scoped),scoped.Versions[0],chat,useId);
    Check(store.Use(store.Address(scoped),scoped.Versions[0],chat,useId).Id==link.Id,"use retry retains link identity");
    var links=store.Links(chat)["links"]!.AsArray();
    Check(links.Count==1 && links[0]!["state"]!.GetValue<string>()=="proposed" && links[0]!["from"]!.GetValue<string>().Contains("@rendered-text-sha256%3A"),"chat links stay proposed and version specific");
    try {store.Use(store.Address(scoped),scoped.Versions[0],chat.Replace("test/co","other/co"),Guid.NewGuid().ToString("N"));throw new Exception("foreign accepted");}catch(ArgumentException){Check(true,"reject foreign chat link");}
    try {store.Get(store.Address(scoped).Replace("test/cordyceps-browser","other/cordyceps-browser"));throw new Exception("foreign accepted");}catch(KeyNotFoundException){Check(true,"foreign and absent object both not_found");}
    var cursor=0L;var count=0;
    do {var page=store.Changes(cursor,2);count+=page["events"]!.AsArray().Count;cursor=page["next"]!.GetValue<long>();if(!page["more"]!.GetValue<bool>())break;}while(true);
    Check(count==store.Changes(0,100)["events"]!.AsArray().Count,"cursor pagination has no skipped events");
    var legacy=new PageCard(Guid.NewGuid().ToString("N"),DateTimeOffset.UtcNow,[]);
    File.WriteAllText(Path.Combine(root,"cards-migrate.json"),System.Text.Json.JsonSerializer.Serialize(new[]{legacy}));
    var migrated=new PageStore(root,"migrate",vault);migrated.Save("https://example.test/migrated");
    Check(migrated.List().Any(c=>c.Id==legacy.Id)&&migrated.List().Length==2,"legacy array migrates without losing cards");
    Check(!store.Get(store.Address(scoped)).ToJsonString().Contains("synthetic-secret"),"object API never reveals private locator");

    var endpoint=links[0]!["from"]!.GetValue<string>();
    Check(store.Get(endpoint)["versions"]!.AsArray().Count==1,"emitted version-qualified endpoint resolves");
    try {store.Get(store.Address(scoped)+"@rendered-text-sha256%3A"+new string('0',64));throw new Exception("unknown version accepted");}catch(KeyNotFoundException){Check(true,"unknown version is not_found");}
    var abaScope=Guid.NewGuid().ToString("N");var a=store.Save(url,"A",abaScope);store.Save(url,"B",abaScope);store.Save(url,"A",abaScope);
    Check(store.LatestRead(store.Address(a))==a.Versions[0],"A-B-A use targets last read not last unique version");
    var sync=store.SyncBatch(0,100);var sync2=store.SyncBatch(0,100);
    Check(sync.ToJsonString()==sync2.ToJsonString(),"retry outbox batch and source stable");
    Check(!sync.ToJsonString().Contains("synthetic-secret")&&!sync.ToJsonString().Contains("scoped text"),"sync batch contains metadata only");
    var last=sync["events"]!.AsArray().Last()!["Seq"]!.GetValue<long>();
    Check(store.SyncBatch(last,100)["events"]!.AsArray().Count==0,"acknowledged cursor yields no duplicate batch");

} finally { Directory.Delete(root,true); }
