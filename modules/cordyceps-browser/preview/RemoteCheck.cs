// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Media.Imaging;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Wpf;

// Synthetic-only feasibility probe. No listener, personal profile or external navigation.
internal static class RemoteCheck {
    public static void Run(string output) {
        Directory.CreateDirectory(output);
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-remote-"+Guid.NewGuid());
        var app=new Application { ShutdownMode=ShutdownMode.OnExplicitShutdown };
        var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")) {
            ShowInTaskbar=false,ShowActivated=false,Left=-20000,Top=-20000,Width=1100,Height=760
        };
        var lines=new List<string>();bool failed=false;
        void Log(string value){lines.Add(value);File.WriteAllLines(Path.Combine(output,"report.txt"),lines);}
        void Check(bool ok,string value){failed|=!ok;Log((ok?"PASS ":"FAIL ")+value);}
        window.Loaded+=async(_,_)=>{
            try {
                var v=await window.NewTab();
                if(v?.CoreWebView2 is null)throw new InvalidOperationException("view not ready");
                var c=v.CoreWebView2;
                Task<string> Cdp(string method,object args)=>c.CallDevToolsProtocolMethodAsync(method,JsonSerializer.Serialize(args)).WaitAsync(TimeSpan.FromSeconds(15));
                async Task<string> Eval(string js)=>JsonSerializer.Deserialize<string>(await c.ExecuteScriptAsync("String("+js+")"))??"";
                var loaded=new TaskCompletionSource();
                c.NavigationCompleted+=(_,e)=>{if(e.IsSuccess)loaded.TrySetResult();};
                var html="<html><body style='margin:0;background:#123456;height:3000px'><input id='entry' style='position:absolute;left:20px;top:20px;width:300px;height:40px'><button style='position:absolute;left:20px;top:90px;width:200px;height:50px' onclick=\"document.body.style.background='#dd8844';this.textContent='clicked'\">Click</button></body></html>";
                c.WebResourceRequested+=(_,e)=>{e.Response=c.Environment.CreateWebResourceResponse(new MemoryStream(System.Text.Encoding.UTF8.GetBytes(html)),200,"OK","Content-Type: text/html; charset=utf-8");};
                c.Navigate("https://remote-test.invalid/");
                await loaded.Task.WaitAsync(TimeSpan.FromSeconds(20));await Task.Delay(500);
                Log("runtime="+c.Environment.BrowserVersionString);
                async Task<byte[]> Shot(string name, byte red, byte green, byte blue) {
                    var timer=Stopwatch.StartNew();
                    using var response=JsonDocument.Parse(await Cdp("Page.captureScreenshot",new {format="png",captureBeyondViewport=false}));
                    var bytes=Convert.FromBase64String(response.RootElement.GetProperty("data").GetString()!);
                    File.WriteAllBytes(Path.Combine(output,name+".png"),bytes);
                    using var stream=new MemoryStream(bytes);
                    var bitmap=BitmapFrame.Create(stream,BitmapCreateOptions.None,BitmapCacheOption.OnLoad);
                    Check(bitmap.PixelWidth>500 && bitmap.PixelHeight>300,name+" dimensions "+bitmap.PixelWidth+"x"+bitmap.PixelHeight);
                    var bg=new byte[4];var converted=new System.Windows.Media.Imaging.FormatConvertedBitmap(bitmap,System.Windows.Media.PixelFormats.Bgra32,null,0);
                    converted.CopyPixels(new Int32Rect(500,250,1,1),bg,4,0);
                    Check(bg[2]==red && bg[1]==green && bg[0]==blue,name+" current expected background");
                    Log(name+" bytes="+bytes.Length+" elapsedMs="+timer.ElapsedMilliseconds);
                    return bytes;
                }
                async Task Click(int x,int y){
                    await Cdp("Input.dispatchMouseEvent",new {type="mousePressed",x,y,button="left",buttons=1,clickCount=1});
                    await Cdp("Input.dispatchMouseEvent",new {type="mouseReleased",x,y,button="left",buttons=0,clickCount=1});
                }
                async Task Exercise(string label) {
                    await Click(70,40);
                    await Cdp("Input.insertText",new {text="Remote Привет"});
                    Check(await Eval("document.getElementById('entry').value")=="Remote Привет",label+" Unicode input");
                    await Cdp("Input.dispatchKeyEvent",new {type="keyDown",key="Backspace",code="Backspace",windowsVirtualKeyCode=8});
                    await Cdp("Input.dispatchKeyEvent",new {type="keyUp",key="Backspace",code="Backspace",windowsVirtualKeyCode=8});
                    Check(await Eval("document.getElementById('entry').value")=="Remote Приве",label+" Backspace");
                    await Click(80,110);
                    Check(await Eval("document.querySelector('button').textContent")=="clicked",label+" mouse click");
                }
                var before=await Shot("offscreen-before",0x12,0x34,0x56);
                await Exercise("offscreen");var after=await Shot("offscreen-after",0xdd,0x88,0x44);
                Check(!before.SequenceEqual(after),"frame changed after input");
                window.WindowState=WindowState.Minimized;await Task.Delay(1000);
                await c.ExecuteScriptAsync("document.getElementById('entry').value='';document.querySelector('button').textContent='Click';document.body.style.background='#228866'");
                await Shot("minimized-before",0x22,0x88,0x66);
                await Exercise("minimized");await Shot("minimized-after",0xdd,0x88,0x44);
                await Cdp("Input.dispatchMouseEvent",new {type="mouseWheel",x=400,y=250,deltaX=0,deltaY=350});await Task.Delay(500);
                Check(int.TryParse(await Eval("window.scrollY"),out var scroll)&&scroll>0,"minimized scroll");
                // Exercise the actual production entry points rather than only direct CDP.
                await c.ExecuteScriptAsync("window.scrollTo(0,0);document.getElementById('entry').value=''");await Task.Delay(200);
                var frame=await window.RemoteCapture(CancellationToken.None);
                Check(frame["width"]!.GetValue<int>()==1100 && frame["height"]!.GetValue<int>()==700,"remote viewport metadata");
                using(var jpeg=new MemoryStream(Convert.FromBase64String(frame["jpeg"]!.GetValue<string>()))){var bitmap=BitmapFrame.Create(jpeg,BitmapCreateOptions.None,BitmapCacheOption.OnLoad);Check(bitmap.PixelWidth==1100&&bitmap.PixelHeight==700,"JPEG pixels match input coordinates");}
                JsonObject Cmd(string type)=>new(){["type"]=type,["generation"]=frame["generation"]!.GetValue<string>(),["frame_id"]=frame["frame_id"]!.GetValue<string>()};
                var click=Cmd("click");click["x"]=70.0;click["y"]=40.0;click["button"]="left";await window.RemoteInput(click,CancellationToken.None);
                var text=Cmd("text");text["text"]="Remote Ελληνικά Привет";await window.RemoteInput(text,CancellationToken.None);
                Check(await Eval("document.getElementById('entry').value")=="Remote Ελληνικά Привет","production Unicode input");
                var key=Cmd("key");key["key"]="Backspace";await window.RemoteInput(key,CancellationToken.None);Check(await Eval("document.getElementById('entry').value")=="Remote Ελληνικά Приве","production key input");
                var stale=Cmd("text");stale["generation"]="stale";stale["text"]="BAD";bool denied=false;try{await window.RemoteInput(stale,CancellationToken.None);}catch(InvalidOperationException){denied=true;}Check(denied,"stale frame refused");
                var expired=Cmd("text");expired["text"]="BAD";await Task.Delay(10100);frame=await window.RemoteCapture(CancellationToken.None);denied=false;try{await window.RemoteInput(expired,CancellationToken.None);}catch(InvalidOperationException){denied=true;}Check(denied,"old client frame refused despite fresh host capture");
                var unknown=Cmd("Runtime.evaluate");denied=false;try{await window.RemoteInput(unknown,CancellationToken.None);}catch(InvalidOperationException){denied=true;}Check(denied,"arbitrary CDP refused");
                var secret=RandomNumberGenerator.GetBytes(32);var payload=new JsonObject{["text"]="synthetic Unicode Привет"};var box=RemoteCrypto.Seal(secret,payload,"input","session",1);
                Check(RemoteCrypto.Open(secret,box,"input","session",1)["text"]!.GetValue<string>()=="synthetic Unicode Привет","AES-GCM roundtrip");
                denied=false;try{RemoteCrypto.Open(secret,box,"input","other-session",1);}catch(CryptographicException){denied=true;}Check(denied,"cross-session ciphertext refused");
                denied=false;try{RemoteCrypto.Open(secret,box,"frame","session",1);}catch(CryptographicException){denied=true;}Check(denied,"wrong direction refused");
                denied=false;try{RemoteCrypto.Open(secret,box,"input","session",2);}catch(CryptographicException){denied=true;}Check(denied,"replayed sequence ciphertext refused");
                CryptographicOperations.ZeroMemory(secret);
                Log("NOT TESTED: Windows lock/disconnect, native menus, audio, live CO transport, personal sign-ins.");
            } catch(Exception e){failed=true;Log("FAIL "+e);}
            finally {window.Close();app.Shutdown(failed?1:0);}
        };
        app.Run(window);Environment.ExitCode=failed?1:0;
    }
}
