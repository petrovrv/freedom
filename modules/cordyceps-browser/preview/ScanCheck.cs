// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Wpf;
// --scan-check <report> <profile dir> <store id> [<url>]: installs a store extension into the given throwaway profile, grants it
// every site (host_permissions <all_urls>, like Cordyceps' "all sites" switch), opens <url> and stays open for a CDP probe
// (start with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=0). Close the window to end.
internal static class ScanCheck {
    public static void Run(string report,string root,string id,string? url) {
        var app=new Application();var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile"));
        window.Loaded+=async(_,_)=>{
            var lines=new List<string>();
            try {
                var tabs=(TabControl)typeof(BrowserWindow).GetField("tabs",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                for(int i=0;i<200 && !(tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);i++)await Task.Delay(100);
                var core=((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2;
                var install=typeof(BrowserWindow).GetMethod("InstallFromStore",BindingFlags.NonPublic|BindingFlags.Instance)!;
                lines.Add("installed "+await (Task<string>)install.Invoke(window,[core.Profile,id])!);
                var grant=typeof(BrowserWindow).GetMethod("SetAllSites",BindingFlags.NonPublic|BindingFlags.Instance);
                if(grant is not null)lines.Add("all sites "+await (Task<string>)grant.Invoke(window,[core.Profile,id,true])!);
                if(url is not null)core.Navigate(url);
                await Task.Delay(4000);
                var runtime=(await core.Profile.GetBrowserExtensionsAsync()).First(e=>e.Name=="Authenticator").Id;
                var show=typeof(BrowserWindow).GetMethod("ShowExtensionPopup",BindingFlags.NonPublic|BindingFlags.Instance)!;
                show.Invoke(window,[runtime,"view/popup.html",tabs]);lines.Add("popup "+runtime);
            } catch(Exception e){lines.Add("ERROR "+(e.InnerException??e).Message);}
            finally {File.WriteAllLines(report,lines);}
        };
        app.Run(window);
    }
}
