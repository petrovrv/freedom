// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Media.Imaging;
using CO.Core.Auth;
using CO.Module.Web;

// Full production host + real PHP state machine, isolated from the network and personal profiles.
internal static class RemoteRelayCheck {
    public static void Run(string output,string php,string router,bool live=false) {
        Directory.CreateDirectory(output);
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-relay-check-"+Guid.NewGuid().ToString("N"));
        var state=Path.Combine(root,"relay");Directory.CreateDirectory(state);
        var app=new Application{ShutdownMode=ShutdownMode.OnExplicitShutdown};
        var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){
            ShowInTaskbar=false,ShowActivated=false,Left=-20000,Top=-20000,Width=1100,Height=760
        };
        var lines=new List<string>();bool failed=false;RemoteHost? host=null;
        using var limit=new CancellationTokenSource(TimeSpan.FromSeconds(90));
        var key=RandomNumberGenerator.GetBytes(32);
        void Log(string value){lines.Add(value);File.WriteAllLines(Path.Combine(output,"report.txt"),lines);}
        void Check(bool ok,string label){Log((ok?"PASS ":"FAIL ")+label);if(!ok)throw new InvalidOperationException(label);}
        async Task<JsonObject> Relay(string op,JsonObject args,CancellationToken ct) {
            var start=new ProcessStartInfo(php){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};
            start.ArgumentList.Add(router);start.ArgumentList.Add(state);
            using var process=Process.Start(start)??throw new InvalidOperationException("fixture_start_failed");
            try {
                var stdout=process.StandardOutput.ReadToEndAsync(ct);var stderr=process.StandardError.ReadToEndAsync(ct);
                await process.StandardInput.WriteAsync(new JsonObject{["op"]=op,["args"]=args}.ToJsonString().AsMemory(),ct);
                process.StandardInput.Close();await process.WaitForExitAsync(ct);
                var text=await stdout;var error=await stderr;
                if(process.ExitCode!=0)throw new InvalidOperationException("fixture_failed: "+error);
                return JsonNode.Parse(text)?.AsObject()??throw new InvalidOperationException("fixture_empty_response");
            } finally {if(!process.HasExited)process.Kill();}
        }
        window.Loaded+=async(_,_)=>{
            try {
                Log(live?"START live CO relay check with synthetic browser":"START offline PHP relay check with synthetic browser");
                if(live) {
                    var preflight=await Relay("client",new(){["action"]="status"},limit.Token);
                    Check(preflight["error"] is null && preflight["online"]?.GetValue<bool>()==false,"live preflight: no existing host lease");
                }
                Log("PHASE initialize isolated WebView");
                var view=await window.NewTab().WaitAsync(limit.Token);var core=view?.CoreWebView2??throw new InvalidOperationException("view_not_ready");
                var loaded=new TaskCompletionSource();core.NavigationCompleted+=(_,e)=>{if(e.IsSuccess)loaded.TrySetResult();};
                const string html="<html><body style='margin:0;background:#123456;height:2000px'><input id='entry' style='position:absolute;left:20px;top:20px;width:300px;height:40px'></body></html>";
                core.WebResourceRequested+=(_,e)=>{e.Response=core.Environment.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(html)),200,"OK","Content-Type: text/html; charset=utf-8");};
                core.Navigate("https://remote-test.invalid/");await loaded.Task.WaitAsync(limit.Token);await Task.Delay(300,limit.Token);
                Log("PHASE start host and establish encrypted client session");
                host=new RemoteHost(async(_,args,ct)=>await Relay("host",args,ct),window.RemoteCapture,async(c,ct)=>{try{await window.RemoteInput(c,ct);}catch(Exception e){Log("INPUT "+e.GetType().Name+": "+e.Message);throw;}},s=>Log("HOST "+s));
                var clientId=Guid.NewGuid().ToString("N");string session="";long seq=0;
                async Task<JsonObject> Client(string action,JsonArray? commands=null) {
                    var args=new JsonObject{["action"]=action,["client_id"]=clientId,["session"]=session};if(commands is not null)args["commands"]=commands;
                    return await Relay("client",args,limit.Token);
                }
                JsonObject status;
                do {await Task.Delay(150,limit.Token);status=await Client("status");}while(status["online"]?.GetValue<bool>()!=true);
                using(var rsa=RSA.Create()) {
                    var pub=status["public_key"]!.GetValue<string>();rsa.ImportSubjectPublicKeyInfo(Convert.FromBase64String(pub),out _);
                    var connected=await Relay("client",new(){["action"]="connect",["client_id"]=clientId,["public_key"]=pub,["wrapped_key"]=Convert.ToBase64String(rsa.Encrypt(key,RSAEncryptionPadding.OaepSHA256))},limit.Token);
                    session=connected["session"]?.GetValue<string>()??throw new InvalidOperationException("connect_failed");
                }
                Check(session.Length==32,"RSA-OAEP session established through real PHP relay");
                async Task<JsonObject> Frame(long minAck=0) {
                    while(true) {
                        var r=await Client("poll");
                        if(r["error"]?.GetValue<string>() is {Length:>0} err)throw new InvalidOperationException(err);
                        if(r["frame"] is JsonObject envelope && (r["ack_seq"]?.GetValue<long>()??0)>=minAck) {
                            var box=envelope["box"]!.AsObject();var data=Convert.FromBase64String(box["data"]!.GetValue<string>());var plain=new byte[data.Length-16];
                            try {using var aes=new AesGcm(key,16);aes.Decrypt(Convert.FromBase64String(box["iv"]!.GetValue<string>()),data.AsSpan(0,plain.Length),data.AsSpan(plain.Length),plain,Encoding.UTF8.GetBytes($"frame:{session}:{envelope["seq"]!.GetValue<long>()}"));return JsonNode.Parse(plain)!.AsObject();}
                            finally{CryptographicOperations.ZeroMemory(plain);}
                        }
                        if(host.Completion.IsCompleted)throw new InvalidOperationException("host_stopped_early");
                        await Task.Delay(150,limit.Token);
                    }
                }
                Log("PHASE wait for first encrypted frame");
                var frame=await Frame();
                using(var stream=new MemoryStream(Convert.FromBase64String(frame["jpeg"]!.GetValue<string>()))) {
                    var bitmap=BitmapFrame.Create(stream,BitmapCreateOptions.None,BitmapCacheOption.OnLoad);
                    Check(bitmap.PixelWidth==frame["width"]!.GetValue<int>() && bitmap.PixelHeight==frame["height"]!.GetValue<int>(),"AES-GCM frame decrypts to actual viewport JPEG");
                }
                var generation=frame["generation"]!.GetValue<string>();
                Log("PHASE send encrypted input and verify acknowledgment");
                JsonObject Sealed(JsonObject command) {command["generation"]=generation;command["frame_id"]=frame["frame_id"]!.GetValue<string>();var n=++seq;return new(){["seq"]=n,["box"]=RemoteCrypto.Seal(key,command,"input",session,n)};}
                var click=Sealed(new(){["type"]="click",["x"]=70.0,["y"]=40.0,["button"]="left"});
                var text=Sealed(new(){["type"]="text",["text"]="Relay Привет Ελληνικά"});
                var accepted=await Client("poll",new JsonArray(click,text));Check(accepted["accepted_seq"]!.GetValue<long>()==2,"encrypted click and text queued");
                frame=await Frame(2);
                async Task<string> Value()=>JsonSerializer.Deserialize<string>(await core.ExecuteScriptAsync("document.getElementById('entry').value").WaitAsync(limit.Token))??"";
                Check(await Value()=="Relay Привет Ελληνικά","actual WebView receives encrypted Unicode input and host acknowledges");
                await Client("poll",new JsonArray(click.DeepClone(),text.DeepClone()));await Task.Delay(500,limit.Token);await Frame(2);
                Check(await Value()=="Relay Привет Ελληνικά","retry does not duplicate text");
                if(!live) {
                    var disk=await File.ReadAllTextAsync(Directory.GetFiles(state,"remote-*.json").Single(),limit.Token);
                    Check(!disk.Contains("Relay Привет")&&!disk.Contains("remote-test.invalid")&&!disk.Contains("generation"),"relay stores no clear page or entered text");
                }
                Log("PHASE disconnect client and stop host");
                await Client("disconnect");
                var late=await Client("poll",new JsonArray(Sealed(new(){["type"]="text",["text"]="BAD"})));
                Check(late["error"]?.GetValue<string>()=="session_expired","disconnected client input refused");
                await Task.Delay(500,limit.Token);Check(await Value()=="Relay Привет Ελληνικά","revoked input does not reach WebView");
                host.Dispose();await host.Completion.WaitAsync(limit.Token);
                Check((await Client("status"))["online"]?.GetValue<bool>()==false,"local stop removes server lease");
                Log(live?"TESTED: live authenticated CO relay with synthetic browser. NOT TESTED: locked Windows, personal sign-ins.":"TESTED: offline PHP relay fixture. NOT TESTED: live CO authentication/network, locked Windows, personal sign-ins.");
            } catch(Exception e){failed=true;Log("FAIL "+e.GetType().Name+": "+e.Message);}
            finally {
                host?.Dispose();if(host is not null)try{await host.Completion.WaitAsync(TimeSpan.FromSeconds(6));}catch{failed=true;Log("FAIL host shutdown timeout");}
                CryptographicOperations.ZeroMemory(key);window.Close();app.Shutdown(failed?1:0);
            }
        };
        app.Run(window);Environment.ExitCode=failed?1:0;
    }
}
