// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text;
using System.Text.Json;
using System.Security.Cryptography;
using CO.Core.Auth;
namespace CO.Module.Web;

public sealed record PageCard(string Id, DateTimeOffset Discovered, string[] Versions);
// Device-local keeper prototype. Locators are credentials: never put a URL, title or page text in the index.
// No background collection and no inference that the person read a page.
public sealed class PageStore
{
    readonly string file, env; readonly ISecretStore secrets;
    readonly object gate = new();
    public PageStore(string directory, string environment, ISecretStore vault) {
        if (environment.Length is <1 or >64 || !environment.All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '_')) throw new ArgumentException("Invalid environment");
        env=environment; secrets=vault; Directory.CreateDirectory(directory);
        file=Path.Combine(directory,"cards-"+env+".json");
    }
    string Key(string id)=>"aiwb/web/"+env+"/"+id;
    public string Address(PageCard c)=>$"aiwb://{env}/web/page/{c.Id}";
    public static bool Allowed(string url)=>Uri.TryCreate(url,UriKind.Absolute,out var u) && u.Scheme is "https" or "http" && u.UserInfo.Length==0;
    public PageCard[] List() {
        lock(gate) {
            var cards=File.Exists(file)?JsonSerializer.Deserialize<PageCard[]>(File.ReadAllText(file))??[]:[];
            if(cards.Length>500 || cards.Any(c=>c is null || !Guid.TryParseExact(c.Id,"N",out _) || c.Versions is null || c.Versions.Length>100))
                throw new InvalidDataException("Invalid card index");
            return cards;
        }
    }
    FileStream WriterLock() {
        for(var attempt=0;;attempt++) {
            try {return new FileStream(file+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
            catch(IOException) when(attempt<20){Thread.Sleep(25);}
        }
    }
    public string? Locator(PageCard c) { lock(gate) return List().Any(p=>p.Id==c.Id)?secrets.Read(Key(c.Id)):null; }
    public PageCard Save(string url, string? extractedText=null) {
        if(!Allowed(url) || Encoding.UTF8.GetByteCount(url)>2000) throw new ArgumentException("Unsupported address or address too long");
        lock(gate) {
            using var writer=WriterLock();
            var cards=List().ToList();
            var card=cards.FirstOrDefault(c=>secrets.Read(Key(c.Id))==url);
            bool added=card is null;
            if(added && cards.Count>=500) throw new InvalidOperationException("Card limit reached (500)");
            card??=new(Guid.NewGuid().ToString("N"),DateTimeOffset.UtcNow,[]);
            // This hash denotes only the captured rendered-text representation, never the entire document.
            if(extractedText is not null) {
                var hash="rendered-text-sha256:"+Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(extractedText))).ToLowerInvariant();
                if(!card.Versions.Contains(hash)) card=card with {Versions=card.Versions.Append(hash).TakeLast(100).ToArray()};
            }
            if(added) secrets.Write(Key(card.Id),url);
            cards.RemoveAll(c=>c.Id==card.Id);cards.Add(card);
            var temp=file+".tmp";
            try { File.WriteAllText(temp,JsonSerializer.Serialize(cards));File.Move(temp,file,true); }
            catch { if(added) secrets.Delete(Key(card.Id)); throw; }
            return card;
        }
    }
}
