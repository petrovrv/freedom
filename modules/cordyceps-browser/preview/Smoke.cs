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
                var view=(WebView2)((TabItem)tabs.Items[0]).Content;var core=view.CoreWebView2;await Task.Delay(200);
                void Check(bool ok,string name){if(!ok)throw new Exception(name);results.Add("PASS "+name);}
                Check(core.Profile.IsInPrivateModeEnabled,"InPrivate Chromium profile");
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
                const string chat="CHAT-20261201000000-TEST";owned["web:chat-"+chat]=((TabItem)tabs.Items[0]).Tag;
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
                var pausedField=typeof(BrowserWindow).GetField("agentPaused",BindingFlags.NonPublic|BindingFlags.Instance)!;
                var pauseButton=(Button)typeof(BrowserWindow).GetField("pauseButton",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                pausedField.SetValue(window,true);typeof(BrowserWindow).GetMethod("UpdateAgentButton",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                Check((string)pauseButton.ToolTip=="Разрешить агенту","takeover action follows pause state");
                pausedField.SetValue(window,false);typeof(BrowserWindow).GetMethod("UpdateAgentButton",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                Check((string)pauseButton.ToolTip=="Забрать управление","takeover action follows resume state");
                await window.NewTab();var selected=tabs.SelectedItem;var first=(TabItem)tabs.Items[0];
                typeof(BrowserWindow).GetMethod("CloseTab",BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(TabItem)},null)!.Invoke(window,new object[]{first});
                Check(ReferenceEquals(tabs.SelectedItem,selected)&&tabs.Items.Count==1,"closing background tab preserves selected tab");
                Environment.ExitCode=0;
            } catch(Exception e){results.Add("FAIL "+e.GetType().Name+": "+e.Message);Environment.ExitCode=1;}
            finally {File.WriteAllLines(report,results);window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}

