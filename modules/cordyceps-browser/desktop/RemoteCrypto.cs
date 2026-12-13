// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
namespace CO.Module.Web;

// Ephemeral end-to-end envelope. CO relays public keys and ciphertext only.
public static class RemoteCrypto {
    static byte[] Aad(string direction,string session,long seq)=>Encoding.UTF8.GetBytes($"{direction}:{session}:{seq}");
    public static JsonObject Seal(byte[] key,JsonObject value,string direction,string session,long seq) {
        var plain=Encoding.UTF8.GetBytes(value.ToJsonString());var iv=RandomNumberGenerator.GetBytes(12);var data=new byte[plain.Length+16];
        try{using var aes=new AesGcm(key,16);aes.Encrypt(iv,plain,data.AsSpan(0,plain.Length),data.AsSpan(plain.Length),Aad(direction,session,seq));}
        finally{CryptographicOperations.ZeroMemory(plain);}
        return new(){["iv"]=Convert.ToBase64String(iv),["data"]=Convert.ToBase64String(data)};
    }
    public static JsonObject Open(byte[] key,JsonObject box,string direction,string session,long seq) {
        var encoded=box["data"]?.GetValue<string>()??"";if(encoded.Length>30000)throw new CryptographicException("input_limit");
        var iv=Convert.FromBase64String(box["iv"]!.GetValue<string>());var data=Convert.FromBase64String(encoded);
        if(iv.Length!=12||data.Length<16)throw new CryptographicException("bad_envelope");
        var plain=new byte[data.Length-16];
        try {using var aes=new AesGcm(key,16);aes.Decrypt(iv,data.AsSpan(0,plain.Length),data.AsSpan(plain.Length),plain,Aad(direction,session,seq));return JsonNode.Parse(plain) as JsonObject??throw new CryptographicException("bad_input");}
        finally{CryptographicOperations.ZeroMemory(plain);}
    }
}
