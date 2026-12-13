// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using CO.Module.Web;

// No network, profile or UI: production host with real RSA/AES envelopes and delayed callbacks.
internal static class RemoteCancellationCheck {
    public static void Run(string output) {
        Directory.CreateDirectory(output);
        var lines=new List<string>();
        void Check(bool ok,string label){lines.Add((ok?"PASS ":"FAIL ")+label);File.WriteAllLines(Path.Combine(output,"report.txt"),lines);if(!ok)throw new InvalidOperationException(label);}
        try{RunAsync(Check).GetAwaiter().GetResult();Environment.ExitCode=0;}
        catch(Exception e){lines.Add("FAIL "+e.GetType().Name+": "+e.Message);File.WriteAllLines(Path.Combine(output,"report.txt"),lines);Environment.ExitCode=1;}
    }
    static async Task RunAsync(Action<bool,string> check) {
        await Scenario(false,check);
        await Scenario(true,check);
    }
    static async Task Scenario(bool stallCapture,Action<bool,string> check) {
        var key=RandomNumberGenerator.GetBytes(32);var session=Guid.NewGuid().ToString("N");string wrapped="";
        int started=0,stops=0;bool supplied=false;
        var canceled=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Task<JsonNode?> Site(string op,JsonObject args,CancellationToken ct) {
            ct.ThrowIfCancellationRequested();
            switch(args["action"]!.GetValue<string>()) {
                case "start":
                    using(var rsa=RSA.Create()){rsa.ImportSubjectPublicKeyInfo(Convert.FromBase64String(args["public_key"]!.GetValue<string>()),out _);wrapped=Convert.ToBase64String(rsa.Encrypt(key,RSAEncryptionPadding.OaepSHA256));}
                    return Task.FromResult<JsonNode?>(new JsonObject{["online"]=true});
                case "stop":Interlocked.Increment(ref stops);return Task.FromResult<JsonNode?>(new JsonObject{["online"]=false});
                default:
                    var commands=new JsonArray();
                    if(!stallCapture&&!supplied&&args["session"]?.GetValue<string>()==session){supplied=true;for(long n=1;n<=2;n++)commands.Add(new JsonObject{["seq"]=n,["box"]=RemoteCrypto.Seal(key,new JsonObject{["type"]="text",["text"]="synthetic",["generation"]="test"},"input",session,n)});}
                    return Task.FromResult<JsonNode?>(new JsonObject{["online"]=true,["session"]=session,["wrapped_key"]=wrapped,["client_online"]=true,["commands"]=commands});
            }
        }
        async Task Hold(CancellationToken ct){try{await Task.Delay(Timeout.Infinite,ct);}catch(OperationCanceledException){canceled.TrySetResult();throw;}}
        async Task Input(JsonObject command,CancellationToken ct){Interlocked.Increment(ref started);await Hold(ct);}
        async Task<JsonObject> Capture(CancellationToken ct){if(stallCapture)await Hold(ct);return new JsonObject{["synthetic"]=true};}
        using var host=new RemoteHost(Site,Capture,Input,_=>{});
        try {
            await host.Completion.WaitAsync(TimeSpan.FromSeconds(12));
            await canceled.Task.WaitAsync(TimeSpan.FromSeconds(2));
            check(canceled.Task.IsCompleted,stallCapture?"capture timeout cancels underlying callback":"input batch deadline cancels underlying callback");
            check(started==(stallCapture?0:1),stallCapture?"capture timeout starts no input":"second queued command never starts after cancellation");
            check(stops==1,stallCapture?"capture timeout revokes relay once":"input timeout revokes relay once");
        } finally {CryptographicOperations.ZeroMemory(key);}
    }
}
