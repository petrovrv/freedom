// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.RegularExpressions;
namespace CO.Module.Web;
public static class AddressInput {
    // Explicit schemes are validated by PageStore, never turned into search queries.
    public static string? Resolve(string text) {
        var s=text.Trim();
        if(s.Length==0)return null;
        if(Regex.IsMatch(s,@"^[a-zA-Z][a-zA-Z0-9+.-]*://") || Regex.IsMatch(s,@"^(?:javascript|data|file|about|mailto):",RegexOptions.IgnoreCase))return PageStore.Allowed(s)?s:null;
        if(!s.Any(char.IsWhiteSpace) && Uri.TryCreate("https://"+s,UriKind.Absolute,out var u)
            && (u.Host.Contains('.') || u.Host=="localhost" || System.Net.IPAddress.TryParse(u.Host.Trim('[',']'),out _)))
            return PageStore.Allowed(u.AbsoluteUri)?u.AbsoluteUri:null;
        return "https://www.google.com/search?q="+Uri.EscapeDataString(s);
    }
}
