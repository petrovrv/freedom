// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
namespace CO.Module.Web;

// AI polish (0.7.0): in personal tabs a text field the person types into gets a small ✨ button (also Ctrl+Shift+Space and
// the context menu). It sends the field's text, its label, the page title and language and the visible text around the
// field to the module's server op (PolishModel), which corrects and smooths it and translates it when the context clearly
// expects another language. The result is shown under the field and replaces the text only when the person presses
// «Заменить» (or Enter); the replacement goes through insertText, so Ctrl+Z undoes it and editors see a normal input.
// The script lives in an isolated world of every frame (the page cannot see or call it), put there after each load; the
// window keeps the worlds' context ids. CDP Runtime is never enabled in a personal tab (sites detect it as automation), so
// a click on ✨ or the hotkey signals the window by a window.open of https://co-polish.invalid/<token of this window>,
// which the window swallows before taking the request from the world itself. A page does not know the token.
// Password, card, one-time-code fields, code editors, private and agent tabs are left alone.
public sealed partial class BrowserWindow {
    // {text, host, title, field, context, lang, ui, mode, keep} -> {text, action, from, to, note} | {error}; null = no AI.
    public Func<JsonObject,CancellationToken,Task<JsonNode?>>? PolishModel { get; set; }
    const string PolishWorld="coPolish";
    public const int PolishMaxText=8000;
    string PolishSettingsFile=>Path.Combine(profile,"polish-ai.json");
    public bool PolishOn {
        get {try{return JsonNode.Parse(File.ReadAllText(PolishSettingsFile))?["on"]?.GetValue<bool>()!=false;}catch{return true;}}
        set {
            try{Directory.CreateDirectory(profile);File.WriteAllText(PolishSettingsFile,new JsonObject{["on"]=value}.ToJsonString());}catch{status.Text="Настройка AI polish не сохранена.";return;}
            foreach(var t in tabs.Items.Cast<System.Windows.Controls.TabItem>().ToList())
                if(t.Tag is Page p && p.View.CoreWebView2 is {} c){if(!value)PolishOff(p,c);else if(p.PolishContexts.Count==0 && p.Ready)PolishInject(p);}
        }
    }

    const string PolishScript="""
(()=>{
if(globalThis.__coPolish){globalThis.__coPolish.enable();return;}
const BAD=/pass|otp|one-?time|\bcc-|card|cvc|cvv|iban|\bpin\b|captcha|secret|token/i;
const MAX=8000,TOKEN='__CO_POLISH_TOKEN__';let host=null,shadow=null,btn=null,pop=null,cur=null,req=null,seq=0,hideTimer=0,off=false,pending='',waiting=0,applying=false;
function deep(){let a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;return a;}
function field(el){
  if(!el||el.nodeType!==1||off)return null;
  if(el.tagName==='TEXTAREA'){if(el.readOnly||el.disabled)return null;}
  else if(el.tagName==='INPUT'){const t=(el.getAttribute('type')||'text').toLowerCase();if(!(t==='text'||t==='search')||el.readOnly||el.disabled)return null;}
  else if(el.isContentEditable){while(el.parentElement&&el.parentElement.isContentEditable)el=el.parentElement;}
  else return null;
  if(el.closest('.monaco-editor,.CodeMirror,.cm-editor,.ace_editor,[data-co-nopolish]'))return null;
  if(BAD.test([el.getAttribute('autocomplete'),el.getAttribute('name'),el.id,el.getAttribute('inputmode')==='numeric'?'pin':''].join(' ')))return null;
  return el;
}
const plain=el=>el.tagName==='INPUT'||el.tagName==='TEXTAREA';
function grab(el){
  if(plain(el)){const v=el.value,s=el.selectionStart,e=el.selectionEnd,sel=s!=null&&e>s;return{all:v,text:sel?v.slice(s,e):v,range:sel?[s,e]:null};}
  const v=el.innerText,sl=getSelection();
  if(sl.rangeCount&&!sl.isCollapsed&&el.contains(sl.anchorNode)&&el.contains(sl.focusNode))return{all:v,text:sl.toString(),range:sl.getRangeAt(0).cloneRange()};
  return{all:v,text:v,range:null};
}
function label(el){
  const l=el.getAttribute('aria-label')||(el.labels&&el.labels[0]&&el.labels[0].innerText)||el.getAttribute('placeholder')||el.getAttribute('aria-placeholder')||el.getAttribute('data-placeholder')||el.getAttribute('title')||el.getAttribute('name')||'';
  return (el.tagName==='INPUT'&&el.type==='search'?'[search] ':'')+l.trim().slice(0,250);
}
function clip(s,n,tail){if(s.length<=n)return s;s=tail?s.slice(s.length-n):s.slice(0,n);return s.replace(tail?/^[\uDC00-\uDFFF]/:/[\uD800-\uDBFF]$/,'');}
function around(el,own){
  let n=el,txt='';
  for(let i=0;i<14&&n.parentElement;i++){n=n.parentElement;if(n===document.body||n===document.documentElement)break;txt=n.innerText||'';if(txt.length>=1500)break;}
  if(txt.length<200&&document.body)txt=document.body.innerText||'';
  const at=own.trim()?txt.lastIndexOf(own.trim().slice(0,200)):-1;
  if(at>=0)txt=txt.slice(0,at)+' [the text being edited] ';
  return clip(txt,5000,true);
}
function ensure(){
  if(host&&host.isConnected)return;
  host=document.createElement('co-polish');host.style.cssText='all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647';
  shadow=host.attachShadow({mode:'closed'});
  shadow.innerHTML=`<style>
  :host{all:initial}*{box-sizing:border-box;font:13px/1.4 "Segoe UI",system-ui,sans-serif}
  .b{position:fixed;width:24px;height:24px;border-radius:12px;border:1px solid #c6c9ce;background:#fff;color:#202124;cursor:pointer;padding:0;font-size:13px;line-height:22px;text-align:center;opacity:.6;box-shadow:0 1px 3px rgba(0,0,0,.18)}
  .b:hover,.b.busy{opacity:1}.b.busy{animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
  .p{position:fixed;background:#fff;color:#202124;border:1px solid #c6c9ce;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.2);padding:10px;max-width:560px}
  .n{color:#5f6368;font-size:12px;margin-bottom:6px}.t{white-space:pre-wrap;max-height:240px;overflow:auto;user-select:text;padding:6px;background:#f6f8fa;border-radius:6px}
  .r{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}.r button{border:1px solid #c6c9ce;background:#fff;border-radius:6px;padding:3px 10px;cursor:pointer;color:#202124}
  .r button.go{background:#185abc;border-color:#185abc;color:#fff}[hidden]{display:none!important}
  </style><button class=b title="AI polish — исправить и пригладить (Ctrl+Shift+Space)" aria-label="AI polish">✨</button>
  <div class=p hidden role=dialog aria-label="AI polish"><div class=n></div><div class=t></div><div class=r>
  <button class=go data-a=apply title="Enter">Заменить</button><button data-a=fix>Только ошибки</button><button data-a=keep>Без перевода</button><button data-a=copy>Копировать</button><button data-a=close title="Esc">✕</button></div></div>`;
  btn=shadow.querySelector('.b');pop=shadow.querySelector('.p');
  btn.addEventListener('mousedown',e=>e.preventDefault());btn.addEventListener('click',e=>{e.preventDefault();if(e.isTrusted)start('polish',false,cur);});
  pop.addEventListener('mousedown',e=>{if(e.target.tagName==='BUTTON')e.preventDefault();});
  // the proposal holds the focus while it is open (Enter presses «Заменить», Esc closes): the page's own Enter
  // handlers never see a key meant for it, so a chat does not send the original text meanwhile
  const act=a=>{if(a==='apply')apply();else if(a==='close')closePop();else if(a==='copy'&&req&&req.result)navigator.clipboard.writeText(req.result.text).catch(()=>{});
    else if(a==='fix'&&req)start('fix',req.keep,req.el);else if(a==='keep'&&req)start(req.mode,true,req.el);};
  pop.addEventListener('keydown',e=>{if(!e.isTrusted)return;
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closePop();}
    else if(e.key==='Enter'){e.preventDefault();e.stopPropagation();const b=shadow.activeElement;if(b&&b.dataset&&b.dataset.a)act(b.dataset.a);}});
  pop.addEventListener('click',e=>{const a=e.target.dataset&&e.target.dataset.a;if(!a||!e.isTrusted)return;e.preventDefault();act(a);});
  document.documentElement.appendChild(host);
}
function place(){
  if(!cur||!cur.isConnected){hideBtn();return;}
  const r=cur.getBoundingClientRect();
  if(r.width<40||r.height<14||r.bottom<0||r.top>innerHeight){btn&&(btn.hidden=true);return;}
  ensure();btn.hidden=!(req&&req.busy)&&!open()&&(field(deep())!==cur||!grab(cur).all.trim());
  const top=r.height<40?r.top+(r.height-24)/2:r.bottom-28;
  btn.style.left=Math.min(innerWidth-28,r.right-(cur.tagName==='TEXTAREA'?40:28))+'px';btn.style.top=Math.max(2,Math.min(innerHeight-26,top))+'px';
  if(pop&&!pop.hidden){const w=Math.max(300,Math.min(560,r.width));pop.style.width=w+'px';pop.style.left=Math.max(4,Math.min(innerWidth-w-4,r.left))+'px';
    const h=pop.offsetHeight||160;pop.style.top=(r.bottom+6+h<innerHeight?r.bottom+6:Math.max(4,r.top-h-6))+'px';}
}
function hideBtn(){if(btn&&!(req&&req.busy)&&(!pop||pop.hidden))btn.hidden=true;}
// refocus: back to the field (✕, Esc); false when the person went to another element themselves
function closePop(refocus=true){const was=open();if(pop)pop.hidden=true;if(req&&!req.busy)req=null;if(was&&refocus&&cur)cur.focus();place();}
function show(note,text,actions,focus=true){
  ensure();pop.hidden=false;shadow.querySelector('.n').textContent=note;const t=shadow.querySelector('.t');t.textContent=text||'';t.hidden=!text;
  for(const b of pop.querySelectorAll('.r button'))b.hidden=!actions.includes(b.dataset.a);place();
  const first=[...pop.querySelectorAll('.r button')].find(b=>!b.hidden);if(first&&focus)first.focus();
}
// the request as JSON for the window, '' when the focused element is not a field to polish
function begin(mode,keep,el){
  el=field(el||deep());if(!el)return '';
  const g=grab(el);if(!g.text.trim())return '';
  cur=el;
  if(g.text.length>MAX){show('Слишком длинный текст для AI polish (больше '+MAX+' знаков).','',['close']);return '';}
  const id=++seq;req={id,el,all:g.all,range:g.range,mode,keep,busy:true};
  ensure();btn.classList.add('busy');if(pop)pop.hidden=true;place();
  return JSON.stringify({id,text:g.text,field:label(el),context:around(el,g.text),title:clip(document.title||'',300),lang:(document.documentElement.lang||'').slice(0,35),mode,keep});
}
function start(mode,keep,el){
  const target=field(el||deep());if(!target)return false;
  const p=begin(mode,keep,target);if(!p)return true;
  pending=p;clearTimeout(waiting);
  // the window takes the request at once; a signal that never arrived (no user gesture, blocked) is reported
  waiting=setTimeout(()=>{if(pending===p){pending='';fail('AI polish: браузер не принял запрос. Нажмите ✨ ещё раз.');}},4000);
  try{window.open('https://co-polish.invalid/'+TOKEN,'_blank');}catch(e){}
  return true;
}
function fail(msg){if(req)req.busy=false;btn&&btn.classList.remove('busy');show(msg,'',['close']);}
function take(){const p=pending;pending='';clearTimeout(waiting);return p;}
function disable(){off=true;req=null;pending='';if(host)host.remove();host=null;}
function enable(){off=false;}
function result(id,r){
  if(!req||req.id!==id)return;req.busy=false;btn&&btn.classList.remove('busy');
  if(r.off){disable();return;}
  if(r.error){show(r.error,'',['close'],document.hasFocus()&&field(deep())===req.el);return;}
  req.result=r;
  // the focus is still in the requested field of this document (a parent page or another frame does not count)
  const here=document.hasFocus()&&(field(deep())===req.el||(host&&deep()===host));
  const what=r.action==='translated'?'Переведено'+(r.from&&r.to?' ('+r.from+' → '+r.to+')':''):r.action==='unchanged'?'Ошибок нет, текст не изменён':r.action==='fixed'?'Исправлены ошибки':'Исправлено и приглажено';
  show(what+(r.note?' — '+r.note:''),r.text,r.action==='unchanged'?['close']:['apply','copy','close'].concat(req.mode==='polish'?['fix']:[],r.action==='translated'&&!req.keep?['keep']:[]),here);
}
function apply(){
  if(!req||!req.result)return;const el=req.el,text=req.result.text;
  if(!el.isConnected){show('Поле исчезло со страницы. Текст можно скопировать.',text,['copy','close']);return;}
  if(grab(el).all!==req.all){show('Текст в поле изменился. Нажмите ✨ ещё раз или скопируйте вариант.',text,['copy','close']);return;}
  el.focus();
  if(plain(el)){if(req.range)el.setSelectionRange(req.range[0],req.range[1]);else el.select();}
  else{const s=getSelection();s.removeAllRanges();if(req.range)s.addRange(req.range);else{const r=document.createRange();r.selectNodeContents(el);s.addRange(r);}}
  let ok=false;applying=true;try{ok=document.execCommand('insertText',false,text);}catch(e){}finally{applying=false;}
  if(plain(el)&&(!ok||!el.value.includes(text))){
    const v=req.range?req.all.slice(0,req.range[0])+text+req.all.slice(req.range[1]):text;
    Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,v);
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertReplacementText',data:text}));
  }
  req=null;pop.hidden=true;place();
}
function open(){return !!(pop&&!pop.hidden);}
// only the person's own key press: a page dispatching the keys itself gets nothing
addEventListener('keydown',e=>{if(e.isTrusted&&e.ctrlKey&&e.shiftKey&&!e.altKey&&e.code==='Space'&&start('polish',false,null)){e.preventDefault();e.stopImmediatePropagation();}},true);
addEventListener('focusin',e=>{
  const path=e.composedPath();if(host&&path.includes(host))return;
  if(open()&&!(req&&path.includes(req.el)))closePop(false);
  const el=field(path[0]);if(!el)return;clearTimeout(hideTimer);cur=el;place();
},true);
addEventListener('focusout',()=>{hideTimer=setTimeout(()=>{if(!field(deep())&&!open())hideBtn();},200);},true);
// typing on while a proposal is open means the person ignores it: it closes, and Enter is the page's again
addEventListener('input',e=>{if(!cur||!e.composedPath().includes(cur))return;if(open()&&req&&!req.busy&&!applying){pop.hidden=true;req=null;}place();},true);
addEventListener('scroll',()=>{if(cur)place();},true);addEventListener('resize',()=>{if(cur)place();});
// WTF (0.8.0): the selection of this document with the text around it, for the window's menu item
function selctx(){
  const s=getSelection();if(!s||!s.rangeCount||s.isCollapsed)return '';
  const t=s.toString();let n=s.getRangeAt(0).commonAncestorContainer;if(n&&n.nodeType!==1)n=n.parentElement;
  let txt='';for(let i=0;i<10&&n;i++){txt=n.innerText||'';if(txt.length>=1500||n===document.body)break;n=n.parentElement;}
  const at=Math.max(0,txt.indexOf(t.trim().slice(0,100)));
  return JSON.stringify({sel:t.slice(0,2000),context:clip(txt.slice(Math.max(0,at-2000)),4000,false),lang:(document.documentElement.lang||'').slice(0,35)});
}
globalThis.__coPolish={result,take,disable,enable,selctx,begin:()=>begin('polish',false,null)};
})();
""";

    readonly string polishToken=Guid.NewGuid().ToString("N");
    // null: not a polish signal; true: this window's signal; false: a page imitating one (swallowed, ignored)
    bool? PolishSignal(string uri)=>uri.StartsWith("https://co-polish.invalid/",StringComparison.OrdinalIgnoreCase)?uri=="https://co-polish.invalid/"+polishToken:null;

    // After each load: one isolated world per frame (the main frame and its in-process child frames) runs the script.
    async void PolishInject(Page page) {
        try {
            if(page.View.CoreWebView2 is not {} c || !PolishAllowed(page,c) || !c.Source.StartsWith("http",StringComparison.OrdinalIgnoreCase))return;
            var generation=page.Generation;var pass=++page.PolishRuns;
            bool Fresh()=>pass==page.PolishRuns && page.Generation==generation && PolishAllowed(page,c);
            using var tree=JsonDocument.Parse(await c.CallDevToolsProtocolMethodAsync("Page.getFrameTree","{}"));
            var frames=new List<string>();
            void Walk(JsonElement node,int depth){if(frames.Count>=20)return;frames.Add(node.GetProperty("frame").GetProperty("id").GetString()!);if(depth<3 && node.TryGetProperty("childFrames",out var kids))foreach(var k in kids.EnumerateArray())Walk(k,depth+1);}
            Walk(tree.RootElement.GetProperty("frameTree"),0);
            var source=PolishScript.Trim().Replace("__CO_POLISH_TOKEN__",polishToken);
            var contexts=new List<int>();
            foreach(var frame in frames) {
                if(!Fresh())break;
                try {
                    using var world=JsonDocument.Parse(await c.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld",JsonSerializer.Serialize(new{frameId=frame,worldName=PolishWorld})));
                    var context=world.RootElement.GetProperty("executionContextId").GetInt32();
                    using var run=JsonDocument.Parse(await c.CallDevToolsProtocolMethodAsync("Runtime.evaluate",JsonSerializer.Serialize(new{expression=source,contextId=context})));
                    if(!run.RootElement.TryGetProperty("exceptionDetails",out _))contexts.Add(context);
                } catch {}
            }
            // switched off (or superseded) meanwhile: what this pass switched on goes off again
            if(!Fresh()){if(!PolishOn)foreach(var context in contexts)_=Evaluate(c,context,"globalThis.__coPolish&&__coPolish.disable(),''");return;}
            page.PolishContexts.Clear();page.PolishContexts.AddRange(contexts);
        } catch {}
    }
    // an iframe inserted or navigated after the load (an editor, a comment box) gets its world as well
    // many frames at once (ads, widgets) give one pass, not one each
    void PolishFrame(Page page,CoreWebView2Frame frame) {
        frame.NavigationCompleted+=(_,e)=>{if(e.IsSuccess)PolishSoon(page);};
        PolishSoon(page);
    }
    async void PolishSoon(Page page) {
        if(page.PolishSoon)return;page.PolishSoon=true;
        try{await Task.Delay(600);}finally{page.PolishSoon=false;}
        if(page.Ready && !closed)PolishInject(page);
    }
    void PolishOff(Page page,CoreWebView2 c) {
        page.PolishRuns++;var contexts=page.PolishContexts.ToList();page.PolishContexts.Clear();
        foreach(var context in contexts)_=Evaluate(c,context,"globalThis.__coPolish&&__coPolish.disable(),''");
    }
    static async Task<string> Evaluate(CoreWebView2 c,int context,string expression) {
        try {
            using var r=JsonDocument.Parse(await c.CallDevToolsProtocolMethodAsync("Runtime.evaluate",JsonSerializer.Serialize(new{expression,contextId=context,returnByValue=true})));
            return r.RootElement.GetProperty("result").TryGetProperty("value",out var v) && v.ValueKind==JsonValueKind.String?v.GetString()!:"";
        } catch {return "";}
    }
    bool PolishAllowed(Page page,CoreWebView2 c)=>!closed && !page.Private && !page.AgentOpened && !agentPages.Values.Contains(page) && page.View.CoreWebView2==c && PolishOn;

    // ✨ or the hotkey in some frame of the page: the world that holds a request gives it
    async void PolishPull(Page page,CoreWebView2 c) {
        foreach(var context in page.PolishContexts.ToList()) {
            var request=await Evaluate(c,context,"globalThis.__coPolish?__coPolish.take():''");
            if(request.Length>0){await PolishRun(page,c,context,request);return;}
        }
    }
    void OnPolishMenu(Page page,CoreWebView2 c,CoreWebView2ContextMenuRequestedEventArgs e) {
        if(!e.ContextMenuTarget.IsEditable || !PolishAllowed(page,c) || page.PolishContexts.Count==0)return;
        var item=c.Environment.CreateContextMenuItem("✨ AI polish (Ctrl+Shift+Space)",null,CoreWebView2ContextMenuItemKind.Command);
        item.CustomItemSelected+=async(_,_)=>{
            foreach(var context in page.PolishContexts.ToList()) {
                var request=await Evaluate(c,context,"globalThis.__coPolish?__coPolish.begin():''");
                if(request.Length>0){await PolishRun(page,c,context,request);return;}
            }
            status.Text="AI polish: в этом поле нечего исправлять (или это поле пароля, карты или кода).";
        };
        e.MenuItems.Insert(0,item);e.MenuItems.Insert(1,c.Environment.CreateContextMenuItem("",null,CoreWebView2ContextMenuItemKind.Separator));
    }

    static string Clip(string? s,int max) {
        s??="";if(s.Length<=max)return s;s=s[..max];
        return s.Length>0 && char.IsHighSurrogate(s[^1])?s[..^1]:s;
    }
    public static string PolishLang(string? lang)=>lang is not null && Regex.IsMatch(lang,"^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8}){0,3}$")?lang:"";

    async Task PolishRun(Page page,CoreWebView2 c,int context,string message) {
        long id;JsonObject request;
        try {
            if(message.Length>40_000)return;
            using var m=JsonDocument.Parse(message);var r=m.RootElement;
            id=r.GetProperty("id").GetInt64();
            string S(string name)=>r.TryGetProperty(name,out var v) && v.ValueKind==JsonValueKind.String?v.GetString()!:"";
            var text=S("text");
            var host=CookieHost(c.Source);
            request=new JsonObject{["text"]=text,["host"]=host,["title"]=Clip(S("title"),300),["field"]=Clip(S("field"),300),["context"]=Clip(S("context"),6000),
                ["lang"]=PolishLang(S("lang")),["ui"]="ru",["mode"]=S("mode")=="fix"?"fix":"polish",["keep"]=r.TryGetProperty("keep",out var k) && k.ValueKind==JsonValueKind.True};
            if(text.Trim().Length==0 || text.Length>PolishMaxText){await PolishAnswer(c,context,id,new JsonObject{["error"]="Пустой или слишком длинный текст."});return;}
            if(host.Length==0 || !c.Source.StartsWith("http",StringComparison.OrdinalIgnoreCase)){await PolishAnswer(c,context,id,new JsonObject{["error"]="AI polish работает только на сайтах."});return;}
        } catch {return;}
        if(!PolishAllowed(page,c)){await PolishAnswer(c,context,id,new JsonObject{["off"]=true});return;}
        if(PolishModel is not {} model){await PolishAnswer(c,context,id,new JsonObject{["error"]="ИИ недоступен: браузер не связан с CO (войдите в CO Desktop)."});return;}
        status.Text="✨ AI polish: думаю…";
        JsonObject answer;
        try {
            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var got=await model(request,timeout.Token);
            if(got?["error"] is {} error)answer=new JsonObject{["error"]=(string?)error switch{"daily_limit"=>"Дневной лимит AI polish исчерпан.","model_failed"=>"ИИ не ответил. Попробуйте ещё раз.",var x=>"ИИ недоступен ("+x+")."}};
            else if(got?["text"] is JsonValue t && t.TryGetValue<string>(out var text) && text.Length>0)
                answer=new JsonObject{["text"]=text,["action"]=(string?)got["action"]??"polished",["from"]=(string?)got["from"]??"",["to"]=(string?)got["to"]??"",["note"]=Clip((string?)got["note"],120)};
            else answer=new JsonObject{["error"]="ИИ не ответил. Попробуйте ещё раз."};
        } catch {answer=new JsonObject{["error"]="ИИ недоступен. Попробуйте ещё раз."};}
        // a page that went to another document has lost its world, and the answer lands nowhere
        if(!PolishAllowed(page,c))return;
        status.Text=answer["error"] is null?"✨ AI polish: вариант показан под полем — Заменить (Enter) или Esc.":"AI polish: "+answer["error"];
        await PolishAnswer(c,context,id,answer);
    }
    static Task PolishAnswer(CoreWebView2 c,int context,long id,JsonObject answer)=>Evaluate(c,context,$"globalThis.__coPolish&&__coPolish.result({id},{answer.ToJsonString()}),''");
}
