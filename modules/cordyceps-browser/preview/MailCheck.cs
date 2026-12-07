// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
// --mail-check <folder>: codes from mail on a synthetic sign-in page with a fake home server (the sealed relay is real, the
// worker is played here): a one-time-code field and a row of digit boxes get the code of their own site on the person's
// click, a promo-code field gets nothing, a field the page focused itself waits for a click, a code of another site is
// shown only after «Показать», a code that arrives later is found by the next look. report.txt + screenshots; exit 1 on FAIL.
internal static class MailCheck {
    public static void Run(string folder) {
        Directory.CreateDirectory(folder);
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-mail-"+Guid.NewGuid());Directory.CreateDirectory(root);
        File.WriteAllText(Path.Combine(root,"login.html"),"""
<!doctype html><html lang=en><meta charset=utf-8><title>Sign in</title>
<body style="font:15px Segoe UI;margin:24px;max-width:640px">
<p><label>Verification code <input id=a autocomplete=one-time-code inputmode=numeric maxlength=6></label></p>
<p id=row>Code: <input id=b0 maxlength=1 size=1><input id=b1 maxlength=1 size=1><input id=b2 maxlength=1 size=1><input id=b3 maxlength=1 size=1><input id=b4 maxlength=1 size=1><input id=b5 maxlength=1 size=1></p>
<p><label>Promo code <input id=p name=promo_code maxlength=10></label></p>
<p><label>Security code <input id=c name=security_code maxlength=6></label></p>
<p><label>Login code <input id=d name=login_code maxlength=6></label></p>
<p style="height:300px"></p></body>
""");
        var report=new List<string>();var failed=false;
        void Check(bool ok,string name){report.Add((ok?"PASS ":"FAIL ")+name);failed|=!ok;}
        var worker=ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);var workerPub=MailRelay.RawPublic(worker);
        var calls=new List<JsonObject>();string mode="match";int laterFrom=0;
        JsonObject Answer(JsonObject args) {
            var reveal=(string?)args["reveal"]??"";
            JsonObject Code(string domain,bool match,string? code){var o=new JsonObject{["domain"]=domain,["name"]="Synthetic",["age"]=12,["verified"]=true,["match"]=match};if(code is not null)o["code"]=code;return o;}
            var codes=mode switch {
                "match"=>new JsonArray(Code("browser-test.invalid",true,"418273")),
                "other"=>new JsonArray(Code("other.example",false,reveal=="other.example"?"662211":null)),
                "later"=>calls.Count-laterFrom>=2?new JsonArray(Code("browser-test.invalid",true,"550044")):new JsonArray(),
                _=>new JsonArray()};
            return new JsonObject{["site"]="browser-test.invalid",["codes"]=codes,["withheld"]=0};
        }
        var relay=new MailRelay(async(op,body,ct)=>{
            await Task.Yield();
            if(op=="mail_status")return new JsonObject{["env"]="synthetic",["paired"]=true,["online"]=true,["pub"]=Convert.ToBase64String(workerPub)};
            var id=(string)body["id"]!;var page=Convert.FromBase64String((string)body["pk"]!);
            var req=MailRelay.Open(worker,page,"synthetic",id,(string)body["iv"]!,(string)body["ct"]!,"req")!.AsObject();
            var args=req["args"]!.AsObject();calls.Add((JsonObject)args.DeepClone());
            var ans=MailRelay.Seal(worker,page,"synthetic",id,new JsonObject{["ok"]=true,["result"]=Answer(args)},"res");
            return new JsonObject{["iv"]=ans["iv"]!.DeepClone(),["ct"]=ans["ct"]!.DeepClone()};
        });
        var app=new Application();
        var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){ShowInTaskbar=false,Left=-20000,Top=-20000,Width=900,Height=700,ShowActivated=false,MailCodes=relay};
        var confirms=new List<string>();var allow=false;window.MailConfirm=(host,sender)=>{confirms.Add(host+" <- "+sender);return allow;};
        window.Loaded+=async(_,_)=>{
            try {
                var tabs=(TabControl)typeof(BrowserWindow).GetField("tabs",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                for(int i=0;i<200 && !(tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);i++)await Task.Delay(100);
                var core=((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2;
                core.SetVirtualHostNameToFolderMapping("browser-test.invalid",root,CoreWebView2HostResourceAccessKind.DenyCors);
                var loaded=false;core.NavigationCompleted+=(_,e)=>loaded=e.IsSuccess;core.Navigate("https://browser-test.invalid/login.html");
                for(int i=0;i<200 && !loaded;i++)await Task.Delay(100);await Task.Delay(1500);
                async Task Shot(string name){using var f=File.Create(Path.Combine(folder,name));await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,f);}
                async Task<string> Js(string expr)=>JsonSerializer.Deserialize<string>(await core.ExecuteScriptAsync("String("+expr+")"))??"";
                async Task Click(double x,double y){
                    foreach(var type in new[]{"mousePressed","mouseReleased"})
                        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type,x,y,button="left",clickCount=1}));
                }
                async Task ClickId(string id){
                    var r=JsonNode.Parse(await Js($"JSON.stringify((r=>({{x:r.left+r.width/2,y:r.top+r.height/2}}))(document.getElementById('{id}').getBoundingClientRect()))"))!;
                    await Click((double)r["x"]!,(double)r["y"]!);
                }
                // the chip's buttons sit in a closed shadow root: CDP's DOM sees through it (the page does not)
                async Task<(double X,double Y)?> Button(string prefix){
                    using var doc=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("DOM.getDocument","{\"depth\":-1,\"pierce\":true}"));
                    int? found=null;
                    void Walk(JsonElement n){
                        if(found is not null)return;
                        if(n.TryGetProperty("nodeName",out var nn) && nn.GetString()=="BUTTON" && n.TryGetProperty("attributes",out var at)){
                            var a=at.EnumerateArray().Select(x=>x.GetString()).ToList();var i=a.IndexOf("data-a");
                            if(i>=0 && a[i+1]!.StartsWith(prefix))found=n.GetProperty("nodeId").GetInt32();
                        }
                        foreach(var key in new[]{"children","shadowRoots"})if(n.TryGetProperty(key,out var kids))foreach(var k in kids.EnumerateArray())Walk(k);
                    }
                    Walk(doc.RootElement.GetProperty("root"));
                    if(found is null)return null;
                    try {
                        using var box=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("DOM.getBoxModel",JsonSerializer.Serialize(new{nodeId=found})));
                        var q=box.RootElement.GetProperty("model").GetProperty("content").EnumerateArray().Select(v=>v.GetDouble()).ToArray();
                        return ((q[0]+q[4])/2,(q[1]+q[5])/2);
                    } catch {return null;}
                }
                async Task<(double X,double Y)?> WaitButton(string prefix,int seconds=8){for(int i=0;i<seconds*10;i++){if(await Button(prefix) is {} b)return b;await Task.Delay(100);}return null;}

                // 1. one-time-code field, the person's click: the code of this site, inserted on «Вставить»
                await ClickId("a");var put=await WaitButton("put:");await Shot("code.png");
                Check(put is not null && calls.Count==1 && (string?)calls[0]["site"]=="browser-test.invalid","click on a one-time-code field looks up the site's code");
                if(put is {} p1){await Click(p1.X,p1.Y);await Task.Delay(600);}
                Check(await Js("document.getElementById('a').value")=="418273","«Вставить» fills the field");
                Check(!(await Js("document.documentElement.innerHTML")).Contains("418273"),"the code never sits in the page's DOM");

                // 2. a row of one-digit boxes
                await ClickId("b0");put=await WaitButton("put:");
                if(put is {} p2){await Click(p2.X,p2.Y);await Task.Delay(1200);}
                Check(await Js("[...document.querySelectorAll('#row input')].map(x=>x.value).join('')")=="418273","digit boxes get one digit each");

                // 3. promo code: nothing
                var before=calls.Count;await ClickId("p");await Task.Delay(1200);
                Check(calls.Count==before && await Button("look") is null,"a promo-code field gets no chip");

                // 4. a field the page focused by itself: no lookup until the person clicks the chip
                await Task.Delay(1500);  // the last click is more than 1 s ago
                before=calls.Count;await core.ExecuteScriptAsync("document.getElementById('c').focus()");var look=await WaitButton("look",3);
                Check(look is not null && calls.Count==before,"page-made focus offers the chip and asks nothing");

                // 5. a code of another site: announced only; «Показать…» asks the window's own dialog, «Нет» gives nothing,
                // «Да» types the code into the field without showing it in the page
                mode="other";
                if(look is {} l){await Click(l.X,l.Y);}
                var show=await WaitButton("show:");
                Check(show is not null && calls.Count==before+1 && calls[^1]["reveal"] is null,"another site's code is only announced");
                var asked=calls.Count;
                if(show is {} s1){await Click(s1.X,s1.Y);}await Task.Delay(1200);
                Check(confirms.Count==1 && confirms[0]=="browser-test.invalid <- other.example" && calls.Count==asked && await Js("document.getElementById('c').value")=="","«Нет» in the window's dialog: nothing asked, nothing typed");
                await ClickId("c");show=await WaitButton("show:");allow=true;
                if(show is {} s2){await Click(s2.X,s2.Y);}await Task.Delay(1500);await Shot("other-site.png");
                Check(confirms.Count==2 && (string?)calls[^1]["reveal"]=="other.example","«Да» asks the home server for that sender only");
                Check(await Js("document.getElementById('c').value")=="662211" && await Button("put:") is null,"the approved code goes straight into the field, never into the chip");

                // 6. no mail yet: the window looks again 5 s later and finds it
                mode="later";var start=calls.Count;laterFrom=start;
                await ClickId("d");await Task.Delay(500);await Shot("waiting.png");
                put=await WaitButton("put:",9);
                Check(put is not null && calls.Count-start>=2,"a code that arrives later is found by the next look");
                if(put is {} p3){await Click(p3.X,p3.Y);await Task.Delay(600);}
                Check(await Js("document.getElementById('d').value")=="550044","the later code is inserted");

                // 7. the same page over http (a network attacker could have written it): no chip, no lookup
                mode="match";loaded=false;core.Navigate("http://browser-test.invalid/login.html");
                for(int i=0;i<100 && !loaded;i++)await Task.Delay(100);await Task.Delay(1500);
                var httpBefore=calls.Count;var proto=await Js("location.protocol");await ClickId("a");await Task.Delay(1500);
                Check(proto=="http:" && calls.Count==httpBefore && await Button("look") is null && await Js("document.getElementById('a').value")=="","an http page gets no codes");
            } catch(Exception e){report.Add("FAIL exception: "+e);failed=true;}
            finally {
                File.WriteAllLines(Path.Combine(folder,"report.txt"),report);
                app.ShutdownMode=ShutdownMode.OnExplicitShutdown;window.Close();app.Shutdown(failed?1:0);
            }
        };
        app.Run(window);
    }
}
