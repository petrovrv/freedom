// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
namespace CO.Module.Web;

// AI cookie consent (0.4.0) over Consent-O-Matic: a personal tab that still shows a consent banner a few seconds after
// loading gets it answered "only necessary". The banner is found in an isolated world (the page cannot see or patch the
// script); only the site's host and the texts of the banner's buttons go to the model (CookieModel, the module's server
// op), which names one button. A button that accepts everything is never clicked whatever the model says. The steps
// that closed the banner are remembered per host in <profile>/cookie-choices.json, so the model is asked once per site.
public sealed partial class BrowserWindow {
    // {host, buttons[], done[]} -> {choice: index|null}; null = no AI (preview, not signed in).
    public Func<JsonObject,CancellationToken,Task<JsonNode?>>? CookieModel { get; set; }
    public sealed record CookieChoice(List<string> Steps,bool None,DateTime At);
    const int MaxCookieSteps=3,MaxCookieHosts=2000;
    string CookieFile=>Path.Combine(profile,"cookie-choices.json");
    string CookieSettingsFile=>Path.Combine(profile,"cookie-ai.json");
    readonly Dictionary<string,DateTime> cookieRuns=new(StringComparer.Ordinal);
    public bool CookieAiOn {
        get {try{return JsonNode.Parse(File.ReadAllText(CookieSettingsFile))?["on"]?.GetValue<bool>()!=false;}catch{return true;}}
        set {try{Directory.CreateDirectory(profile);File.WriteAllText(CookieSettingsFile,new JsonObject{["on"]=value}.ToJsonString());}catch{status.Text="Настройка cookies не сохранена.";}}
    }
    public Dictionary<string,CookieChoice> LoadCookieChoices() {
        try {return JsonSerializer.Deserialize<Dictionary<string,CookieChoice>>(File.ReadAllText(CookieFile))??new();}
        catch {return new();}
    }
    void SaveCookieChoice(string host,CookieChoice? choice) {
        try {
            var all=LoadCookieChoices();
            if(choice is null)all.Remove(host);else all[host]=choice;
            foreach(var old in all.OrderBy(kv=>kv.Value.At).Take(Math.Max(0,all.Count-MaxCookieHosts)).Select(kv=>kv.Key).ToList())all.Remove(old);
            Directory.CreateDirectory(profile);var tmp=CookieFile+".tmp";File.WriteAllText(tmp,JsonSerializer.Serialize(all));File.Move(tmp,CookieFile,true);
        } catch {status.Text="Решение по cookies не сохранено.";}
    }
    public static string CookieHost(string url)=>Uri.TryCreate(url,UriKind.Absolute,out var u)?Regex.Replace(u.IdnHost.ToLowerInvariant(),@"^www\.",""):"";

    // Accept-everything buttons are refused even when the model picks one; "accept only necessary", "allow selection" pass.
    static readonly Regex AcceptWords=new(@"accept|allow|agree|akzeptier|zustimm|einverstanden|accepteer|akkoord|toestaan|accepter|autoriser|j'accepte|acept|accett|принять|принимаю|соглас|разреш",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    static readonly Regex LimitWords=new(@"without|zonder|ohne|sans |senza|bsin |bnot |bno |bnie|niet |bбез|necessar|essential|required|strictly|only|reject|decline|refuse|deny|selection|selected|choice|save|confirm my|noodzakelijk|essenti|functione|weiger|alleen|selectie|keuze|opslaan|bewaar|notwendig|erforderlich|nur |ablehn|auswahl|speicher|nécessaire|necessaire|uniquement|refuser|sélection|selection|enregistr|necesari|rechaz|necessari|rifiut|необходим|обязательн|только|отклон|выбран|сохран",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    // Paywall "reject and subscribe", sign-in and payment buttons are never pressed either.
    static readonly Regex PaidWords=new(@"subscri|abonn|abo|pay|betal|bezahl|zahl|payer|pagar|pagare|sign ?in|log ?in|inlog|anmeld|connexion|se connecter|подпис|оплат|войти|купить|kaufen|kopen|acheter",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    public static bool CookieButtonAllowed(string text)=>!PaidWords.IsMatch(text) && (!AcceptWords.IsMatch(text) || LimitWords.IsMatch(text));

    // Isolated-world script: finds a visible consent banner (known containers, dialogs, fixed boxes near <body>, open
    // shadow roots) and returns the texts of its buttons; with a text it clicks the first button that has it.
    const string CookieScript="""
((click,sub) => {
  const KW=/cookie|consent|gdpr|rgpd|privacy|privacidad|privacit|datenschutz|einwillig|toestemming|gegevens|données|donnees|куки|cookie-файл|конфиденциальн|персональн/i;
  const STRONG=/cookie|consent|einwillig|toestemming|gdpr|rgpd|куки/i; // a frame (ads, players) needs one of these
  const SEL='[id*=cookie i],[class*=cookie i],[id*=consent i],[class*=consent i],[id*=gdpr i],[class*=gdpr i],[id*=cmp i],[aria-label*=cookie i],[aria-label*=consent i],[aria-label*=privacy i],[role=dialog],[role=alertdialog],[aria-modal=true],dialog';
  const shown=el=>{const r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;const s=getComputedStyle(el);return s.visibility!=='hidden'&&s.display!=='none'&&+s.opacity>0.05;};
  const roots=[document];
  for(let i=0;i<roots.length&&i<40;i++)for(const el of roots[i].querySelectorAll('*'))if(el.shadowRoot)roots.push(el.shadowRoot);
  const cands=new Set();
  for(const r of roots){
    for(const el of r.querySelectorAll(SEL))cands.add(el);
    for(const el of r.querySelectorAll('body>*,body>*>*')){const p=getComputedStyle(el).position;if(p==='fixed'||p==='sticky')cands.add(el);}
    if(r!==document&&r.host)cands.add(r.host);
    // a banner in the page flow (LinkedIn's "respects your privacy" bar): the nearest short box around a button that
    // speaks of cookies or consent and offers a choice, in view at load (a footer link "Cookies" below the fold is not one)
    const CHOICE=/accept|reject|agree|allow|decline|refuse|accepteer|weiger|akzept|ablehn|accepter|refuser|принять|отклон/i;
    const inView=el=>{const q=el.getBoundingClientRect();return q.top<innerHeight&&q.bottom>0;};
    for(const el of r.querySelectorAll('button,[role=button]')){if(!shown(el)||!inView(el))continue;let a=el.parentElement;
      for(let k=0;a&&k<6&&a!==document.body&&a!==document.documentElement;k++,a=a.parentElement){const t=a.innerText||'';if(t.length>1500)break;if(STRONG.test(t)){if(CHOICE.test(t))cands.add(a);break;}}}
  }
  if(sub&&document.body)cands.add(document.body);
  const text=el=>(el.innerText||el.value||el.getAttribute('aria-label')||el.title||'').replace(/\s+/g,' ').trim();
  const deep=(el,sel)=>{const out=[...el.querySelectorAll(sel)];if(el.shadowRoot)out.push(...el.shadowRoot.querySelectorAll(sel));return out;};
  const BTN='button,[role=button],input[type=button],input[type=submit],a:not([href]),a[href="#"],a[href^="javascript:"]';
  const words=el=>(el.innerText||'')+' '+(el.shadowRoot?el.shadowRoot.textContent:'');
  // a banner is a box with a consent word and buttons, not the whole page (that one has a footer link "Privacy" too)
  const banners=[...cands].filter(el=>{if((el===document.body&&!sub)||el===document.documentElement||!shown(el))return false;const w=words(el);return w.length<=5000&&(sub?STRONG:KW).test(w)&&deep(el,BTN).filter(shown).length<=25&&deep(el,BTN).some(shown);});
  const top=banners.filter(el=>!banners.some(o=>o!==el&&o.contains(el)));
  const buttons=[];const seen=new Set();
  for(const b of top)for(const el of deep(b,BTN)){if(seen.has(el)||!shown(el))continue;seen.add(el);const t=text(el);if(t&&t.length<=80)buttons.push([el,t,b]);}
  if(click!==null){const hit=buttons.find(([,t])=>t.toLowerCase()===click.toLowerCase());if(!hit)return JSON.stringify({clicked:false});
    // optional purposes first: every enabled toggle of the banner is switched off; one that stays on blocks the click
    const on=el=>el.checked===true||el.getAttribute('aria-checked')==='true'||el.getAttribute('aria-pressed')==='true';
    const off=el=>el.disabled||el.getAttribute('aria-disabled')==='true';
    // an opt-out toggle ("do not sell", "object to legitimate interest") is switched ON: there on means less tracking
    const label=el=>((el.labels?[...el.labels].map(l=>l.innerText).join(' '):'')+' '+(el.getAttribute('aria-label')||'')+' '+(el.closest('label')||el).innerText).slice(0,200);
    const OPTOUT=/do not (sell|share)|don't (sell|share)|opt[ -]?out|object to|right to object|niet verkopen|niet delen|bezwaar maken|nicht verkaufen|widerspruch|widersprechen|s'opposer|ne pas vendre|не продавать|возражаю/i;
    const POSITIVE=/allow|accept|consent|enable|toestaan|accepteer|erlaub|akzept|autoris|разреш|принять/i;
    const all=deep(hit[2],'input[type=checkbox],[role=switch],[role=checkbox]').filter(el=>!off(el));
    const outs=all.filter(el=>{const t=label(el);return OPTOUT.test(t)&&!POSITIVE.test(t);});
    // a toggle without its own label whose row speaks of opting out is left as it is (its meaning is unclear)
    const row=el=>(el.closest('li,tr')||{innerText:''}).innerText;
    const toggles=all.filter(el=>!outs.includes(el)&&!(label(el).trim().length===0&&OPTOUT.test(row(el))));
    for(const el of toggles)if(on(el))el.click();
    for(const el of outs)if(!on(el))el.click();
    if(toggles.some(on)||outs.some(el=>!on(el)))return JSON.stringify({clicked:false,toggles:true});
    hit[0].click();return JSON.stringify({clicked:true});}
  return JSON.stringify({banner:buttons.length>0,buttons:buttons.slice(0,15).map(([,t])=>t)});
})
""";
    // The main frame first, then its child frames (consent platforms often draw the banner in an iframe; inside one the
    // whole document may be the banner). A frame the page process does not own (out of process) is skipped.
    static async Task<JsonElement> CookieEval(CoreWebView2 core,string? click) {
        using var tree=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree","{}"));
        var frames=new List<string>();
        void Walk(JsonElement node,int depth){if(frames.Count>=20)return;frames.Add(node.GetProperty("frame").GetProperty("id").GetString()!);if(depth<3 && node.TryGetProperty("childFrames",out var kids))foreach(var k in kids.EnumerateArray())Walk(k,depth+1);}
        Walk(tree.RootElement.GetProperty("frameTree"),0);
        for(int i=0;i<frames.Count;i++) {
            JsonElement found;
            try {
                using var world=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld",JsonSerializer.Serialize(new{frameId=frames[i],worldName="coCookies"})));
                var context=world.RootElement.GetProperty("executionContextId").GetInt32();
                var expression=CookieScript.Trim()+"("+JsonSerializer.Serialize(click)+","+(i>0?"true":"false")+")";
                using var result=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate",JsonSerializer.Serialize(new{expression,contextId=context,returnByValue=true})));
                using var answer=JsonDocument.Parse(result.RootElement.GetProperty("result").GetProperty("value").GetString()??"{}");found=answer.RootElement.Clone();
            } catch {if(i==0)throw;continue;}
            if(found.TryGetProperty(click is null?"banner":"clicked",out var hit) && hit.GetBoolean())return found;
        }
        using var none=JsonDocument.Parse(click is null?"{\"banner\":false,\"buttons\":[]}":"{\"clicked\":false}");return none.RootElement.Clone();
    }
    static List<string> CookieButtons(JsonElement scan)=>scan.TryGetProperty("buttons",out var b)?b.EnumerateArray().Select(x=>x.GetString()??"").Where(x=>x.Length>0).ToList():new();

    // Called after a personal page finished loading; Consent-O-Matic gets the first seconds.
    async void CookieCheck(Page page) {
        try {
            if(page.Private || agentPages.Values.Contains(page) || page.View.CoreWebView2 is not {} core || !CookieAiOn)return;
            var generation=page.Generation;var host=CookieHost(core.Source);
            if(host.Length==0 || !core.Source.StartsWith("http",StringComparison.OrdinalIgnoreCase))return;
            // switching the AI off stops a run that is waiting or asking: checked before every request and every click
            bool Live()=>!closed && page.Generation==generation && page.View.CoreWebView2 is not null && CookieHost(core.Source)==host && CookieAiOn;
            JsonElement scan=default;
            foreach(var wait in new[]{3000,4000}) {
                await Task.Delay(wait);if(!Live())return;
                scan=await CookieEval(core,null);if(scan.GetProperty("banner").GetBoolean())break;
            }
            if(!scan.GetProperty("banner").GetBoolean())return;
            // one run per host and tab a minute: a banner that comes back after the answer does not start a loop
            var key=host+"|"+page.GetHashCode();
            if(cookieRuns.TryGetValue(key,out var last) && DateTime.UtcNow-last<TimeSpan.FromMinutes(1))return;
            cookieRuns[key]=DateTime.UtcNow;
            var known=LoadCookieChoices().GetValueOrDefault(host);
            if(known is {None:true} && DateTime.UtcNow-known.At<TimeSpan.FromDays(7))return;
            var done=new List<string>();
            if(known is {None:false} && known.Steps.Count>0) {
                foreach(var step in known.Steps) {
                    if(!Live() || !CookieButtonAllowed(step))break;
                    if(!(await CookieEval(core,step)).GetProperty("clicked").GetBoolean())break;
                    done.Add(step);await Task.Delay(1200);
                }
                if(!Live() || !(await CookieEval(core,null)).GetProperty("banner").GetBoolean()){status.Text=$"Cookies на {host}: только необходимые (запомненное решение).";return;}
                done.Clear();scan=await CookieEval(core,null); // the remembered path no longer fits: ask again
            }
            if(CookieModel is not {} model)return;
            for(int i=0;i<MaxCookieSteps;i++) {
                var buttons=CookieButtons(scan);if(buttons.Count==0)break;
                if(!Live())return;
                var request=new JsonObject{["host"]=host,["buttons"]=new JsonArray(buttons.Select(b=>(JsonNode)b).ToArray()),["done"]=new JsonArray(done.Select(b=>(JsonNode)b).ToArray())};
                using var cts=new CancellationTokenSource(TimeSpan.FromSeconds(60));
                var answer=await model(request,cts.Token);
                if(!Live())break;
                if(answer?["error"] is not null){status.Text="Cookies: ИИ недоступен ("+answer["error"]+"); баннер оставлен вам.";return;}
                var choice=answer?["choice"] is JsonValue v && v.TryGetValue<int>(out var n) && n>=0 && n<buttons.Count ? buttons[n] : null;
                if(choice is null || !CookieButtonAllowed(choice)) {
                    if(done.Count==0)SaveCookieChoice(host,new CookieChoice(new(),true,DateTime.UtcNow));
                    status.Text=$"Cookies на {host}: подходящей кнопки нет, баннер оставлен вам.";return;
                }
                if(!Live())return;
                if(!(await CookieEval(core,choice)).GetProperty("clicked").GetBoolean())break;
                done.Add(choice);await Task.Delay(1500);
                if(!Live() || !(scan=await CookieEval(core,null)).GetProperty("banner").GetBoolean()) {
                    SaveCookieChoice(host,new CookieChoice(done,false,DateTime.UtcNow));
                    status.Text=$"Cookies на {host}: только необходимые — ИИ нажал «{string.Join("» → «",done)}». Решение запомнено.";return;
                }
            }
            status.Text=$"Cookies на {host}: баннер не закрылся"+(done.Count>0?$" после «{string.Join("» → «",done)}»":"")+", оставлен вам.";
        } catch {/* a page that navigated away or a model that failed leaves the banner to the person */}
    }
    void ForgetCookieChoice() {
        var host=Current?.View.CoreWebView2?.Source is {} s?CookieHost(s):"";
        if(host.Length==0){status.Text="Сначала откройте сайт.";return;}
        SaveCookieChoice(host,null);cookieRuns.Clear();status.Text=$"Решение по cookies для {host} забыто; при следующей загрузке ИИ спросит заново.";
    }
}
