// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
namespace CO.Module.Web;

// Codes from mail (0.10.0): a one-time-code field (autocomplete=one-time-code, a "verification code" label, a row of
// one-digit boxes) in a personal or private tab gets a small ✉ chip. The window asks the person's mail handler on the home
// server (MailRelay -> relay action `codes` of concierge-mail), which reads the newest Gmail messages once, pulls the code
// out in memory and gives it only when the sender's domain is the site's own and Gmail verified the sender; any other
// code is first announced by its sender; «Показать…» opens the window's own warning dialog (a page cannot hide or cover it)
// and only after «Да» the code is fetched and typed into the field, never shown in the page. Nothing is stored: the code lives in
// this call, in the chip and, after «Вставить», in the field. Banks, itsme, government and mail sites never get codes.
// Without a code for this site yet the window asks again every 5 s for 2 minutes while the field waits empty.
// The script lives in its own isolated world of every frame (like AI polish): the page sees neither the chip's content
// (closed shadow root) nor the code before the person inserts it. A focus right after the person's click or key starts the
// lookup; a field the page focused itself waits for a click on the chip. Agent tabs never get the script.
public sealed partial class BrowserWindow {
    public MailRelay? MailCodes { get; set; }
    // (site host, sender domain) -> the person allows a code of another site; null = the window's own dialog (tests set it)
    public Func<string,string,bool>? MailConfirm { get; set; }
    bool MailConfirmNative(string host,string sender)=>System.Windows.MessageBox.Show(this,
        $"Поле для кода на сайте {host}, а письмо с кодом пришло от {sender}.\n\nЕсли это не один и тот же сервис, это может быть поддельный сайт, который выманивает ваш код.\n\nВставить код от {sender} в поле на {host}?",
        "Код из почты другого сайта",System.Windows.MessageBoxButton.YesNo,System.Windows.MessageBoxImage.Warning,System.Windows.MessageBoxResult.No)==System.Windows.MessageBoxResult.Yes;
    const string MailWorld="coMailCode";
    string MailSettingsFile=>Path.Combine(profile,"mail-codes.json");
    public bool MailCodeOn {
        get {try{return JsonNode.Parse(File.ReadAllText(MailSettingsFile))?["on"]?.GetValue<bool>()!=false;}catch{return true;}}
        set {
            try{Directory.CreateDirectory(profile);File.WriteAllText(MailSettingsFile,new JsonObject{["on"]=value}.ToJsonString());}catch{status.Text="Настройка кодов из почты не сохранена.";return;}
            foreach(var t in Family.SelectMany(w=>w.tabs.Items.Cast<System.Windows.Controls.TabItem>()).ToList())
                if(t.Tag is Page p && p.View.CoreWebView2 is {} c){if(!value)p.Owner.MailOff(p,c);else if(p.MailContexts.Count==0 && p.Ready)p.Owner.MailInject(p);}
        }
    }
    const int MailPollSeconds=5,MailPollTicks=24;

    const string MailScript="""
(()=>{
if(globalThis.__coMail){globalThis.__coMail.enable();return;}
const TOKEN='__CO_MAIL_TOKEN__';
const STRONG=/one-?time|\botp\b|\b2fa\b|\bmfa\b|totp|passcode|verif\w*[\s_-]*code|security[\s_-]*code|auth\w*[\s_-]*code|log-?in[\s_-]*code|sign-?in[\s_-]*code|confirm\w*[\s_-]*code|verificatiecode|inlogcode|beveiligingscode|bevestigingscode|toegangscode|aanmeldcode|bestätigungscode|sicherheitscode|anmeldecode|einmal|code de (?:vérification|sécurité|connexion)|код/i;
const WEAK=/\bcode\b|\bpin\b|\btoken\b/i;
const NOT=/promo|coupon|voucher|discount|korting|gift|zip|postal|post-?code|postcode|captcha|card|\bcc-|cvc|cvv|iban|phone|mobile|\btel\b|country|area|referral|invite/i;
let lastInput=-1e9,inserting=false,off=false,host=null,shadow=null,chip=null,cur=null,req=null,seq=0,pending='',waiting=0,closedFor=new WeakSet(),hideTimer=0;
function deep(){let a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;return a;}
function visible(el){const r=el.getBoundingClientRect();return r.width>4&&r.height>4&&getComputedStyle(el).visibility!=='hidden';}
function hints(el){
  const lab=(el.labels&&el.labels[0]&&el.labels[0].innerText)||'';
  return [el.getAttribute('autocomplete'),el.getAttribute('name'),el.id,el.getAttribute('placeholder'),el.getAttribute('aria-label'),el.getAttribute('title'),el.getAttribute('data-testid'),lab].filter(Boolean).join(' ').slice(0,400);
}
function input(el){
  if(!el||el.tagName!=='INPUT'||el.readOnly||el.disabled)return false;
  const t=(el.getAttribute('type')||'text').toLowerCase();return t==='text'||t==='tel'||t==='number'||t==='';
}
// a row of 4-8 one-character boxes, the field itself first
function boxes(el){
  if(+el.getAttribute('maxlength')!==1)return null;
  let n=el.parentElement;
  for(let i=0;i<4&&n;i++,n=n.parentElement){
    const all=[...n.querySelectorAll('input')].filter(x=>input(x)&&+x.getAttribute('maxlength')===1&&visible(x));
    if(all.length>=4&&all.length<=8&&all.includes(el))return all;
  }
  return null;
}
// only an authenticated page: https and a secure context (every ancestor frame too) - an http page, even of the right
// site, may be a network attacker's
const secure=()=>location.protocol==='https:'&&globalThis.isSecureContext===true;
function otp(el){
  if(off||!secure()||!input(el))return null;
  const b=boxes(el);if(b)return {el:b[0],boxes:b};
  const h=hints(el),ac=(el.getAttribute('autocomplete')||'').toLowerCase(),ml=+el.getAttribute('maxlength')||0;
  if(ac.includes('one-time-code'))return {el,boxes:null};
  if(NOT.test(h)||(ml&&(ml<4||ml>12)))return null;
  if(STRONG.test(h))return {el,boxes:null};
  if(WEAK.test(h)&&(ml>=4||el.getAttribute('inputmode')==='numeric'))return {el,boxes:null};
  return null;
}
function ensure(){
  if(host&&host.isConnected)return;
  host=document.createElement('co-mail-code');shadow=host.attachShadow({mode:'closed'});
  shadow.innerHTML=`<style>:host{all:initial}
  .c{position:fixed;z-index:2147483647;background:#fff;color:#202124;border:1px solid #c6c9ce;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.2);padding:6px 8px;font:13px/1.35 system-ui,'Segoe UI',sans-serif;display:flex;gap:6px;align-items:center;flex-wrap:wrap;max-width:460px}
  .c.warn{border-color:#d93025}.k{font:600 15px/1 ui-monospace,Consolas,monospace;letter-spacing:.08em;user-select:text}.n{color:#5f6368;font-size:12px}
  button{border:1px solid #c6c9ce;background:#fff;border-radius:6px;padding:2px 9px;cursor:pointer;color:#202124;font:inherit}button.go{background:#185abc;border-color:#185abc;color:#fff}button.x{border:0;padding:2px 4px;color:#5f6368}
  [hidden]{display:none!important}</style><div class=c hidden role=status aria-live=polite></div>`;
  chip=shadow.querySelector('.c');
  chip.addEventListener('mousedown',e=>{if(e.target.tagName==='BUTTON')e.preventDefault();});
  chip.addEventListener('click',e=>{const a=e.target.dataset&&e.target.dataset.a;if(!a||!e.isTrusted)return;e.preventDefault();
    if(a==='close'){if(cur)closedFor.add(cur.el);stop();hide();}
    else if(a==='look'&&cur)start(cur,'');
    else if(a.startsWith('show:')&&cur)start(cur,a.slice(5));
    else if(a.startsWith('put:')&&req&&req.codes)insert(req.codes[+a.slice(4)]);});
  document.documentElement.appendChild(host);
}
function el(tag,cls,text,data){const x=document.createElement(tag);if(cls)x.className=cls;if(text!=null)x.textContent=text;if(data)x.dataset.a=data;return x;}
function render(parts,warn){
  ensure();chip.replaceChildren(...parts,el('button','x','✕','close'));chip.classList.toggle('warn',!!warn);chip.hidden=false;place();
}
function hide(){if(chip)chip.hidden=true;}
function place(){
  if(!cur||!cur.el.isConnected){hide();return;}
  if(!chip||chip.hidden)return;
  const last=cur.boxes?cur.boxes[cur.boxes.length-1]:cur.el,a=cur.el.getBoundingClientRect(),b=last.getBoundingClientRect();
  if(a.bottom<0||a.top>innerHeight){chip.style.visibility='hidden';return;}chip.style.visibility='';
  const h=chip.offsetHeight||34;chip.style.left=Math.max(4,Math.min(innerWidth-(chip.offsetWidth||300)-4,a.left))+'px';
  chip.style.top=(Math.max(a.bottom,b.bottom)+6+h<innerHeight?Math.max(a.bottom,b.bottom)+6:Math.max(4,a.top-h-6))+'px';
}
const ago=s=>s<60?s+' с назад':Math.round(s/60)+' мин назад';
const who=c=>(c.name?c.name+' · ':'')+c.domain;
function offer(){render([el('span',null,'✉'),el('button',null,'Код из почты','look')]);}
function start(f,reveal){
  stop();cur=f;const id=++seq;req={id,f,reveal,codes:null};
  pending=JSON.stringify({id,origin:location.origin,secure:secure(),reveal});clearTimeout(waiting);
  waiting=setTimeout(()=>{if(pending){pending='';render([el('span',null,'✉ Браузер не принял запрос.'),el('button',null,'Ещё раз','look')]);}},4000);
  render([el('span','n','✉ Ищу код в почте…')]);
  try{window.open('https://co-mailcode.invalid/'+TOKEN,'_blank');}catch(e){}
}
function stop(){req=null;pending='';clearTimeout(waiting);}
function take(){const p=pending;pending='';clearTimeout(waiting);return p;}
function filled2(f){return f.boxes?f.boxes.every(b=>b.value):!!f.el.value;}
function filled(){return !!cur&&filled2(cur);}
// the window asks whether to look again in 5 s: the chip is open for this request and the field still waits
function want(id){return req&&req.id===id&&cur&&cur.el.isConnected&&chip&&!chip.hidden&&!filled()?'1':'';}
function result(id,r){
  if(!req||req.id!==id)return;
  if(r.off){disable();return;}
  if(r.cancel){stop();hide();return;}
  if(r.error){render([el('span','n','✉ '+r.error),el('button',null,'Ещё раз','look')]);return;}
  if(r.blocked){render([el('span','n','✉ Коды банков, itsme, госсайтов и почты из писем не подставляются.')]);return;}
  const codes=(r.codes||[]);req.codes=codes;
  const i=codes.findIndex(c=>c.code&&c.match);
  if(i>=0){const c=codes[i];render([el('span',null,'✉'),el('span','k',c.code),el('span','n','от '+who(c)+', '+ago(c.age)),el('button','go','Вставить','put:'+i)]);return;}
  // a code of another site arrives only after the person said yes in the window's own dialog (a page can hide or
  // move this chip, never that dialog): it goes straight into the field, it is never shown here
  const j=codes.findIndex(c=>c.code&&!c.match);
  if(j>=0){if(r.approved)insert(codes[j]);else hide();return;}
  if(codes.length){const c=codes[0];
    render([el('span','n','✉ В почте есть код от '+c.domain+(c.verified?' — это не этот сайт.':' — отправитель не подтверждён.')),el('button',null,'Показать…','show:'+c.domain)],true);return;}
  render([el('span','n','✉ Жду письмо с кодом… (почта проверена '+new Date().toLocaleTimeString()+(r.withheld?'; письма банков и госорганов не показываю':'')+')')]);
}
const settle=()=>new Promise(r=>setTimeout(r,40));
async function put1(x,text){
  x.focus();await settle();
  if(x.select)x.select();
  if(!document.execCommand('insertText',false,text)||x.value!==text){
    const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(x,text);
    x.dispatchEvent(new Event('input',{bubbles:true}));x.dispatchEvent(new Event('change',{bubbles:true}));
  }
}
async function insert(c){
  if(!c||!c.code||!cur)return;const f=cur,code=c.code;stop();hide();inserting=true;
  try{
    if(f.boxes&&code.length===f.boxes.length){for(let k=0;k<code.length;k++)await put1(f.boxes[k],code[k]);}
    else await put1(f.el,code);
  }catch(e){}finally{inserting=false;}
}
function disable(){off=true;stop();if(host)host.remove();host=null;}
function enable(){off=false;}
addEventListener('focusin',e=>{
  const path=e.composedPath();if(inserting||(host&&path.includes(host)))return;
  const f=otp(path[0]);clearTimeout(hideTimer);
  if(!f){if(!req)hide();return;}
  if(cur&&cur.el===f.el&&chip&&!chip.hidden)return;
  cur=f;if(closedFor.has(f.el)||filled()){hide();return;}
  // the person's own click or key: look at once; a field the page focused by itself waits for a click on the chip
  if(performance.now()-lastInput<1000)start(f,'');else offer();
},true);
// the person's own pointer or key just before the focus (navigator.userActivation stays on for seconds after any click)
// a click past the chip and its field closes the chip (and its waiting)
addEventListener('pointerdown',e=>{if(!e.isTrusted)return;lastInput=performance.now();const p=e.composedPath();
  // a click into the field that already has the focus (no focusin) opens the chip again, also after ✕
  const g=otp(p[0]);if(g&&deep()===g.el&&(!chip||chip.hidden)){closedFor.delete(g.el);if(!filled2(g))setTimeout(()=>start(g,''),0);return;}
  if(chip&&!chip.hidden&&!(host&&p.includes(host))&&!(cur&&(p.includes(cur.el)||(cur.boxes&&cur.boxes.some(b=>p.includes(b)))))){stop();hide();}},true);addEventListener('keydown',e=>{if(e.isTrusted)lastInput=performance.now();},true);
addEventListener('input',e=>{if(cur&&filled()&&!(req&&req.codes===null)){stop();hide();}},true);
addEventListener('scroll',()=>place(),true);addEventListener('resize',()=>place());
globalThis.__coMail={result,take,want,disable,enable};
})();
""";

    static readonly string mailToken=Guid.NewGuid().ToString("N");
    bool? MailSignal(string uri)=>uri.StartsWith("https://co-mailcode.invalid/",StringComparison.OrdinalIgnoreCase)?uri=="https://co-mailcode.invalid/"+mailToken:null;
    bool MailAllowed(Page page,CoreWebView2 c)=>!closed && MailCodes is not null && !page.AgentOpened && !agentPages.Values.Contains(page) && page.View.CoreWebView2==c && MailCodeOn;

    async void MailInject(Page page) {
        try {
            if(page.View.CoreWebView2 is not {} c || !MailAllowed(page,c) || !c.Source.StartsWith("https://",StringComparison.OrdinalIgnoreCase))return;
            var generation=page.Generation;var pass=++page.MailRuns;
            bool Fresh()=>pass==page.MailRuns && page.Generation==generation && MailAllowed(page,c);
            using var tree=JsonDocument.Parse(await c.CallDevToolsProtocolMethodAsync("Page.getFrameTree","{}"));
            var frames=new List<string>();
            void Walk(JsonElement node,int depth){if(frames.Count>=20)return;frames.Add(node.GetProperty("frame").GetProperty("id").GetString()!);if(depth<3 && node.TryGetProperty("childFrames",out var kids))foreach(var k in kids.EnumerateArray())Walk(k,depth+1);}
            Walk(tree.RootElement.GetProperty("frameTree"),0);
            var source=MailScript.Trim().Replace("__CO_MAIL_TOKEN__",mailToken);
            var contexts=new List<int>();
            foreach(var frame in frames) {
                if(!Fresh())break;
                try {
                    using var world=JsonDocument.Parse(await c.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld",JsonSerializer.Serialize(new{frameId=frame,worldName=MailWorld})));
                    var context=world.RootElement.GetProperty("executionContextId").GetInt32();
                    using var run=JsonDocument.Parse(await c.CallDevToolsProtocolMethodAsync("Runtime.evaluate",JsonSerializer.Serialize(new{expression=source,contextId=context})));
                    if(!run.RootElement.TryGetProperty("exceptionDetails",out _))contexts.Add(context);
                } catch {}
            }
            if(!Fresh()){if(!MailCodeOn)foreach(var context in contexts)_=Evaluate(c,context,"globalThis.__coMail&&__coMail.disable(),''");return;}
            page.MailContexts.Clear();page.MailContexts.AddRange(contexts);
        } catch {}
    }
    void MailOff(Page page,CoreWebView2 c) {
        page.MailRuns++;page.MailLoop?.Cancel();var contexts=page.MailContexts.ToList();page.MailContexts.Clear();
        foreach(var context in contexts)_=Evaluate(c,context,"globalThis.__coMail&&__coMail.disable(),''");
    }
    async void MailPull(Page page,CoreWebView2 c) {
        foreach(var context in page.MailContexts.ToList()) {
            var request=await Evaluate(c,context,"globalThis.__coMail?__coMail.take():''");
            if(request.Length>0){await MailRun(page,c,context,request);return;}
        }
    }

    static readonly Regex MailHost=new("^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$");
    public static string MailError(string code)=>code switch {
        "not_paired"=>"почта не подключена к домашнему серверу (✉ в CO).",
        "offline"=>"домашний сервер с почтой сейчас не отвечает.",
        "page_action_not_enabled" or "unknown action"=>"домашний сервер ещё не обновлён для кодов из почты.",
        "no_mail_access"=>"нет доступа на чтение Gmail — переподключите Google на странице Accounts.",
        "rate_limited"=>"слишком много запросов, подождите пару минут.",
        "mail_busy"=>"Gmail сейчас занят, попробуйте ещё раз.",
        "busy"=>"канал к домашнему серверу занят, попробуйте ещё раз.",
        _=>"почта недоступна ("+code+")."
    };

    // One lookup, then again every 5 s while the field waits (at most 2 minutes); a new request of the page stops the old loop.
    async Task MailRun(Page page,CoreWebView2 c,int context,string message) {
        long id;string host,reveal;
        try {
            if(message.Length>2000)return;
            using var m=JsonDocument.Parse(message);var r=m.RootElement;
            id=r.GetProperty("id").GetInt64();
            // the frame of the field, as its isolated world saw it: https in a secure context only
            var origin=r.GetProperty("origin").GetString()??"";
            host=r.GetProperty("secure").GetBoolean() && Uri.TryCreate(origin,UriKind.Absolute,out var o) && o.Scheme==Uri.UriSchemeHttps && o.IsDefaultPort?o.IdnHost.ToLowerInvariant():"";
            reveal=(r.GetProperty("reveal").GetString()??"").ToLowerInvariant();
        } catch {return;}
        if(!MailAllowed(page,c)){await MailAnswer(c,context,id,new JsonObject{["off"]=true});return;}
        if(!MailHost.IsMatch(host) || (reveal.Length>0 && !MailHost.IsMatch(reveal))){await MailAnswer(c,context,id,new JsonObject{["error"]="коды из почты работают только на защищённых сайтах (https)."});return;}
        // a code of another site: the window's own dialog, never the page's chip, decides (clickjacking)
        if(reveal.Length>0 && !(MailConfirm??MailConfirmNative)(host,reveal)){await MailAnswer(c,context,id,new JsonObject{["cancel"]=true});return;}
        if(!MailAllowed(page,c))return;
        page.MailLoop?.Cancel();var loop=new CancellationTokenSource(TimeSpan.FromMinutes(3));page.MailLoop=loop;
        var generation=page.Generation;
        try {
            for(int tick=0;tick<MailPollTicks;tick++) {
                if(tick>0) {
                    await Task.Delay(TimeSpan.FromSeconds(MailPollSeconds),loop.Token);
                    if(!MailAllowed(page,c) || page.Generation!=generation || await Evaluate(c,context,$"globalThis.__coMail?__coMail.want({id}):''")!="1")return;
                }
                JsonObject answer;bool done;
                try {
                    var args=new JsonObject{["site"]=host};if(reveal.Length>0)args["reveal"]=reveal;
                    var got=await MailCodes!.CallAsync("codes",args,loop.Token) as JsonObject??new JsonObject();
                    var codes=got["codes"] as JsonArray??new JsonArray();
                    answer=new JsonObject{["codes"]=codes.DeepClone(),["blocked"]=got["blocked"]?.GetValue<bool>()==true,["withheld"]=(int?)got["withheld"]??0,["approved"]=reveal.Length>0};
                    done=answer["blocked"]!.GetValue<bool>() || reveal.Length>0 || codes.Any(x=>x?["code"] is not null);
                } catch(MailRelay.RelayError e) {answer=new JsonObject{["error"]=MailError(e.Code)};done=true;}
                catch(OperationCanceledException) {return;}
                catch {answer=new JsonObject{["error"]="нет связи с CO (войдите в CO Desktop)."};done=true;}
                if(!MailAllowed(page,c) || page.Generation!=generation || loop.IsCancellationRequested)return;
                await MailAnswer(c,context,id,answer);
                if(done)return;
            }
        } catch(OperationCanceledException) {}
        finally {if(page.MailLoop==loop)page.MailLoop=null;loop.Dispose();}
    }
    static Task MailAnswer(CoreWebView2 c,int context,long id,JsonObject answer)=>Evaluate(c,context,$"globalThis.__coMail&&__coMail.result({id},{answer.ToJsonString()}),''");
}
