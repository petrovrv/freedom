// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
// --ext-check <report> <store id>...: installs real Chrome Web Store extensions into a throwaway profile and reports each.
internal static class ExtCheck {
    public static void Run(string report,string[] ids) {
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-ext-"+Guid.NewGuid());
        var app=new Application();var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){ShowInTaskbar=false,WindowState=WindowState.Minimized};
        window.Loaded+=async(_,_)=>{
            var lines=new List<string>();
            try {
                var tabs=(TabControl)typeof(BrowserWindow).GetField("tabs",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                for(int i=0;i<200 && !(tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);i++)await Task.Delay(100);
                var core=((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2;
                lines.Add("runtime "+core.Environment.BrowserVersionString);
                var install=typeof(BrowserWindow).GetMethod("InstallFromStore",BindingFlags.NonPublic|BindingFlags.Instance)!;
                foreach(var id in ids) {
                    try {lines.Add("OK   "+id+" "+await (Task<string>)install.Invoke(window,[core.Profile,id])!);}
                    catch(Exception e){lines.Add("FAIL "+id+" "+(e.InnerException??e).Message);}
                }
            } catch(Exception e){lines.Add("ERROR "+e.Message);}
            finally {File.WriteAllLines(report,lines);window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}
