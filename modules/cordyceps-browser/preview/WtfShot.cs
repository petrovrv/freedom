// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
// --wtf-shot <folder>: a synthetic Dutch page with a selected term and the WTF callout of a fake model (page.png,
// callout.png), for a look at the selection interface without a real site or model.
internal static class WtfShot {
    public static void Run(string folder) {
        Directory.CreateDirectory(folder);
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-wtf-"+Guid.NewGuid());Directory.CreateDirectory(root);
        File.WriteAllText(Path.Combine(root,"page.html"),"""
<!doctype html><html lang=nl><meta charset=utf-8><title>Omgevingsvergunning</title>
<body style="font:15px Segoe UI;margin:24px;max-width:640px"><h2>Omgevingsvergunning</h2><p>De regels van de <b id=w>ruimtelijke ordening</b> bepalen wat je mag bouwen, verbouwen of slopen op een perceel.</p></body>
""");
        var app=new Application();
        var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){ShowInTaskbar=false,Left=-20000,Top=-20000,Width=900,Height=600,ShowActivated=false};
        window.WtfModel=(_,_)=>Task.FromResult<JsonNode?>(new JsonObject{["title"]="Ruimtelijke ordening — планирование территории",["text"]="Так во Фландрии называют территориальное и градостроительное планирование: правила, которые решают, где и что можно строить. Для разрешения на стройку (omgevingsvergunning) проект проверяют на соответствие этим правилам."});
        window.Loaded+=async(_,_)=>{
            try {
                var tabs=(TabControl)typeof(BrowserWindow).GetField("tabs",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                for(int i=0;i<200 && !(tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);i++)await Task.Delay(100);
                var tab=(TabItem)tabs.Items[0];var core=((WebView2)tab.Content).CoreWebView2;
                core.SetVirtualHostNameToFolderMapping("browser-test.invalid",root,CoreWebView2HostResourceAccessKind.DenyCors);
                var loaded=false;core.NavigationCompleted+=(_,e)=>loaded=e.IsSuccess;core.Navigate("https://browser-test.invalid/page.html");
                for(int i=0;i<200 && !loaded;i++)await Task.Delay(100);await Task.Delay(1500);
                await core.ExecuteScriptAsync("(()=>{const r=document.createRange();r.selectNodeContents(document.getElementById('w'));getSelection().removeAllRanges();getSelection().addRange(r);})()");
                using(var f=File.Create(Path.Combine(folder,"page.png")))await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,f);
                typeof(BrowserWindow).GetMethod("WtfAsk",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(window,[tab.Tag,core,"ruimtelijke ordening",null]);
                await Task.Delay(1500);
                var popup=(Popup)typeof(BrowserWindow).GetField("wtfPopup",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                var child=(FrameworkElement)popup.Child;child.Measure(new Size(double.PositiveInfinity,double.PositiveInfinity));child.Arrange(new Rect(child.DesiredSize));
                var bmp=new RenderTargetBitmap((int)(child.ActualWidth*2)+4,(int)(child.ActualHeight*2)+4,192,192,PixelFormats.Pbgra32);bmp.Render(child);
                var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));using(var f=File.Create(Path.Combine(folder,"callout.png")))png.Save(f);
            } catch(Exception e){File.WriteAllText(Path.Combine(folder,"error.txt"),e.ToString());}
            finally {window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}
