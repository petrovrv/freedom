// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
namespace CO.Module.Web;

// Selected text (0.8.0): the context menu of a selection gets «🔍 Google: …» (a new tab with the search; in a private tab
// a private one), «🗺 Google Maps: …» when the selection looks like an address or coordinates, and «⁉ WTF» in personal
// tabs: the selection, the page title and language and the text around it (taken by the AI polish world of the frame, when
// there is one) go to the module's server op web_wtf, and a short explanation shows in a callout next to the selection.
// «💬 Обсудить в чате» hands the selection, the page and the explanation to the share dialog of the CO window (the person
// picks the project and chat; nothing is sent by itself). The callout is a WPF popup: the page can neither see nor press it.
// Agent tabs get none of these items.
public sealed partial class BrowserWindow {
    // {text, host, title, context, lang, ui} -> {title, text} | {error}; null = no AI.
    public Func<JsonObject,CancellationToken,Task<JsonNode?>>? WtfModel { get; set; }
    // (title, text, url) -> the CO window's share dialog (true once stored; false: CO is not shown there now or storing
    // failed); null without CO Desktop.
    public Func<string,string,string,Task<bool>>? ShareToChat { get; set; }
    public const int WtfMaxText=2000;
    Popup? wtfPopup;Page? wtfPage;CancellationTokenSource? wtfCancel;long wtfSeq;

    public static string SelectionQuery(string? s)=>Clip(Regex.Replace(s??"",@"\s+"," ").Trim(),500);
    public static string SearchUrl(string query)=>"https://www.google.com/search?q="+Uri.EscapeDataString(query);
    public static string MapsUrl(string query)=>"https://www.google.com/maps/search/?api=1&query="+Uri.EscapeDataString(query);

    // A street word with a house number, a postcode with a place name, or coordinates. A false hit costs one extra menu item.
    static readonly Regex AddressStreet=new(@"(?i)(\p{L}(straat|laan|weg|steenweg|plein|kaai|dreef|lei|dijk|gracht|singel|markt|stra(ss|ß)e|platz|gasse|allee)\b|\b(rue|avenue|av|boulevard|bd|chauss[ée]e|place|quai|all[ée]e|impasse|street|st|road|rd|lane|ln|drive|square|viale|piazza|calle|plaza|rua|carrer|улица|ул|проспект|пр-т|просп|переулок|пер|площадь|пл|шоссе|набережная|наб|бульвар|вулиця|вул|провулок)\b\.?)");
    static readonly Regex AddressPostcode=new(@"(\b\d{4}\s?[A-Z]{2}\b|\b[1-9]\d{3,4}\s+\p{Lu}\p{Ll}{2,}|\b[A-Z]{1,2}\d[A-Z\d]?\s\d[A-Z]{2}\b)");
    static readonly Regex AddressCoordinates=new(@"^-?\d{1,2}\.\d{3,}\s*[,;]\s*-?\d{1,3}\.\d{3,}$");
    public static bool LooksLikeAddress(string? text) {
        text=(text??"").Trim();
        if(text.Length<5 || text.Length>200 || text.Split('\n').Length>5)return false;
        var flat=Regex.Replace(text,@"\s+"," ");
        if(AddressCoordinates.IsMatch(flat))return true;
        if(flat.Split(' ').Length>20 || !Regex.IsMatch(flat,@"\p{L}{2}"))return false;
        return (AddressStreet.IsMatch(flat) && Regex.IsMatch(flat,@"\b\d{1,5}[a-zA-Z]?\b")) || AddressPostcode.IsMatch(flat);
    }
    // a menu label: short, one line, '&' is not a mnemonic
    static string MenuQuote(string s)=>(s.Length>32?Clip(s,31).TrimEnd()+"…":s).Replace("&","&&");

    [StructLayout(LayoutKind.Sequential)] struct CursorPoint {public int X,Y;}
    [DllImport("user32.dll")] static extern bool GetCursorPos(out CursorPoint point);

    void OnSelectionMenu(Page page,CoreWebView2 c,CoreWebView2ContextMenuRequestedEventArgs e) {
        if(closed || page.AgentOpened || agentPages.Values.Contains(page) || page.View.CoreWebView2!=c)return;
        var target=e.ContextMenuTarget;
        if(!target.HasSelection)return;
        var selection=(target.SelectionText??"").Trim();var query=SelectionQuery(selection);
        if(query.Length==0)return;
        // the callout goes where the person right-clicked (the menu item is somewhere else when it is chosen)
        Point? at=GetCursorPos(out var cursor)?new Point(cursor.X,cursor.Y):null;
        var items=new List<CoreWebView2ContextMenuItem>();
        void Item(string label,Action action){var item=c.Environment.CreateContextMenuItem(label,null,CoreWebView2ContextMenuItemKind.Command);item.CustomItemSelected+=(_,_)=>action();items.Add(item);}
        var quote=MenuQuote(query);var isPrivate=page.Private;
        if(LooksLikeAddress(selection))Item($"🗺 Google Maps: «{quote}»",()=>_=NewTab(isPrivate,MapsUrl(query)));
        Item($"🔍 Google: «{quote}»",()=>_=NewTab(isPrivate,SearchUrl(query)));
        if(!isPrivate && c.Source.StartsWith("http",StringComparison.OrdinalIgnoreCase))Item("⁉ WTF — что это? (справка ИИ)",()=>WtfAsk(page,c,selection,at));
        items.Add(c.Environment.CreateContextMenuItem("",null,CoreWebView2ContextMenuItemKind.Separator));
        for(int i=0;i<items.Count;i++)e.MenuItems.Insert(i,items[i]);
    }

    static string Flat(string? s)=>Regex.Replace(s??"",@"\s+"," ").Trim();
    // the text around the selection, from the polish world of the frame that holds it ("" when there is none)
    async Task<(string Context,string Lang)> WtfContext(Page page,CoreWebView2 c,string selection) {
        var want=Clip(Flat(selection),60);
        foreach(var context in page.PolishContexts.ToList()) {
            var got=await Evaluate(c,context,"globalThis.__coPolish&&__coPolish.selctx?__coPolish.selctx():''");
            if(got.Length==0)continue;
            try {
                using var d=JsonDocument.Parse(got);var r=d.RootElement;
                if(!Flat(r.GetProperty("sel").GetString()).StartsWith(want,StringComparison.Ordinal))continue;
                return (r.GetProperty("context").GetString()??"",r.GetProperty("lang").GetString()??"");
            } catch {}
        }
        return ("","");
    }

    // Asks the model and fills the callout. The callout closed (✕, a click elsewhere, another tab, the page going to another
    // document, a later WTF) cancels the request and drops its answer.
    async void WtfAsk(Page page,CoreWebView2 c,string selection,Point? screen) {
        var url=c.Source;var pageTitle=c.DocumentTitle??"";var host=CookieHost(url);
        selection=Clip(selection.Trim(),WtfMaxText);
        var ui=WtfShow(page,screen,selection,url,pageTitle);
        var id=wtfSeq;using var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(60));wtfCancel=cancel;
        bool Live()=>id==wtfSeq && !closed;
        string? error=null;JsonNode? got=null;
        if(host.Length==0)error="WTF работает только на сайтах.";
        else if(WtfModel is not {} model)error="ИИ недоступен: браузер не связан с CO (войдите в CO Desktop).";
        else {
            var (context,lang)=await WtfContext(page,c,selection);
            if(!Live())return;
            var request=new JsonObject{["text"]=selection,["host"]=host,["title"]=Clip(pageTitle,300),["context"]=Clip(context,4000),["lang"]=PolishLang(lang),["ui"]="ru"};
            status.Text="⁉ WTF: спрашиваю ИИ…";
            try {got=await model(request,cancel.Token);} catch {error="ИИ недоступен. Попробуйте ещё раз.";}
        }
        if(!Live())return;
        if(wtfCancel==cancel)wtfCancel=null;
        if(error is null) {
            if(got?["error"] is {} e)error=(string?)e switch{"daily_limit"=>"Дневной лимит WTF исчерпан.","model_failed"=>"ИИ не ответил. Попробуйте ещё раз.",var x=>"ИИ недоступен ("+x+")."};
            else if(got?["text"] is JsonValue t && t.TryGetValue<string>(out var text) && text.Trim().Length>0)ui.Answer(Clip((string?)got["title"],80),Clip(text.Trim(),1500));
            else error="ИИ не ответил. Попробуйте ещё раз.";
        }
        if(error is not null)ui.Fail(error);
        status.Text=error is null?"⁉ WTF: справка показана у выделения.":"WTF: "+error;
    }

    sealed class WtfCallout {
        public required Action<string,string> Answer;public required Action<string> Fail;
    }
    // closes the callout and invalidates its request
    void WtfClose(){var popup=wtfPopup;wtfPopup=null;wtfPage=null;wtfSeq++;try{wtfCancel?.Cancel();}catch(ObjectDisposedException){}wtfCancel=null;if(popup is not null)popup.IsOpen=false;}

    // The callout: «⁉ selection» while the model thinks, then the explanation; Обсудить в чате, Копировать, Google, ✕.
    WtfCallout WtfShow(Page page,Point? screen,string selection,string url,string pageTitle) {
        WtfClose();
        Brush Res(string key,Brush fallback)=>TryFindResource(key) as Brush ?? fallback;
        var panel=Res("ChromePanel",Brushes.White);var fg=Res("ChromeFg",Brushes.Black);var line=Res("ChromeLine",Brushes.LightGray);var accent=Res("ChromeAccent",new SolidColorBrush(Color.FromRgb(0x18,0x5a,0xbc)));
        var head=new TextBlock{Text="⁉ «"+(selection.Length>80?Clip(Flat(selection),79)+"…":Flat(selection))+"»",FontWeight=FontWeights.SemiBold,TextWrapping=TextWrapping.Wrap,Foreground=fg,Margin=new(0,0,0,6)};
        var body=new TextBox{Text="Думаю…",IsReadOnly=true,TextWrapping=TextWrapping.Wrap,BorderThickness=new(0),Background=Brushes.Transparent,Foreground=fg,MaxHeight=280,
            VerticalScrollBarVisibility=ScrollBarVisibility.Auto,FontSize=13,Padding=new(0)};
        string answerTitle="",answer="";
        Button Btn(string text,string tip,Action action,bool main=false){var b=new Button{Content=text,ToolTip=tip,Margin=new(0,8,6,0),Padding=new(8,2,8,2),Foreground=main?Brushes.White:fg,Background=main?accent:panel,BorderBrush=main?accent:line};b.Click+=(_,_)=>action();return b;}
        var buttons=new WrapPanel();
        buttons.Children.Add(Btn("💬 Обсудить в чате","Открыть в CO: выбрать проект и чат, текст встанет в поле сообщения",async()=>{
            var text="⁉ WTF: «"+Clip(selection,1500)+"»\nСтраница: "+(pageTitle.Length>0?pageTitle+" — ":"")+url
                +(answer.Length>0?"\nСправка ИИ: "+(answerTitle.Length>0?answerTitle+". ":"")+answer:"")+"\n\n";
            WtfClose();
            var stored=false;if(ShareToChat is {} share)try{stored=await share("",text,url);}catch{}
            if(stored)status.Text="💬 Текст передан в CO: выберите проект и чат.";
            else {try{Clipboard.SetText(text);}catch{}status.Text=ShareToChat is null?"Чаты доступны в окне CO Desktop; текст скопирован.":"Окно CO сейчас не показывает CO (вход не выполнен?); текст скопирован — вставьте его в чат.";}
        },true));
        buttons.Children.Add(Btn("Копировать","Скопировать справку",()=>{try{Clipboard.SetText(answer.Length>0?answer:selection);}catch{}}));
        var query=SelectionQuery(selection);
        buttons.Children.Add(Btn("🔍 Google","Искать выделенное в Google",()=>{WtfClose();_=NewTab(false,SearchUrl(query));}));
        buttons.Children.Add(Btn("✕","Закрыть",WtfClose));
        var stack=new StackPanel();stack.Children.Add(head);stack.Children.Add(body);stack.Children.Add(buttons);
        var border=new Border{Child=stack,Background=panel,BorderBrush=line,BorderThickness=new(1),CornerRadius=new(8),Padding=new(12,10,12,10),Width=400,Margin=new(0,0,8,8),
            Effect=new System.Windows.Media.Effects.DropShadowEffect{BlurRadius=12,ShadowDepth=2,Opacity=0.25}};
        // the person's click elsewhere (the page, another window) closes it, as a menu would
        var popup=new Popup{Child=border,PlacementTarget=page.View,Placement=PlacementMode.Relative,StaysOpen=false,AllowsTransparency=true,PopupAnimation=PopupAnimation.Fade};
        var local=new Point(Math.Max(0,page.View.ActualWidth/2-200),40);
        if(screen is {} s)try{var p=page.View.PointFromScreen(s);if(p.X>=0 && p.Y>=0 && p.X<=page.View.ActualWidth && p.Y<=page.View.ActualHeight)local=new Point(p.X,p.Y+16);}catch{}
        popup.HorizontalOffset=Math.Min(local.X,Math.Max(0,page.View.ActualWidth-410));popup.VerticalOffset=local.Y;
        popup.Closed+=(_,_)=>{if(wtfPopup==popup)WtfClose();};
        wtfPopup=popup;wtfPage=page;popup.IsOpen=true;
        return new WtfCallout{
            Answer=(title,text)=>{answerTitle=title;answer=text;if(title.Length>0)head.Text="⁉ "+title;body.Text=text;},
            Fail=message=>{body.Text=message;body.Foreground=Brushes.Firebrick;},
        };
    }
}
