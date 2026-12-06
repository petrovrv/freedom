// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
// --polish-shot <folder>: a synthetic Dutch chat, the ✨ button on the focused field and the proposal of a fake model
// (button.png, proposal.png), for a look at the AI polish interface without a real site or model.
internal static class PolishShot {
    public static void Run(string folder) {
        Directory.CreateDirectory(folder);
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-polish-"+Guid.NewGuid());Directory.CreateDirectory(root);
        File.WriteAllText(Path.Combine(root,"chat.html"),"""
<!doctype html><html lang=nl><meta charset=utf-8><title>Chat</title>
<body style="font:15px Segoe UI;margin:24px;max-width:640px"><div style="background:#eef;padding:10px;border-radius:8px">Hoi Sam, kun je morgen om tien uur langskomen?<br>Groetjes, Anna</div>
<p><textarea id=ta aria-label="Typ een bericht" style="width:100%;height:70px;font:15px Segoe UI">добрый день, я приду завтра в десять, если ничего не изменится</textarea></p></body>
""");
        var app=new Application();
        var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){ShowInTaskbar=false,Left=-20000,Top=-20000,Width=900,Height=600,ShowActivated=false};
        window.PolishModel=(_,_)=>Task.FromResult<JsonNode?>(new JsonObject{["text"]="Goedendag, ik kom morgen om tien uur, tenzij er iets verandert.",["action"]="translated",["from"]="ru",["to"]="nl",["note"]="переписка на нидерландском"});
        window.Loaded+=async(_,_)=>{
            try {
                var tabs=(TabControl)typeof(BrowserWindow).GetField("tabs",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(window)!;
                for(int i=0;i<200 && !(tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);i++)await Task.Delay(100);
                var core=((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2;
                core.SetVirtualHostNameToFolderMapping("browser-test.invalid",root,CoreWebView2HostResourceAccessKind.DenyCors);
                var loaded=false;core.NavigationCompleted+=(_,e)=>loaded=e.IsSuccess;core.Navigate("https://browser-test.invalid/chat.html");
                for(int i=0;i<200 && !loaded;i++)await Task.Delay(100);await Task.Delay(1500);
                async Task Shot(string name){using var f=File.Create(Path.Combine(folder,name));await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,f);}
                await core.ExecuteScriptAsync("document.getElementById('ta').focus()");await Task.Delay(400);await Shot("button.png");
                foreach(var type in new[]{"rawKeyDown","keyUp"})await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",JsonSerializer.Serialize(new{type,modifiers=10,key=" ",code="Space",windowsVirtualKeyCode=32}));
                await Task.Delay(1500);await Shot("proposal.png");
            } catch(Exception e){File.WriteAllText(Path.Combine(folder,"error.txt"),e.ToString());}
            finally {window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}
