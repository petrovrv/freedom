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
        File.WriteAllText(Path.Combine(root,"index.html"),"<!doctype html><title>Synthetic page</title><p>First representation.</p>");
        var store=new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore());
        var app=new Application();var window=new BrowserWindow(store,Path.Combine(root,"profile")){ShowInTaskbar=false,WindowState=WindowState.Minimized};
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
                // A broken index must not terminate the native host.
                File.WriteAllText(Path.Combine(root,"store","cards-synthetic.json"),"broken");
                typeof(BrowserWindow).GetMethod("Refresh",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,null);
                Check(true,"corrupt index does not crash browser");
                Environment.ExitCode=0;
            } catch(Exception e){results.Add("FAIL "+e.GetType().Name+": "+e.Message);Environment.ExitCode=1;}
            finally {File.WriteAllLines(report,results);window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}
