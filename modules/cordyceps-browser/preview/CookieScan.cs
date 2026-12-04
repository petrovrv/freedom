// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
// --cookie-scan <report> <url>...: opens real sites in a throwaway profile (no extensions, no model) and reports the
// consent banner buttons the AI layer would send; tunes the banner finder without clicking anything.
internal static class CookieScan {
    public static void Run(string report,string[] urls) {
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-cookies-"+Guid.NewGuid());
        var app=new Application();var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){ShowInTaskbar=false,WindowState=WindowState.Minimized};
        window.Loaded+=async(_,_)=>{
            var lines=new List<string>();
            try {
                window.CookieAiOn=false;
                var tabs=(TabControl)typeof(BrowserWindow).GetField("tabs",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                for(int i=0;i<200 && !(tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);i++)await Task.Delay(100);
                var core=((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2;
                var eval=typeof(BrowserWindow).GetMethod("CookieEval",BindingFlags.NonPublic|BindingFlags.Static)!;
                foreach(var url in urls) {
                    try {
                        var done=false;void Done(object? s,CoreWebView2NavigationCompletedEventArgs e)=>done=true;
                        core.NavigationCompleted+=Done;core.Navigate(url);
                        for(int i=0;i<300 && !done;i++)await Task.Delay(100);core.NavigationCompleted-=Done;
                        await Task.Delay(5000);
                        var scan=await (Task<JsonElement>)eval.Invoke(null,[core,null])!;
                        lines.Add(BrowserWindow.CookieHost(core.Source)+"\t"+scan.GetRawText());
                    } catch(Exception e){lines.Add(url+"\tERROR "+(e.InnerException??e).Message);}
                }
            } catch(Exception e){lines.Add("ERROR "+e.Message);}
            finally {File.WriteAllLines(report,lines);window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}
