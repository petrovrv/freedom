// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
namespace CO.Module.Web;

// The browser's end of the sealed channel to the person's mail handler on the home server (module home-relay; the same
// envelope as its ui/relay.js, the other end is home/relayd.py): ECDH P-256 of a key of this process and the worker's key
// (from mail_status) -> HKDF-SHA256 (salt "<env>|concierge-mail|<id>", info "freedom-home-relay/1 req|res") ->
// AES-256-GCM, 12-byte nonce, AAD = id. The site (mail_status / mail_call of the module concierge-mail, called with this
// device's Google token) carries ciphertext only. Keys live in memory only.
public sealed class MailRelay(Func<string,JsonObject,CancellationToken,Task<JsonNode?>> site) {
    const string Module="concierge-mail";
    readonly ECDiffieHellman mine=ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);

    public sealed class RelayError(string code):Exception(code) {public string Code {get;}=code;}

    public static byte[] RawPublic(ECDiffieHellman key) {
        var q=key.ExportParameters(false).Q;
        return [0x04,..q.X!,..q.Y!];
    }
    static ECDiffieHellman Peer(byte[] raw) {
        if(raw.Length!=65 || raw[0]!=0x04)throw new RelayError("bad_worker_key");
        return ECDiffieHellman.Create(new ECParameters{Curve=ECCurve.NamedCurves.nistP256,Q=new ECPoint{X=raw[1..33],Y=raw[33..]}});
    }
    public static byte[] Key(ECDiffieHellman mine,byte[] peerRaw,string env,string id,string dir) {
        using var peer=Peer(peerRaw);
        var shared=mine.DeriveRawSecretAgreement(peer.PublicKey);
        try {return HKDF.DeriveKey(HashAlgorithmName.SHA256,shared,32,Encoding.UTF8.GetBytes(env+"|"+Module+"|"+id),Encoding.UTF8.GetBytes("freedom-home-relay/1 "+dir));}
        finally {CryptographicOperations.ZeroMemory(shared);}
    }
    // dir: "req" for the browser's requests, "res" for the worker's answers (the tests play the worker)
    public static JsonObject Seal(ECDiffieHellman mine,byte[] peerRaw,string env,string id,JsonObject value,string dir="req") {
        var key=Key(mine,peerRaw,env,id,dir);var iv=RandomNumberGenerator.GetBytes(12);
        var plain=Encoding.UTF8.GetBytes(value.ToJsonString());var ct=new byte[plain.Length];var tag=new byte[16];
        using(var gcm=new AesGcm(key,16))gcm.Encrypt(iv,plain,ct,tag,Encoding.ASCII.GetBytes(id));
        CryptographicOperations.ZeroMemory(key);CryptographicOperations.ZeroMemory(plain);
        return new JsonObject{["id"]=id,["pk"]=Convert.ToBase64String(RawPublic(mine)),["iv"]=Convert.ToBase64String(iv),["ct"]=Convert.ToBase64String([..ct,..tag])};
    }
    public static JsonNode? Open(ECDiffieHellman mine,byte[] peerRaw,string env,string id,string iv,string ct,string dir="res") {
        var key=Key(mine,peerRaw,env,id,dir);var all=Convert.FromBase64String(ct);
        if(all.Length<16)throw new RelayError("bad_answer");
        var plain=new byte[all.Length-16];
        try {
            using(var gcm=new AesGcm(key,16))gcm.Decrypt(Convert.FromBase64String(iv),all[..^16],all[^16..],plain,Encoding.ASCII.GetBytes(id));
            return JsonNode.Parse(plain);
        } catch(CryptographicException) {throw new RelayError("bad_answer");}
        finally {CryptographicOperations.ZeroMemory(key);CryptographicOperations.ZeroMemory(plain);}
    }

    // One call of the mail handler: its result, or RelayError(code) (not_paired, offline, rate_limited, unknown action, ...).
    public async Task<JsonNode?> CallAsync(string action,JsonObject args,CancellationToken ct) {
        var status=await site("mail_status",new JsonObject(),ct) as JsonObject??throw new RelayError("no_answer");
        if(status["paired"]?.GetValue<bool>()!=true)throw new RelayError("not_paired");
        if(status["online"]?.GetValue<bool>()!=true)throw new RelayError("offline");
        var env=(string?)status["env"]??"";var pub=(string?)status["pub"]??"";
        if(env.Length==0 || pub.Length==0)throw new RelayError("offline");
        byte[] peer;try{peer=Convert.FromBase64String(pub);}catch(FormatException){throw new RelayError("bad_worker_key");}
        var id=Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        var envelope=Seal(mine,peer,env,id,new JsonObject{["action"]=action,["args"]=args,["ts"]=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()});
        var answer=await site("mail_call",envelope,ct) as JsonObject??throw new RelayError("no_answer");
        if(answer["error"] is {} e)throw new RelayError((string?)e??"error");
        var opened=Open(mine,peer,env,id,(string?)answer["iv"]??"",(string?)answer["ct"]??"") as JsonObject??throw new RelayError("bad_answer");
        if(opened["ok"]?.GetValue<bool>()!=true)throw new RelayError((string?)opened["error"]??"worker_error");
        return opened["result"];
    }
}
