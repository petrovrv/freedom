// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json.Nodes;
using System.Security.Cryptography;
namespace CO.Module.Web;

// One outbound exchange at a time; commands are never replayed after an uncertain result.
public sealed class RemoteHost : IDisposable {
    readonly Func<string,JsonObject,CancellationToken,Task<JsonNode?>> site;
    readonly Func<CancellationToken,Task<JsonObject>> capture;
    readonly Func<JsonObject,CancellationToken,Task> input;
    readonly Action<string> status;
    readonly CancellationTokenSource stop=new();
    readonly string host=Guid.NewGuid().ToString("N");
    readonly RSA rsa=RSA.Create(2048);byte[]? key;
    string session="";long ack,frameSeq; bool disposed;DateTime lastFrame=DateTime.UtcNow;
    public Task Completion {get;}
    public RemoteHost(Func<string,JsonObject,CancellationToken,Task<JsonNode?>> site,
        Func<CancellationToken,Task<JsonObject>> capture,Func<JsonObject,CancellationToken,Task> input,Action<string> status) {
        this.site=site;this.capture=capture;this.input=input;this.status=status;Completion=Run();
    }
    async Task<JsonNode> Call(JsonObject body,CancellationToken ct) {
        body["host_id"]=host;
        using var limit=CancellationTokenSource.CreateLinkedTokenSource(ct);limit.CancelAfter(TimeSpan.FromSeconds(10));
        var r=await site("web_remote_host",body,limit.Token)??throw new InvalidOperationException("empty_response");
        if(r["error"] is {} err)throw new InvalidOperationException(err.GetValue<string>());
        return r;
    }
    async Task Run() {
        try {
            await Call(new(){["action"]="start",["public_key"]=Convert.ToBase64String(rsa.ExportSubjectPublicKeyInfo())},stop.Token);
            status("Удалённый доступ включён. Подключитесь в CO → Браузер.");
            JsonObject? frame=null;string error="";
            while(!stop.IsCancellationRequested) {
                var body=new JsonObject{["action"]="poll",["session"]=session,["ack_seq"]=ack,["error"]=error};
                if(frame is not null)body["frame"]=frame;
                frame=null;error="";
                var r=await Call(body,stop.Token);
                var next=r["session"]?.GetValue<string>()??"";
                if(next!=session){
                    if(key is not null)CryptographicOperations.ZeroMemory(key);key=null;
                    session=next;ack=0;frameSeq=0;lastFrame=DateTime.UtcNow;
                    if(session.Length==32){key=rsa.Decrypt(Convert.FromBase64String(r["wrapped_key"]!.GetValue<string>()),RSAEncryptionPadding.OaepSHA256);if(key.Length!=32)throw new CryptographicException("bad_key");}
                }
                if(session.Length==32 && r["client_online"]?.GetValue<bool>()==true) {
                    status("Удалённое управление активно. Остановить: ⋮ → Удалённый доступ.");
                    using var batch=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);batch.CancelAfter(TimeSpan.FromSeconds(5));
                    if(r["commands"] is JsonArray commands)foreach(var node in commands) {
                        stop.Token.ThrowIfCancellationRequested();
                        if(node is not JsonObject command)continue;
                        var seq=command["seq"]!.GetValue<long>();
                        if(seq<=ack)continue;
                        // The relay drains once; a gap means uncertain input, so terminate the lease.
                        if(seq!=ack+1)throw new InvalidOperationException("input_sequence_gap");
                        try {var clear=RemoteCrypto.Open(key!,command["box"]!.AsObject(),"input",session,seq);clear["seq"]=seq;await input(clear,batch.Token).WaitAsync(TimeSpan.FromSeconds(5),batch.Token);}catch(OperationCanceledException){throw;}
                        catch {throw new InvalidOperationException("input_rejected_refresh");}
                        ack=seq;
                    }
                    try {
                        var clear=await capture(stop.Token).WaitAsync(TimeSpan.FromSeconds(5),stop.Token);lastFrame=DateTime.UtcNow;var seq=++frameSeq;
                        frame=new(){["seq"]=seq,["box"]=RemoteCrypto.Seal(key!,clear,"frame",session,seq)};
                    }catch(InvalidOperationException){if(DateTime.UtcNow-lastFrame>TimeSpan.FromSeconds(15))throw;}
                    await Task.Delay(150,stop.Token);
                } else { status("Удалённый доступ включён; клиент не подключён.");await Task.Delay(1000,stop.Token); }
            }
        } catch(OperationCanceledException) { }
        catch {status("Удалённый доступ остановлен: соединение потеряно. Включите его снова в меню.");}
        finally {
            stop.Cancel();
            // Stop locally first. A failed revoke is bounded by the server's 30-second host lease.
            if(key is not null)CryptographicOperations.ZeroMemory(key);rsa.Dispose();
            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(4));
            try{await Call(new(){["action"]="stop"},timeout.Token);}catch{}
        }
    }
    public void Dispose(){if(disposed)return;disposed=true;stop.Cancel();}
}
