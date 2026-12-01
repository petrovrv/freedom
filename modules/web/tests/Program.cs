// SPDX-License-Identifier: AGPL-3.0-or-later
using CO.Core.Auth;
using CO.Module.Web;
var root=Path.Combine(Path.GetTempPath(),"web-store-tests-"+Guid.NewGuid());
try {
    var vault=new MemorySecretStore();var store=new PageStore(root,"test",vault);
    var url="https://example.test/a?token=synthetic-secret#section";
    var first=store.Save(url);var second=store.Save(url,"visible text");
    void Check(bool ok,string name){if(!ok)throw new Exception(name);Console.WriteLine("PASS "+name);}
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
} finally { Directory.Delete(root,true); }
