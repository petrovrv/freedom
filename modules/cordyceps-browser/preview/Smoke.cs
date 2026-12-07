// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
internal static class Smoke {
    public static void Run(string report) {
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-smoke-"+Guid.NewGuid());Directory.CreateDirectory(root);
        File.WriteAllText(Path.Combine(root,"index.html"),"<!doctype html><title>Synthetic page</title><p>First representation.</p><label>Nickname<input id=nickname></label><button type=button>Ordinary</button><button type=button>Send message</button>");
        var store=new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore());
        var blocked=new List<string>();var app=new Application();var window=new BrowserWindow(store,Path.Combine(root,"profile"),()=>blocked){ShowInTaskbar=false,WindowState=WindowState.Minimized};
        window.Loaded+=async(_,_)=>{
            var results=new List<string>();
            try {
                async Task Until(Func<bool> condition){for(int i=0;i<200;i++){if(condition())return;await Task.Delay(100);}throw new Exception("Timed out");}
                var tabs=(TabControl)typeof(BrowserWindow).GetField("tabs",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                await Until(()=>tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);
                void Check(bool ok,string name){if(!ok)throw new Exception(name);results.Add("PASS "+name);}
                // CRX parsing: CRX3 header skipped, archives escaping the folder refused, non-CRX answers refused.
                byte[] Zip(params (string Name,string Text)[] entries){using var ms=new MemoryStream();using(var z=new System.IO.Compression.ZipArchive(ms,System.IO.Compression.ZipArchiveMode.Create,true))foreach(var (n,t) in entries)using(var w=new StreamWriter(z.CreateEntry(n).Open()))w.Write(t);return ms.ToArray();}
                byte[] Crx3(byte[] zip){var header=new byte[7];return [..System.Text.Encoding.ASCII.GetBytes("Cr24"),..BitConverter.GetBytes(3u),..BitConverter.GetBytes((uint)header.Length),..header,..zip];}
                var good=Crx3(Zip(("manifest.json","{}"),("_metadata/verified_contents.json","[]")));var unpacked=Path.Combine(root,"crx-good");
                BrowserWindow.UnpackExtension(good,unpacked);
                Check(BrowserWindow.CrxZipOffset(good)==19 && File.Exists(Path.Combine(unpacked,"manifest.json")) && !Directory.Exists(Path.Combine(unpacked,"_metadata")),"CRX3 unpacked without store metadata");
                try{BrowserWindow.UnpackExtension(Crx3(Zip(("manifest.json","{}"),("../escape.txt","x"))),Path.Combine(root,"crx-bad"));throw new Exception("zip slip accepted");}catch(IOException){Check(!File.Exists(Path.Combine(root,"escape.txt")),"archive entries outside the folder refused");}
                try{BrowserWindow.UnpackExtension(System.Text.Encoding.UTF8.GetBytes("<html>not found</html>"),Path.Combine(root,"crx-html"));throw new Exception("html accepted");}catch(InvalidDataException){Check(true,"non-CRX store answer refused");}
                Check(BrowserWindow.StoreId("https://chromewebstore.google.com/detail/bitwarden/nngceckbapebfimnlniiiahkandclblb?hl=ru")=="nngceckbapebfimnlniiiahkandclblb" && BrowserWindow.StoreId("bitwarden")==null,"store id taken from link");
                var personalTab=(TabItem)tabs.Items[0];var personal=((WebView2)personalTab.Content).CoreWebView2;
                Check(!personal.Profile.IsInPrivateModeEnabled && personal.Profile.ProfileName=="main","ordinary tab uses the persistent personal profile");
                // Extensions: a local unpacked extension is added to the personal profile and runs its content script there.
                var ext=Path.Combine(root,"ext");Directory.CreateDirectory(ext);
                File.WriteAllText(Path.Combine(ext,"manifest.json"),"{\"manifest_version\":3,\"name\":\"Synthetic marker\",\"version\":\"1.0\",\"permissions\":[\"storage\"],\"action\":{\"default_popup\":\"popup.html\"},\"content_scripts\":[{\"matches\":[\"<all_urls>\"],\"js\":[\"mark.js\"]}]}");
                File.WriteAllText(Path.Combine(ext,"mark.js"),"document.documentElement.dataset.synthetic='marked';chrome.storage.local.get('n').then(v=>{const n=(v.n||0)+1;chrome.storage.local.set({n});document.documentElement.dataset.count=String(n);});");
                File.WriteAllText(Path.Combine(ext,"popup.html"),"<!doctype html><title>Synthetic popup</title>");
                var installFolder=typeof(BrowserWindow).GetMethod("InstallFolder",BindingFlags.NonPublic|BindingFlags.Instance)!;
                var copy=typeof(BrowserWindow).GetMethod("CopyTree",BindingFlags.NonPublic|BindingFlags.Static)!;
                var name=await (Task<string>)installFolder.Invoke(window,[personal.Profile,"local-ext",(Action<string>)(to=>copy.Invoke(null,[ext,to]))])!;
                var installed=(await personal.Profile.GetBrowserExtensionsAsync()).Where(x=>x.Name=="Synthetic marker").ToList();
                Check(name=="Synthetic marker" && installed.Count==1,"unpacked extension installed into personal profile ("+name+", "+string.Join("|",installed.Select(x=>x.Name+":"+x.Id))+")");
                personal.SetVirtualHostNameToFolderMapping("browser-test.invalid",root,CoreWebView2HostResourceAccessKind.DenyCors);
                var personalLoaded=false;personal.NavigationCompleted+=(_,e)=>personalLoaded=e.IsSuccess;
                personal.Navigate("https://browser-test.invalid/index.html");await Until(()=>personalLoaded);
                string marker="";for(int i=0;i<50 && marker!="\"marked\"";i++){marker=await personal.ExecuteScriptAsync("document.documentElement.dataset.synthetic||''");await Task.Delay(100);}
                Check(marker=="\"marked\"","extension content script runs in personal tab");
                async Task<string> Count(){string c="";for(int i=0;i<50;i++){c=await personal.ExecuteScriptAsync("document.documentElement.dataset.count||''");if(c!="\"\"")break;await Task.Delay(100);}return c;}
                Check(await Count()=="\"1\"","extension storage written");
                // Update in place: new files load (name changes), storage survives; a broken update keeps the working copy and its data.
                File.WriteAllText(Path.Combine(ext,"manifest.json"),File.ReadAllText(Path.Combine(ext,"manifest.json")).Replace("\"Synthetic marker\"","\"Synthetic marker 2\"").Replace("\"1.0\"","\"2.0\""));
                var updated=await (Task<string>)installFolder.Invoke(window,[personal.Profile,"local-ext",(Action<string>)(to=>copy.Invoke(null,[ext,to]))])!;
                Check(updated=="Synthetic marker 2" && (await personal.Profile.GetBrowserExtensionsAsync()).Count(x=>x.Name.StartsWith("Synthetic marker"))==1,"update replaces files in place ("+updated+"; "+string.Join("|",(await personal.Profile.GetBrowserExtensionsAsync()).Select(x=>x.Name+":"+x.IsEnabled))+")");
                personalLoaded=false;personal.Reload();await Until(()=>personalLoaded);
                Check(await Count()=="\"2\"","extension storage survives update");
                try{await (Task<string>)installFolder.Invoke(window,[personal.Profile,"local-ext",(Action<string>)(to=>{Directory.CreateDirectory(to);File.WriteAllText(Path.Combine(to,"manifest.json"),"{\"manifest_version\":99}");})])!;throw new Exception("broken update accepted");}
                catch(Exception ex) when(ex.Message!="broken update accepted"){}
                var kept=(await personal.Profile.GetBrowserExtensionsAsync()).Where(x=>x.Name=="Synthetic marker 2").ToList();
                Check(kept.Count==1 && kept[0].IsEnabled && File.Exists(Path.Combine(root,"profile","extensions","local-ext","mark.js")),"failed update restores the previous extension");
                personalLoaded=false;personal.Reload();await Until(()=>personalLoaded);
                Check(await Count()=="\"3\"","extension storage survives failed update");
                installed=kept;
                var before=tabs.Items.Count;
                await personal.ExecuteScriptAsync("window.__child=window.open('https://browser-test.invalid/index.html','_blank')");
                try{await Until(()=>tabs.Items.Count==before+1 && ((WebView2)((TabItem)tabs.Items[before]).Content).CoreWebView2?.Source=="https://browser-test.invalid/index.html");}
                catch{throw new Exception("popup: tabs "+before+"->"+tabs.Items.Count+", title "+(tabs.Items.Count>before?((WebView2)((TabItem)tabs.Items[before]).Content).CoreWebView2?.Source+" / "+((WebView2)((TabItem)tabs.Items[before]).Content).CoreWebView2?.DocumentTitle:"-"));}
                var child=((WebView2)((TabItem)tabs.Items[before]).Content).CoreWebView2;
                Check(await personal.ExecuteScriptAsync("!!window.__child && !window.__child.closed")=="true" && !child.Profile.IsInPrivateModeEnabled,"page popup opens a personal tab that keeps its opener");
                typeof(BrowserWindow).GetMethod("CloseTab",BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(TabItem)},null)!.Invoke(window,new object[]{tabs.Items[before]});
                var popup=await window.NewTab(false,$"chrome-extension://{installed[0].Id}/popup.html");await Until(()=>popup!.CoreWebView2?.DocumentTitle=="Synthetic popup");
                Check(true,"extension page opens as a personal tab");
                var popupTab=tabs.Items.Cast<TabItem>().First(t=>ReferenceEquals(t.Content,popup));
                typeof(BrowserWindow).GetMethod("CloseTab",BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(TabItem)},null)!.Invoke(window,new object[]{popupTab});
                // AI cookies: a synthetic two-step banner (settings -> reject) is answered by a fake model; "accept all" is never
                // clicked; the path is remembered and replayed without the model; a dangerous answer is refused.
                File.WriteAllText(Path.Combine(root,"banner.html"),"""
<!doctype html><title>Banner</title><p>Article</p>
<div id=cmp style="position:fixed;bottom:0;left:0;right:0;background:#eee"><p>We use cookies for ads.</p><button id=all>Accept all</button><button id=more>Settings</button></div>
<script>
const cmp=document.getElementById('cmp');
document.getElementById('all').onclick=()=>document.title='accepted';
document.getElementById('more').onclick=()=>{cmp.innerHTML='<p>Cookie preferences</p><label><input type=checkbox checked disabled>Necessary</label><label><input id=ads type=checkbox checked>Advertising</label><div id=stat role=switch aria-checked=true tabindex=0>Statistics</div><label><input id=sell type=checkbox>Do not sell my data</label><ul><li><input id=row type=checkbox checked>Do not share my data</li></ul><label><input id=np type=checkbox checked>Allow cookies that do not collect personal data</label><button id=allow>Allow all</button><button id=save>Save choices</button>';
  const stat=document.getElementById('stat');stat.onclick=()=>stat.setAttribute('aria-checked',stat.getAttribute('aria-checked')==='true'?'false':'true');
  document.getElementById('allow').onclick=()=>document.title='accepted';
  document.getElementById('save').onclick=()=>{document.title='saved-'+(document.getElementById('ads').checked||stat.getAttribute('aria-checked')==='true'||!document.getElementById('sell').checked||document.getElementById('np').checked||!document.getElementById('row').checked?'on':'off');cmp.remove();};};
</script>
""");
                Check(!BrowserWindow.CookieButtonAllowed("Accept all") && !BrowserWindow.CookieButtonAllowed("Alles accepteren") && BrowserWindow.CookieButtonAllowed("Accept only necessary") && BrowserWindow.CookieButtonAllowed("Alles weigeren") && BrowserWindow.CookieButtonAllowed("OK") && !BrowserWindow.CookieButtonAllowed("Reject all and subscribe") && !BrowserWindow.CookieButtonAllowed("Inloggen") && BrowserWindow.CookieButtonAllowed("Doorgaan zonder te accepteren"),"accept-all, paywall and sign-in texts refused, necessary-only allowed");
                void ClearRuns()=>((System.Collections.IDictionary)typeof(BrowserWindow).GetField("cookieRuns",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!).Clear();
                var asked=new List<string>();
                window.CookieModel=(req,_)=>{var b=req["buttons"]!.AsArray().Select(x=>(string)x!).ToList();asked.Add(string.Join("|",b)+" done="+req["done"]!.AsArray().Count);
                    var pick=b.FindIndex(x=>x is "Save choices")>=0?b.FindIndex(x=>x is "Save choices"):b.FindIndex(x=>x is "Settings");return Task.FromResult<System.Text.Json.Nodes.JsonNode?>(new System.Text.Json.Nodes.JsonObject{["choice"]=pick});};
                personalLoaded=false;personal.Navigate("https://browser-test.invalid/banner.html");await Until(()=>personalLoaded);
                for(int i=0;i<150 && !personal.DocumentTitle.StartsWith("saved");i++)await Task.Delay(100);
                Check(personal.DocumentTitle=="saved-off" && asked.Count==2 && asked[0].StartsWith("Accept all|Settings") && !asked.Any(a=>a.Contains("Article")),"AI cookies: settings then save with optional toggles switched off, opt-out switched on, only button texts sent ("+string.Join(" ; ",asked)+")");
                for(int i=0;i<50 && window.LoadCookieChoices().Count==0;i++)await Task.Delay(100);
                var remembered=window.LoadCookieChoices().GetValueOrDefault("browser-test.invalid");
                Check(remembered is {None:false} && string.Join(">",remembered.Steps)=="Settings>Save choices","AI cookies: path remembered per host");
                await Task.Delay(1500);asked.Clear();ClearRuns();personalLoaded=false;personal.Reload();await Until(()=>personalLoaded);
                for(int i=0;i<150 && !personal.DocumentTitle.StartsWith("saved");i++)await Task.Delay(100);
                Check(personal.DocumentTitle=="saved-off" && asked.Count==0,"AI cookies: remembered path replayed without the model");
                ClearRuns();
                File.Delete(Path.Combine(root,"profile","cookie-choices.json"));
                window.CookieModel=(_,_)=>Task.FromResult<System.Text.Json.Nodes.JsonNode?>(new System.Text.Json.Nodes.JsonObject{["choice"]=0});
                personalLoaded=false;personal.Reload();await Until(()=>personalLoaded);
                for(int i=0;i<90 && window.LoadCookieChoices().Count==0;i++)await Task.Delay(100);
                Check(personal.DocumentTitle=="Banner" && window.LoadCookieChoices().GetValueOrDefault("browser-test.invalid") is {None:true},"AI cookies: model answer 'Accept all' refused, banner left to the person");
                ClearRuns();File.Delete(Path.Combine(root,"profile","cookie-choices.json"));
                var modelCalls=0;window.CookieModel=(_,_)=>{modelCalls++;return Task.FromResult<System.Text.Json.Nodes.JsonNode?>(new System.Text.Json.Nodes.JsonObject{["choice"]=1});};
                personalLoaded=false;personal.Reload();await Until(()=>personalLoaded);window.CookieAiOn=false;await Task.Delay(8000);
                Check(modelCalls==0 && personal.DocumentTitle=="Banner","AI cookies: switching off stops a run that is waiting");
                window.CookieAiOn=true;
                window.CookieModel=null;
                // AI polish (0.7.0): Ctrl+Shift+Space in a field sends its text with the label, page language and the conversation
                // around it; the proposal replaces the text only on Enter/«Заменить» (the page's own Enter handler does not
                // send the original), Ctrl+Z undoes it; password fields, changed text and a switched-off setting are refused.
                File.WriteAllText(Path.Combine(root,"polish.html"),"""
<!doctype html><html lang=nl><meta charset=utf-8><title>Chat</title><div id=thread><p>Hoi Sam, kun je morgen om tien uur langskomen?</p><p>Groetjes, Anna</p></div>
<textarea id=ta aria-label="Typ een bericht">добрый день, я приду завтра в десять</textarea><input id=pw type=password value="geheim wachtwoord">
<div id=ce contenteditable=true aria-label="Reactie">спасибо болшое</div>
<script>document.getElementById('ta').addEventListener('keydown',e=>{if(e.key==='Enter')document.title='sent';});document.addEventListener('keydown',e=>{if(e.key==='Enter')document.title='sent';});</script>
""");
                var polishAsked=new List<System.Text.Json.Nodes.JsonObject>();TaskCompletionSource? hold=null;
                window.PolishModel=async(req,_)=>{polishAsked.Add(req);if(hold is not null)await hold.Task;var nl=((string)req["text"]!).StartsWith("добрый");
                    return new System.Text.Json.Nodes.JsonObject{["text"]=nl?"Goedendag, ik kom morgen om tien uur.":"Спасибо большое!",["action"]=nl?"translated":"fixed",["from"]="ru",["to"]=nl?"nl":"ru",["note"]="test"};};
                // the test window is minimized: the page is told it has the focus, as in a window the person uses
                await personal.CallDevToolsProtocolMethodAsync("Emulation.setFocusEmulationEnabled","{\"enabled\":true}");
                personalLoaded=false;personal.Navigate("https://browser-test.invalid/polish.html");await Until(()=>personalLoaded);
                async Task<string> Js(string code)=>System.Text.Json.JsonSerializer.Deserialize<string>(await personal.ExecuteScriptAsync("String("+code+")"))??"";
                // Minimized Chromium may throttle timers. Await replacement state, not a 300 ms wall-clock guess.
                async Task WaitText(string expression,string expected){for(int i=0;i<60;i++){if(await Js(expression)==expected)return;await Task.Delay(100);}throw new Exception("Replacement timed out: "+expression+" = "+await Js(expression));}
                // a real key press (CDP input): the window.open signal of the script needs a user gesture
                async Task Hotkey(string id){await personal.ExecuteScriptAsync($"document.getElementById('{id}').focus()");
                    foreach(var type in new[]{"rawKeyDown","keyUp"})await personal.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",System.Text.Json.JsonSerializer.Serialize(new{type,modifiers=10,key=" ",code="Space",windowsVirtualKeyCode=32}));}
                // Enter and Esc are real key presses too: the open proposal holds the focus and takes only trusted keys
                async Task Key(string key){var vk=key=="Enter"?13:27;await personal.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",System.Text.Json.JsonSerializer.Serialize(new{type="keyDown",key,code=key,windowsVirtualKeyCode=vk,text=key=="Enter"?"\r":""}));
                    await personal.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",System.Text.Json.JsonSerializer.Serialize(new{type="keyUp",key,code=key,windowsVirtualKeyCode=vk}));}
                await Task.Delay(1500);var tabsBefore=tabs.Items.Count;
                await personal.ExecuteScriptAsync("window.open('https://co-polish.invalid/0123456789abcdef0123456789abcdef','_blank')");await Task.Delay(800);
                Check(tabs.Items.Count==tabsBefore && polishAsked.Count==0,"AI polish: a page imitating the signal opens nothing and asks nothing");
                await personal.ExecuteScriptAsync("(()=>{const e=document.getElementById('ta');e.focus();e.dispatchEvent(new KeyboardEvent('keydown',{key:' ',code:'Space',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}));})()");await Task.Delay(1200);
                Check(polishAsked.Count==0,"AI polish: a hotkey dispatched by the page itself is ignored");
                await Hotkey("ta");await Until(()=>polishAsked.Count==1);
                var pr=polishAsked[0];
                Check((string?)pr["text"]=="добрый день, я приду завтра в десять" && ((string)pr["context"]!).Contains("kun je morgen") && (string?)pr["field"]=="Typ een bericht" && (string?)pr["lang"]=="nl" && (string?)pr["host"]=="browser-test.invalid","AI polish: hotkey sends text, label, page language and the conversation ("+pr.ToJsonString()+")");
                await Task.Delay(500);
                Check(await Js("document.getElementById('ta').value")=="добрый день, я приду завтра в десять","AI polish: nothing replaced before the person accepts");
                await personal.ExecuteScriptAsync("document.querySelector('co-polish')&&document.querySelector('co-polish').click()");await Task.Delay(200);
                Check(await Js("document.getElementById('ta').value")=="добрый день, я приду завтра в десять","AI polish: the page cannot press «Заменить»");
                await Key("Enter");await Task.Delay(300);
                await WaitText("document.getElementById('ta').value","Goedendag, ik kom morgen om tien uur.");
                Check(await Js("document.getElementById('ta').value")=="Goedendag, ik kom morgen om tien uur." && personal.DocumentTitle!="sent","AI polish: Enter accepts the proposal and does not send the original");
                await personal.ExecuteScriptAsync("document.getElementById('ta').focus();document.execCommand('undo')");
                Check(await Js("document.getElementById('ta').value")=="добрый день, я приду завтра в десять","AI polish: Ctrl+Z undoes the replacement");
                await Hotkey("pw");await Task.Delay(1500);
                Check(polishAsked.Count==1,"AI polish: password field refused");
                await Hotkey("ce");await Until(()=>polishAsked.Count==2);await Task.Delay(500);await Key("Enter");await Task.Delay(300);
                await WaitText("document.getElementById('ce').innerText.trim()","Спасибо большое!");
                Check((await Js("document.getElementById('ce').innerText")).Trim()=="Спасибо большое!","AI polish: contenteditable field replaced through insertText");
                hold=new TaskCompletionSource();await Hotkey("ta");await Until(()=>polishAsked.Count==3);
                await personal.ExecuteScriptAsync("document.getElementById('ta').value+=' ещё'");hold.SetResult();hold=null;await Task.Delay(800);await Key("Enter");await Task.Delay(300);
                Check(await Js("document.getElementById('ta').value")=="добрый день, я приду завтра в десять ещё" && personal.DocumentTitle!="sent","AI polish: text changed while waiting is not overwritten");
                await Key("Escape");await Task.Delay(200);
                Check(await Js("document.activeElement&&document.activeElement.id")=="ta","AI polish: Esc closes the proposal and returns to the field");
                hold=new TaskCompletionSource();await Hotkey("ta");await Until(()=>polishAsked.Count==4);
                await personal.ExecuteScriptAsync("document.getElementById('ce').focus()");hold.SetResult();hold=null;await Task.Delay(800);
                Check(await Js("document.activeElement&&document.activeElement.id")=="ce","AI polish: a late answer does not take the focus from another field");
                await Key("Escape");await Task.Delay(200);
                window.PolishOn=false;await Hotkey("ta");await Task.Delay(1500);
                Check(polishAsked.Count==4,"AI polish: switched off, the model is not asked");
                window.PolishOn=true;await Task.Delay(1500);await Hotkey("ta");await Until(()=>polishAsked.Count==5);await Task.Delay(500);await Key("Escape");
                Check(await Js("document.querySelectorAll('co-polish').length")=="1","AI polish: switched on again without a reload, one button");
                // an iframe inserted after the load gets its world
                await personal.ExecuteScriptAsync("(()=>{const f=document.createElement('iframe');f.id='fr';f.srcdoc='<textarea id=t>hallo wereld fout</textarea>';document.body.appendChild(f);})()");
                await Task.Delay(2500);
                await personal.ExecuteScriptAsync("(()=>{const f=document.getElementById('fr');f.focus();f.contentDocument.getElementById('t').focus();})()");
                foreach(var type in new[]{"rawKeyDown","keyUp"})await personal.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",System.Text.Json.JsonSerializer.Serialize(new{type,modifiers=10,key=" ",code="Space",windowsVirtualKeyCode=32}));
                await Until(()=>polishAsked.Count==6);
                Check((string?)polishAsked[5]["text"]=="hallo wereld fout","AI polish: a field in an iframe added later works");
                await Task.Delay(500);await Key("Escape");
                Check((string?)pr["source"]=="page" && (string?)pr["chat_lang"]=="nl" && (string?)pr["target"]=="","AI polish: elsewhere the text around the field and its clear language ("+pr["chat_lang"]+")");
                // 0.8.1: on WhatsApp the adapter reads the conversation itself (not the chat list), detects the other side's
                // language; 🌐 translates into it and remembers it for the chat; «Без перевода» forgets it
                File.WriteAllText(Path.Combine(root,"wa.html"),"""
<!doctype html><html lang=ru><meta charset=utf-8><title>WhatsApp</title>
<div id=side><div>Мама</div><div>Привет, как дела? Позвони вечером, пожалуйста, мы дома</div><div>Работа</div><div>Встреча перенесена на завтра, что скажешь?</div></div>
<div id=main><header><span dir=auto>Anna</span></header>
<div class=message-in><span class=selectable-text>Hoi! Hoe gaat het met de hond?</span></div>
<div class=message-out><span class=selectable-text>Хорошо</span></div>
<div class=message-in><img alt=""></div>
<div class=message-in><span class=selectable-text>Heb je een foto voor mij? Ik wil haar graag zien.</span></div>
<footer><div id=wa contenteditable=true aria-label="Typ een bericht">если почесать ей животик она покажет клык</div></footer></div>
""");
                personal.SetVirtualHostNameToFolderMapping("web.whatsapp.com",root,CoreWebView2HostResourceAccessKind.DenyCors);
                window.PolishModel=async(req,_)=>{polishAsked.Add(req);await Task.Yield();var nl=(string?)req["target"]=="nl";
                    return new System.Text.Json.Nodes.JsonObject{["text"]=nl?"Als je haar buik kriebelt, laat ze haar tand zien.":"Если почесать ей животик, она покажет клык.",["action"]=nl?"translated":"fixed",["from"]="ru",["to"]=nl?"nl":"ru",["note"]="test"};};
                async Task Tab(int n,bool reverse=false){for(int i=0;i<n;i++)foreach(var type in new[]{"keyDown","keyUp"})await personal.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",System.Text.Json.JsonSerializer.Serialize(new{type,modifiers=reverse?8:0,key="Tab",code="Tab",windowsVirtualKeyCode=9}));}
                personalLoaded=false;personal.Navigate("https://web.whatsapp.com/wa.html");await Until(()=>personalLoaded);await Task.Delay(1500);
                var asked0=polishAsked.Count;await Hotkey("wa");await Until(()=>polishAsked.Count==asked0+1);
                var wa=polishAsked[^1];var waContext=(string)wa["context"]!;
                Check((string?)wa["source"]=="whatsapp" && (string?)wa["chat_lang"]=="nl" && (string?)wa["target"]=="" && waContext.Contains("Them: Hoi! Hoe gaat het") && waContext.Contains("Me: Хорошо") && !waContext.Contains("Мама") && !waContext.Contains("Встреча"),
                    "AI polish: WhatsApp conversation read without the chat list, other side's language nl ("+wa.ToJsonString()+")");
                await Task.Delay(500);await Tab(2);await Key("Enter");await Until(()=>polishAsked.Count==asked0+2);
                Check((string?)polishAsked[^1]["target"]=="nl","AI polish: 🌐 translates into the language of the conversation");
                await Task.Delay(500);await Key("Enter");await Task.Delay(300);
                await WaitText("document.getElementById('wa').innerText.trim()","Als je haar buik kriebelt, laat ze haar tand zien.");
                Check((await Js("document.getElementById('wa').innerText")).Trim()=="Als je haar buik kriebelt, laat ze haar tand zien.","AI polish: the translation replaces the text");
                await personal.ExecuteScriptAsync("document.getElementById('wa').innerText='а ещё она любит гулять'");
                await Hotkey("wa");await Until(()=>polishAsked.Count==asked0+3);await Task.Delay(500);
                Check((string?)polishAsked[^1]["target"]=="nl","AI polish: the chosen language is remembered for this chat");
                await Tab(3);await Key("Enter");await Until(()=>polishAsked.Count==asked0+4);await Task.Delay(500);
                Check((bool?)polishAsked[^1]["keep"]==true && (string?)polishAsked[^1]["target"]=="","AI polish: «Без перевода» asks again keeping the language");
                await Key("Escape");await Task.Delay(200);await Hotkey("wa");await Until(()=>polishAsked.Count==asked0+5);await Task.Delay(500);await Key("Escape");
                Check((string?)polishAsked[^1]["target"]=="","AI polish: «Без перевода» forgets the remembered language");
                // Regression: a persisted target remains removable even if the model leaves the text unchanged.
                window.PolishRemember("web.whatsapp.com\nwhatsapp:Anna","nl");
                window.PolishModel=async(req,_)=>{polishAsked.Add(req);await Task.Yield();return new System.Text.Json.Nodes.JsonObject{["text"]=(string?)req["text"],["action"]="unchanged",["from"]="nl",["to"]="nl"};};
                var beforeKeep=polishAsked.Count;await Hotkey("wa");await Until(()=>polishAsked.Count==beforeKeep+1);await Task.Delay(500);
                // Unchanged result focuses close; the preceding visible control is keep.
                await Tab(1,true);await Key("Enter");await Until(()=>polishAsked.Count==beforeKeep+2);
                Check((bool?)polishAsked[^1]["keep"]==true,"AI polish: remembered target can be cleared after unchanged result");
                await Task.Delay(500);await Key("Escape");
                async Task Fixture(string site,string html,string source,string expected,string forbidden,string language="") {
                    File.WriteAllText(Path.Combine(root,"adapter.html"),"<!doctype html><meta charset=utf-8><title>Fixture</title>"+html);
                    personal.SetVirtualHostNameToFolderMapping(site,root,CoreWebView2HostResourceAccessKind.DenyCors);
                    personalLoaded=false;personal.Navigate("https://"+site+"/adapter.html");await Until(()=>personalLoaded);await Task.Delay(1500);
                    var count=polishAsked.Count;await Hotkey("edit");await Until(()=>polishAsked.Count==count+1);await Task.Delay(300);
                    var q=polishAsked[^1];var ctx=(string)q["context"]!;
                    Check((string?)q["source"]==source && ctx.Contains(expected) && !ctx.Contains(forbidden) && (string?)q["chat_lang"]==language,"AI polish adapter: "+site+" "+q.ToJsonString());
                    await Key("Escape");
                }
                const string editor="<textarea id=edit>Добрый день</textarea>";
                await Fixture("generic.example","<div><nav>SIDEBAR русский текст</nav><section><p>Hoi! Heb je een foto voor mij?</p>"+editor+"</section></div>","page","Hoi!","SIDEBAR","nl");
                await Fixture("web.whatsapp.com","<aside>SIDEBAR русский текст</aside><div id=main><header><span dir=auto>Empty</span></header>"+editor+"</div>","conversation","","SIDEBAR");
                await Fixture("www.linkedin.com","<div class=msg-overlay-conversation-bubble><b class=msg-overlay-bubble-header__title>Other</b><div class=msg-s-event-listitem><p class=msg-s-event-listitem__body>OTHERCHAT</p></div></div><div class=msg-overlay-conversation-bubble><b class=msg-overlay-bubble-header__title>Target</b><div class='msg-s-event-listitem msg-s-event-listitem--other'><p class=msg-s-event-listitem__body>Hoi! Heb je een foto voor mij?</p></div>"+editor+"</div>","linkedin","Them: Hoi!","OTHERCHAT","nl");
                await Fixture("mail.google.com","<nav>SIDEBAR</nav><main role=main><h2 class=hP>Thread</h2><div class=adn><div class=a3s>Hoi! Heb je een foto voor mij?</div></div><div class=adn><div class=a3s>Это мой ответ, спасибо, я уже всё сделал</div></div>"+editor+"</main>","gmail","Hoi!","Them:");
                await Fixture("web.telegram.org","<div class=chat><div class=bubble><div class=message>OTHERCHAT</div></div></div><div class=chat><header class=chat-info><b class=peer-title>Target</b></header><div class=bubble><div class=message>Hoi! Heb je een foto voor mij?</div></div>"+editor+"</div>","telegram","Them: Hoi!","OTHERCHAT","nl");
                await Fixture("www.messenger.com","<nav>SIDEBAR</nav><main role=main><h1>Target</h1><div role=row><div dir=auto>Hoi! Heb je een foto voor mij?</div></div>"+editor+"</main>","messenger","Hoi!","SIDEBAR","nl");
                Check(BrowserWindow.PolishCode("nl")=="nl" && BrowserWindow.PolishCode("Dutch")=="" && BrowserWindow.PolishCode("n")=="","AI polish: language codes sanitized");
                // Managed editors track the selection on selectionchange, not at every DOM range change.
                // This fixture deliberately reconciles input from that cached selection (the old synchronous
                // apply appended at its previous caret). Optional real Lexical bundle exercises the same path.
                var lexical=Environment.GetEnvironmentVariable("AIWB_POLISH_LEXICAL_FIXTURE");
                if(!string.IsNullOrEmpty(lexical))File.Copy(lexical,Path.Combine(root,"lexical.js"));
                File.WriteAllText(Path.Combine(root,"replace.html"),"""
<!doctype html><meta charset=utf-8><title>Replacement regression</title>
<div id=managed contenteditable=true><p>old draft</p></div><textarea id=plain>old draft</textarea>
<script>
const el=document.getElementById('managed');
document.addEventListener('keydown',e=>{if(e.key==='Enter')document.title='sent';});
if(LEXICAL){const script=document.createElement('script');script.src='lexical.js';document.head.appendChild(script);}
else{
let state='old draft',a=state.length,b=a;
document.addEventListener('selectionchange',()=>{
 const s=getSelection();if(!s.rangeCount||!el.contains(s.anchorNode)||!el.contains(s.focusNode))return;
 const r=s.getRangeAt(0),pre=document.createRange();pre.selectNodeContents(el);pre.setEnd(r.startContainer,r.startOffset);
 a=pre.toString().length;b=a+r.toString().length;
});
el.addEventListener('input',e=>{if(e.inputType!=='insertText')return;state=state.slice(0,a)+e.data+state.slice(b);el.textContent=state;});
window.ready=true;
}
</script>
""".Replace("LEXICAL",string.IsNullOrEmpty(lexical)?"false":"true"));
                window.PolishModel=(_,_)=>Task.FromResult<System.Text.Json.Nodes.JsonNode?>(new System.Text.Json.Nodes.JsonObject{["text"]="new draft",["action"]="fixed"});
                personalLoaded=false;personal.Navigate("https://browser-test.invalid/replace.html");await Until(()=>personalLoaded);await Task.Delay(1800);
                await personal.ExecuteScriptAsync("(()=>{const e=document.getElementById('managed');e.focus();const r=document.createRange();r.selectNodeContents(e);r.collapse(false);getSelection().removeAllRanges();getSelection().addRange(r);})()");await Task.Delay(200);
                await Hotkey("managed");await Task.Delay(600);await Key("Enter");await Key("Enter");await Task.Delay(400);
                await WaitText("document.getElementById('managed').innerText","new draft");
                Check(await Js("document.getElementById('managed').innerText")=="new draft" && personal.DocumentTitle!="sent","AI polish: managed editor replaces entire draft, repeated Enter never sends"+(string.IsNullOrEmpty(lexical)?" (selection model)":" (Lexical)"));
                if(!string.IsNullOrEmpty(lexical)){
                    await personal.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","{\"type\":\"keyDown\",\"key\":\"z\",\"code\":\"KeyZ\",\"modifiers\":2,\"windowsVirtualKeyCode\":90}");
                    await personal.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","{\"type\":\"keyUp\",\"key\":\"z\",\"code\":\"KeyZ\",\"modifiers\":2,\"windowsVirtualKeyCode\":90}");await Task.Delay(400);
                    Check(await Js("document.getElementById('managed').innerText")=="old draft","AI polish: Lexical Ctrl+Z restores original draft");
                }
                await personal.ExecuteScriptAsync("(()=>{const e=document.getElementById('plain');e.focus();e.setSelectionRange(0,3);})()");
                await Hotkey("plain");await Task.Delay(600);await Key("Enter");await Task.Delay(400);
                await WaitText("document.getElementById('plain').value","new draft draft");
                Check(await Js("document.getElementById('plain').value")=="new draft draft","AI polish: partial selection preserves surrounding text");
                await personal.ExecuteScriptAsync("(()=>{const e=document.createElement('div');e.id='multiline';e.contentEditable='true';e.innerHTML='<p>alpha</p><p>beta</p>';document.body.appendChild(e);e.focus();const r=document.createRange();r.setStart(e.firstChild.firstChild,2);r.setEnd(e.lastChild.firstChild,2);getSelection().removeAllRanges();getSelection().addRange(r);})()");
                await Hotkey("multiline");await Task.Delay(600);await Key("Enter");await Task.Delay(400);
                await WaitText("document.getElementById('multiline').textContent","alnew draftta");
                Check(await Js("document.getElementById('multiline').textContent")=="alnew draftta","AI polish: multiline partial selection replaces only selected text");
                // Rebuilding identical editor DOM must not collapse a live saved Range into a caret
                // and then append. Keep the original text and leave the copy/error proposal open.
                await personal.ExecuteScriptAsync("(()=>{const e=document.createElement('div');e.id='rebuilt';e.contentEditable='true';e.innerHTML='<p>old draft</p>';document.body.appendChild(e);document.addEventListener('selectionchange',()=>{const s=getSelection();if(!window.rebuiltOnce&&!s.isCollapsed&&e.contains(s.anchorNode)&&e.contains(s.focusNode)){window.rebuiltOnce=true;e.innerHTML='<p>old draft</p>';}});})()");
                await Hotkey("rebuilt");await Task.Delay(600);await Key("Enter");await Task.Delay(400);
                Check(await Js("window.rebuiltOnce===true && document.getElementById('rebuilt').innerText==='old draft' && document.activeElement.tagName==='CO-POLISH'")=="true","AI polish: DOM reconstruction invalidates replacement without appending and keeps proposal");
                await Key("Escape");
                window.PolishModel=null;await personal.CallDevToolsProtocolMethodAsync("Emulation.setFocusEmulationEnabled","{\"enabled\":false}");
                Check(BrowserWindow.PolishLang("en_US")=="" && BrowserWindow.PolishLang("nl-BE")=="nl-BE","AI polish: page language sanitized");
                // Selection menu (0.8.0): Google search / Maps by the selection, WTF asks the model with the text around the
                // selection and shows a callout; «Обсудить в чате» hands selection, page and answer to the CO window.
                Check(BrowserWindow.LooksLikeAddress("Kerkstraat 12, 2000 Antwerpen") && BrowserWindow.LooksLikeAddress("Rue de la Loi 16, 1000 Bruxelles") && BrowserWindow.LooksLikeAddress("221B Baker St, London NW1 6XE")
                    && BrowserWindow.LooksLikeAddress("ул. Ленина, д. 5") && BrowserWindow.LooksLikeAddress("51.0543, 3.7174") && BrowserWindow.LooksLikeAddress("10 Downing Street")
                    && !BrowserWindow.LooksLikeAddress("ruimtelijke ordening") && !BrowserWindow.LooksLikeAddress("Version 2.4 released in 2026") && !BrowserWindow.LooksLikeAddress("The spring 2026 string 5"),"selection: address heuristic");
                Check(BrowserWindow.SearchUrl(BrowserWindow.SelectionQuery("  a&b \n c "))=="https://www.google.com/search?q=a%26b%20c" && BrowserWindow.MapsUrl("Kerkstraat 12").StartsWith("https://www.google.com/maps/search/?api=1&query=Kerkstraat%2012"),"selection: search and maps addresses");
                File.WriteAllText(Path.Combine(root,"wtf.html"),"<!doctype html><html lang=nl><meta charset=utf-8><title>Vergunning</title><p>De regels van de <b id=w>ruimtelijke ordening</b> bepalen wat je mag bouwen.</p>");
                personalLoaded=false;personal.Navigate("https://browser-test.invalid/wtf.html");await Until(()=>personalLoaded);await Task.Delay(1500);
                await personal.ExecuteScriptAsync("(()=>{const r=document.createRange();r.selectNodeContents(document.getElementById('w'));getSelection().removeAllRanges();getSelection().addRange(r);})()");
                var wtfAsked=new List<System.Text.Json.Nodes.JsonObject>();var shared=new List<(string Title,string Text,string Url)>();
                window.WtfModel=(req,_)=>{wtfAsked.Add(req);return Task.FromResult<System.Text.Json.Nodes.JsonNode?>(new System.Text.Json.Nodes.JsonObject{["title"]="Планирование территории",["text"]="Так называют градостроительные правила."});};
                window.ShareToChat=(t,x,u)=>{shared.Add((t,x,u));return Task.FromResult(true);};
                var wtfAsk=typeof(BrowserWindow).GetMethod("WtfAsk",BindingFlags.NonPublic|BindingFlags.Instance)!;var wtfField=typeof(BrowserWindow).GetField("wtfPopup",BindingFlags.NonPublic|BindingFlags.Instance)!;
                wtfAsk.Invoke(window,[personalTab.Tag,personal,"ruimtelijke ordening",null]);await Until(()=>wtfAsked.Count==1);await Task.Delay(300);
                var wq=wtfAsked[0];
                Check((string?)wq["text"]=="ruimtelijke ordening" && ((string)wq["context"]!).Contains("wat je mag bouwen") && (string?)wq["lang"]=="nl" && (string?)wq["host"]=="browser-test.invalid" && (string?)wq["title"]=="Vergunning","WTF: selection, the text around it, page language and title asked ("+wq.ToJsonString()+")");
                IEnumerable<DependencyObject> Tree(DependencyObject d){yield return d;foreach(var k in LogicalTreeHelper.GetChildren(d).OfType<DependencyObject>())foreach(var x in Tree(k))yield return x;}
                var callout=(System.Windows.Controls.Primitives.Popup?)wtfField.GetValue(window);
                Check(callout is not null && Tree(callout.Child).OfType<TextBox>().Any(t=>t.Text=="Так называют градостроительные правила.") && Tree(callout.Child).OfType<TextBlock>().Any(t=>t.Text=="⁉ Планирование территории"),"WTF: the answer shows in the callout");
                var discuss=Tree(callout!.Child).OfType<Button>().First(b=>((string)b.Content).StartsWith("💬"));discuss.RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Primitives.ButtonBase.ClickEvent));
                Check(shared.Count==1 && shared[0].Text.Contains("«ruimtelijke ordening»") && shared[0].Text.Contains("Так называют") && shared[0].Text.Contains("https://browser-test.invalid/wtf.html") && wtfField.GetValue(window) is null,"WTF: «Обсудить в чате» hands selection, page and answer to CO and closes the callout");
                window.ShareToChat=(t,x,u)=>Task.FromResult(false);
                wtfAsk.Invoke(window,[personalTab.Tag,personal,"ruimtelijke ordening",null]);await Until(()=>wtfAsked.Count==2);await Task.Delay(300);
                callout=(System.Windows.Controls.Primitives.Popup?)wtfField.GetValue(window);
                Tree(callout!.Child).OfType<Button>().First(b=>((string)b.Content).StartsWith("💬")).RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Primitives.ButtonBase.ClickEvent));await Task.Delay(300);
                var statusText=((TextBlock)typeof(BrowserWindow).GetField("status",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!).Text;
                Check(statusText.Contains("текст скопирован") && wtfField.GetValue(window) is null,"WTF: share not stored -> the text is copied and the person is told ("+statusText+")");
                window.WtfModel=(req,_)=>{wtfAsked.Add(req);return Task.FromResult<System.Text.Json.Nodes.JsonNode?>(new System.Text.Json.Nodes.JsonObject{["error"]="daily_limit"});};
                wtfAsk.Invoke(window,[personalTab.Tag,personal,"ruimtelijke ordening",null]);await Until(()=>wtfAsked.Count==3);await Task.Delay(300);
                callout=(System.Windows.Controls.Primitives.Popup?)wtfField.GetValue(window);
                Check(callout is not null && Tree(callout.Child).OfType<TextBox>().Any(t=>t.Text=="Дневной лимит WTF исчерпан."),"WTF: a model error shows in the callout");
                var wtfHold=new TaskCompletionSource();var wtfDone=false;
                window.WtfModel=async(req,_)=>{wtfAsked.Add(req);await wtfHold.Task;wtfDone=true;return new System.Text.Json.Nodes.JsonObject{["title"]="Поздно",["text"]="Поздний ответ."};};
                wtfAsk.Invoke(window,[personalTab.Tag,personal,"ruimtelijke ordening",null]);await Until(()=>wtfAsked.Count==4);
                personalLoaded=false;personal.Navigate("https://browser-test.invalid/wtf.html");await Until(()=>personalLoaded);
                Check(wtfField.GetValue(window) is null,"WTF: the page going to another document closes the callout");
                wtfHold.SetResult();await Until(()=>wtfDone);await Task.Delay(300);
                var statusBlock=(TextBlock)typeof(BrowserWindow).GetField("status",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                Check(wtfField.GetValue(window) is null && !statusBlock.Text.Contains("справка показана"),"WTF: a late answer after closing is dropped");
                typeof(BrowserWindow).GetMethod("WtfClose",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                window.WtfModel=null;window.ShareToChat=null;
                personalLoaded=false;personal.Navigate("https://browser-test.invalid/index.html");await Until(()=>personalLoaded);
                // Parking: the personal tab is parked, survives × and is written to parked.json.
                tabs.SelectedItem=personalTab;
                typeof(BrowserWindow).GetMethod("TogglePark",BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(TabItem)},null)!.Invoke(window,new object[]{personalTab});
                Check(window.LoadParked().SingleOrDefault()?.Url=="https://browser-test.invalid/index.html","parked page saved");
                typeof(BrowserWindow).GetMethod("CloseTab",BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(TabItem)},null)!.Invoke(window,new object[]{personalTab});
                Check(tabs.Items.Contains(personalTab),"parked tab is not closed by ×");
                var view=(await window.NewTab(true))!;var privateTab=(TabItem)tabs.SelectedItem;var core=view.CoreWebView2;await Task.Delay(200);
                Check(core.Profile.IsInPrivateModeEnabled,"InPrivate Chromium profile");
                Check(!(await core.Profile.GetBrowserExtensionsAsync()).Any(x=>x.Name=="Synthetic marker"),"private context has no personal extensions");
                Check(!core.Settings.IsWebMessageEnabled && !core.Settings.AreHostObjectsAllowed,"no privileged site bridge");
                core.SetVirtualHostNameToFolderMapping("browser-test.invalid",root,CoreWebView2HostResourceAccessKind.DenyCors);
                var loaded=false;core.NavigationCompleted+=(_,e)=>loaded=e.IsSuccess;
                core.Navigate("https://browser-test.invalid/index.html");await Until(()=>loaded);
                Check(core.DocumentTitle=="Synthetic page","actual Chromium navigation");
                var save=typeof(BrowserWindow).GetMethod("Save",BindingFlags.NonPublic|BindingFlags.Instance)!;
                save.Invoke(window,[false]);await Until(()=>store.List().Length==1);
                save.Invoke(window,[true]);await Until(()=>store.List()[0].Versions.Length==1);
                Check(store.List().Length==1,"native discover and rendered-text capture share card");
                Check(window.OwnedWindows.Cast<Window>().Any(w=>w.Content is TextBox t && t.Text.Contains("First representation.")),"read text actually delivered to user window");
                await core.ExecuteScriptAsync("document.querySelector('p').textContent='Second representation.'");
                save.Invoke(window,[true]);await Until(()=>store.List()[0].Versions.Length==2);
                Check(true,"changed DOM adds representation version");
                var owned=(System.Collections.IDictionary)typeof(BrowserWindow).GetField("agentPages",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                const string chat="CHAT-20261201000000-TEST";owned["web:chat-"+chat]=privateTab.Tag;
                using var empty=System.Text.Json.JsonDocument.Parse("{}");
                var read=await window.AgentAsync("read",chat,empty.RootElement,CancellationToken.None);
                Check(read["text"]!.GetValue<string>().Contains("Second representation.") && read["addr"] is not null,"agent read returns text and versioned card");
                Check(read["url"] is null && read["origin"]!.GetValue<string>()=="https://browser-test.invalid","agent result omits full locator");
                var epoch=typeof(BrowserWindow).GetField("controlEpoch",BindingFlags.NonPublic|BindingFlags.Instance)!;
                var pending=window.AgentAsync("read",chat,empty.RootElement,CancellationToken.None);
                epoch.SetValue(window,(long)epoch.GetValue(window)!+1);
                try{await pending;throw new Exception("takeover failed to cancel read");}catch(CO.Core.Tools.ToolException ex) when(ex.Code=="paused_by_user"){Check(true,"takeover invalidates in-flight read even after resume");}
                using var cancelled=new CancellationTokenSource();cancelled.Cancel();
                try{await window.AgentAsync("read",chat,empty.RootElement,cancelled.Token);throw new Exception("cancel ignored");}catch(OperationCanceledException){Check(true,"cancelled agent read refused");}
                var toolEnv=new CO.Core.Tools.ToolEnv{Folders=new CO.Core.Files.FolderRegistry(),Snapshots=new CO.Core.Files.SnapshotStore(Path.Combine(root,"snapshots")),RunId="synthetic",Call=new CO.Core.Protocol.ToolCall{ChatId=chat,EnvironmentId="synthetic"}};
                var status=await window.RunInteractiveAsync("browser_status",empty.RootElement,toolEnv,CancellationToken.None);
                Check(status.Content.Contains("open: true"),"status sees native tab before first snapshot");
                var snapshot=await window.RunInteractiveAsync("browser_snapshot",empty.RootElement,toolEnv,CancellationToken.None);
                File.WriteAllText(report+".snapshot",snapshot.Content);
                Check(snapshot.Content.Contains("Second representation.")&&snapshot.Content.Contains("Card: aiwb://synthetic/cordyceps-browser/page/"),"existing isolated-world snapshot works through embedded Chromium CDP");
                string Ref(string label){var line=snapshot.Content.Split('\n').First(x=>x.Contains("\""+label+"\""));return System.Text.RegularExpressions.Regex.Match(line,@"ref=(n[0-9]+)").Groups[1].Value;}
                var input=System.Text.Json.JsonSerializer.SerializeToElement(new Dictionary<string,object>{{"ref",Ref("Nickname")},{"text","synthetic name"}});
                await window.RunInteractiveAsync("browser_type",input,toolEnv,CancellationToken.None);
                Check(await core.ExecuteScriptAsync("document.getElementById('nickname').value")=="\"synthetic name\"","agent types into a plain field through existing guards");
                var send=System.Text.Json.JsonSerializer.SerializeToElement(new Dictionary<string,object>{{"ref",Ref("Send message")}});
                try{await window.RunInteractiveAsync("browser_click",send,toolEnv,CancellationToken.None);throw new Exception("send allowed");}catch(CO.Core.Tools.ToolException ex) when(ex.Code=="send_forbidden"){Check(true,"sending stays forbidden in embedded browser");}
                blocked.Add("browser-test.invalid");
                try{await window.AgentAsync("read",chat,empty.RootElement,CancellationToken.None);throw new Exception("blocked read allowed");}catch(CO.Core.Tools.ToolException ex) when(ex.Code=="blocked_url"){Check(true,"live blocklist revokes loaded page read");}
                try{await window.RunInteractiveAsync("browser_snapshot",empty.RootElement,toolEnv,CancellationToken.None);throw new Exception("blocked snapshot allowed");}catch(CO.Core.Tools.ToolException ex) when(ex.Code=="blocked_url"){Check(true,"live blocklist revokes interactive access");}
                blocked.Clear();
                var resumed=await window.RunInteractiveAsync("browser_snapshot",empty.RootElement,toolEnv,CancellationToken.None);
                Check(resumed.Content.Contains("Second representation."),"unblocking restores interactive access");
                // A broken index must not terminate the native host.
                File.WriteAllText(Path.Combine(root,"store","cards-synthetic.json"),"broken");
                typeof(BrowserWindow).GetMethod("Refresh",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                Check(true,"corrupt index does not crash browser");
                using(var theme=System.Text.Json.JsonDocument.Parse("{\"--panel\":\"#202329\",\"--fg\":\"#e8eaed\"}"))window.ApplyTheme(theme.RootElement);
                Check(((SolidColorBrush)window.Resources["ChromePanel"]).Color==Color.FromRgb(32,35,41),"native skin palette applied");
                var pausedField=typeof(BrowserWindow).GetProperty("agentPaused",BindingFlags.NonPublic|BindingFlags.Instance)!;
                var pauseButton=(Button)typeof(BrowserWindow).GetField("pauseButton",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                pausedField.SetValue(window,true);typeof(BrowserWindow).GetMethod("UpdateAgentButton",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                Check((string)pauseButton.ToolTip=="Разрешить агенту","takeover action follows pause state");
                pausedField.SetValue(window,false);typeof(BrowserWindow).GetMethod("UpdateAgentButton",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                Check((string)pauseButton.ToolTip=="Забрать управление","takeover action follows resume state");
                await window.NewTab();var selected=tabs.SelectedItem;
                typeof(BrowserWindow).GetMethod("CloseTab",BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(TabItem)},null)!.Invoke(window,new object[]{privateTab});
                Check(ReferenceEquals(tabs.SelectedItem,selected)&&tabs.Items.Count==2,"closing background tab preserves selected tab");
                typeof(BrowserWindow).GetMethod("NewPrivateContext",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                Check(tabs.Items.Contains(personalTab)&&tabs.Items.Contains((TabItem)selected!),"new private context keeps personal and parked tabs");
                // 0.6.0 agent bridge: the pipe opens a 🤖 tab in the background, lists it with its CDP id, closes only 🤖 tabs
                var bridgeFile=Path.Combine(root,"profile","agent-bridge.json");
                await Until(()=>File.Exists(bridgeFile));
                var pipeName=((string)System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(bridgeFile))!["pipe"]!)[@"\\.\pipe\".Length..];
                Task<System.Text.Json.Nodes.JsonNode> Pipe(string json)=>Task.Run(()=>{
                    using var client=new System.IO.Pipes.NamedPipeClientStream(".",pipeName,System.IO.Pipes.PipeDirection.InOut);client.Connect(10000);
                    var bytes=System.Text.Encoding.UTF8.GetBytes(json+"\n");client.Write(bytes);client.Flush();
                    return System.Text.Json.Nodes.JsonNode.Parse(new StreamReader(client).ReadLine()!)!;});
                Check((bool?)(await Pipe("{\"op\":\"hello\"}"))["ok"]==true,"agent bridge answers on its pipe");
                await Until(()=>File.Exists(Path.Combine(root,"profile","EBWebView","DevToolsActivePort")));
                Check(true,"personal engine has a DevTools port for agents");
                var front=tabs.SelectedItem;var tabCount=tabs.Items.Count;
                var opened=await Pipe("{\"op\":\"open\",\"url\":\"about:blank\"}");var agentId=(string?)opened["targetId"];
                Check(agentId is {Length:>8} && tabs.Items.Count==tabCount+1 && ReferenceEquals(tabs.SelectedItem,front),"agent tab opens in the background");
                var listed=(await Pipe("{\"op\":\"list\"}"))["tabs"]!.AsArray();
                Check(listed.Any(t=>(string?)t!["targetId"]==agentId && (bool?)t["agent"]==true) && listed.All(t=>(bool?)t!["agent"]==true || (string?)t["targetId"]!=agentId),"agent tab is listed with its target id");
                var personId=(string?)listed.First(t=>(bool?)t!["agent"]==false)!["targetId"];
                var refused=await Pipe("{\"op\":\"close\",\"targetId\":\""+personId+"\"}");
                Check((bool?)refused["ok"]==false && (string?)refused["error"] is "user_tab" or "tab_locked" && tabs.Items.Count==tabCount+1,"agents cannot close the person's tab");
                var closedAgent=await Pipe("{\"op\":\"close\",\"targetId\":\""+agentId+"\"}");
                Check((bool?)closedAgent["ok"]==true && tabs.Items.Count==tabCount,"agents close their own tab");
                // 0.6.0 "Все сайты": the grant goes into the manifest and out again
                var grantDir=Path.Combine(root,"grant");Directory.CreateDirectory(grantDir);File.WriteAllText(Path.Combine(grantDir,"manifest.json"),"{\"manifest_version\":3,\"name\":\"x\",\"version\":\"1\"}");
                BrowserWindow.GrantAllSites(grantDir,true);var granted=File.ReadAllText(Path.Combine(grantDir,"manifest.json"));
                BrowserWindow.GrantAllSites(grantDir,false);var revoked=File.ReadAllText(Path.Combine(grantDir,"manifest.json"));
                Check(granted.Contains("\"host_permissions\":[\"\\u003Call_urls\\u003E\"]") || granted.Contains("<all_urls>"),"all sites grant written into the manifest");
                Check(!revoked.Contains("all_urls") && !revoked.Contains("host_permissions"),"all sites grant taken out again");
                Check(BrowserWindow.PopupWindowShim("https://a.example/?q=\"x\"").Contains("\\u0022x\\u0022") || BrowserWindow.PopupWindowShim("https://a.example/?q=\"x\"").Contains("\\\"x\\\""),"popup window shim quotes the address");
                Environment.ExitCode=0;
            } catch(Exception e){results.Add("FAIL "+e.GetType().Name+": "+e.Message);Environment.ExitCode=1;}
            finally {File.WriteAllLines(report,results);window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}

