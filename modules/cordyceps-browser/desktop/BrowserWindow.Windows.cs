// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
namespace CO.Module.Web;

// Several windows of one profile (0.9.0). Ctrl+N or ⋮ → «Новое окно» opens a second window, a tab dragged out of the
// strip (or «В новое окно» on its tab) becomes a window of its own, a tab dropped on another window's strip moves there,
// ⋮ → «Собрать все окна в одно» brings every tab back into one window. A tab keeps its page, sign-ins and history when it
// moves: its Chromium view only gets a new parent. The first window is the primary one: parked pages, pending extensions
// and the agents' bridge live there, and tabs agents opened or drive never leave it. When the primary window closes, the
// next window takes its role (and the parked pages); the module then talks to that window.
//
// Passwords: Chromium's own password manager and form autofill work in the personal profile («Сохранить пароль?» after a
// sign-in, the saved login filled in next time); private tabs remember nothing. In tabs an agent opened a page script
// keeps Chromium from filling saved passwords (AgentPasswordGuard).
public sealed partial class BrowserWindow {
    static readonly List<BrowserWindow> family=new();
    bool primary=true,shuttingDown;TabItem? adopt;JsonElement? theme;
    // The window that took over when this primary window closed (WebModule follows it).
    public BrowserWindow? Successor { get; private set; }
    public IReadOnlyList<BrowserWindow> Windows=>Family;
    List<BrowserWindow> Family {get {lock(family)return family.Where(w=>!w.closed && w.remoteOnly==remoteOnly && string.Equals(w.profile,profile,StringComparison.OrdinalIgnoreCase)).ToList();}}
    // «Забрать управление» holds for every window of the profile and survives a hand-over of the primary role.
    static readonly HashSet<string> pausedProfiles=new(StringComparer.OrdinalIgnoreCase);
    bool agentPaused {
        get {lock(pausedProfiles)return pausedProfiles.Contains(profile);}
        set {lock(pausedProfiles){if(value)pausedProfiles.Add(profile);else pausedProfiles.Remove(profile);}foreach(var w in Family)w.UpdateAgentButton();}
    }
    bool Movable(Page p)=>!remoteOnly && !p.AgentOpened && !p.Starting && !Family.Any(w=>w.agentPages.Values.Contains(p));

    BrowserWindow Spawn(TabItem? tab) {
        var w=new BrowserWindow(store,profile,blockedSites,confirmClicks){primary=false,adopt=tab,
            OpenConcierge=OpenConcierge,ShareToChat=ShareToChat,CookieModel=CookieModel,PolishModel=PolishModel,WtfModel=WtfModel,MailCodes=MailCodes};
        if(theme is {} t)w.ApplyTheme(t);
        if(tab is not null){((Page)tab.Tag).Owner=w;ViewHost.Rehome(((Page)tab.Tag).View,w);}
        return w;
    }
    // Bounds of this window as a normal (not maximized) window, shifted for a new one.
    Rect Bounds(double shift){var r=WindowState==WindowState.Normal?new Rect(Left,Top,ActualWidth,ActualHeight):RestoreBounds;return new Rect(r.Left+shift,r.Top+shift,Math.Max(r.Width,MinWidth),Math.Max(r.Height,MinHeight));}
    BrowserWindow OpenAt(BrowserWindow w,Rect r){w.WindowStartupLocation=WindowStartupLocation.Manual;w.Left=r.Left;w.Top=r.Top;w.Width=r.Width;w.Height=r.Height;w.Show();w.Activate();return w;}
    void NewWindow(){if(!remoteOnly)OpenAt(Spawn(null),Bounds(32));}

    async Task Adopt(TabItem tab) {
        var page=(Page)tab.Tag;page.Owner=this;
        Insert(tab,null);SetTabHeader(tab,page.Title);tabs.SelectedItem=tab;
        try{address.Text=page.View.CoreWebView2?.Source??"";}catch{}
        if(!page.Private && page.View.CoreWebView2 is {} c)await RefreshExtensions(c.Profile);
        UpdateNavigation();
    }
    // Parked pages stay at the start of the strip.
    void Insert(TabItem tab,int? index) {
        var parked=tabs.Items.Cast<TabItem>().Count(t=>((Page)t.Tag).Parked);
        var i=Math.Clamp(index??tabs.Items.Count,((Page)tab.Tag).Parked?0:parked,((Page)tab.Tag).Parked?parked:tabs.Items.Count);
        tabs.Items.Insert(i,tab);
    }
    bool Leave(TabItem tab) {
        var page=(Page)tab.Tag;
        if(!tabs.Items.Contains(tab))return false;
        if(!Movable(page)){status.Text=page.Starting?"Вкладка ещё открывается; перенесите её чуть позже.":"Вкладка агента остаётся в этом окне.";return false;}
        if(wtfPage==page)WtfClose();
        tabs.Items.Remove(tab);return true;
    }
    bool MoveTab(TabItem tab,BrowserWindow target,int? index=null,bool select=true) {
        if(target==this || target.closed || target.remoteOnly!=remoteOnly || !Leave(tab))return false;
        var page=(Page)tab.Tag;page.Owner=target;ViewHost.Rehome(page.View,target);
        target.Insert(tab,index);target.SetTabHeader(tab,page.Title);
        if(select){target.tabs.SelectedItem=tab;}
        if(!page.Private && page.View.CoreWebView2 is {} c)_=target.RefreshExtensions(c.Profile);
        Emptied();return true;
    }
    BrowserWindow? Detach(TabItem tab,Rect at) {
        if(!Leave(tab))return null;
        var w=OpenAt(Spawn(tab),at);Emptied();return w;
    }
    // A window left without tabs closes, unless it is the only one (that one gets a new tab, as before).
    void Emptied() {
        if(closed || closing || tabs.Items.Count>0)return;
        if(Family.Any(w=>w!=this))Close();else _=NewTab();
    }
    // A second window that closes gives its parked pages to the primary window: they stay parked.
    bool closing;
    void KeepParked() {
        if(primary || shuttingDown)return;
        closing=true;
        var to=Family.FirstOrDefault(w=>w.primary && w!=this)??Family.FirstOrDefault(w=>w!=this);
        if(to is null)return;
        // a parked tab that cannot move right now (its engine is restarting) opens anew there at its parked address
        foreach(var t in tabs.Items.Cast<TabItem>().Where(t=>((Page)t.Tag).Parked).ToList())
            if(!MoveTab(t,to,null,false) && (Page)t.Tag is {ParkedUrl:{} url} p)_=to.NewTab(false,url,true,p.Title,background:true);
    }
    // Runs when this window has closed.
    void HandOver() {
        if(!primary || shuttingDown)return;
        var next=Family.FirstOrDefault();if(next is null)return;
        Successor=next;next.Promote();
    }
    async void Promote() {
        if(primary || closed)return;
        primary=true;StartAgentBridge();
        try {
            var open=Family.SelectMany(w=>w.tabs.Items.Cast<TabItem>()).Select(t=>(Page)t.Tag).Where(p=>p.Parked && p.ParkedUrl is not null).Select(p=>p.ParkedUrl!).ToHashSet(StringComparer.Ordinal);
            foreach(var p in LoadParked().Where(p=>!open.Contains(p.Url)))await NewTab(false,p.Url,true,p.Title,background:true);
        } catch {status.Text="Запаркованные страницы не открылись в этом окне.";}
    }
    // Closes every window of the profile (the module is switched off or the environment changed).
    public void CloseAll(){var all=Family;foreach(var w in all)w.shuttingDown=true;foreach(var w in all)w.Close();}

    void MergeAll() {
        var all=Family;
        if(all.Count<2){status.Text="Открыто одно окно.";return;}
        // tabs of agents cannot move: if a window holds one, everything goes to that window
        var target=all.FirstOrDefault(w=>w.tabs.Items.Cast<TabItem>().Any(t=>!Movable((Page)t.Tag)))??this;
        foreach(var w in all.Where(w=>w!=target))foreach(var t in w.tabs.Items.Cast<TabItem>().ToList())w.MoveTab(t,target,null,false);
        if(target!=this){target.Show();if(target.WindowState==WindowState.Minimized)target.WindowState=WindowState.Normal;}
        target.Activate();target.status.Text="Все вкладки собраны в одном окне.";
    }
    // This window on the left half of its screen, a new window (with the tab, if one is given) on the right half.
    void SideBySide(TabItem? tab) {
        var work=WorkArea();
        if(tab is not null && (tabs.Items.Count<2 || !Movable((Page)tab.Tag))){status.Text=tabs.Items.Count<2?"Это единственная вкладка окна: откройте рядом новое окно (⋮ → «Новое окно рядом»).":"Вкладка агента остаётся в этом окне.";return;}
        WindowState=WindowState.Normal;Left=work.Left;Top=work.Top;Width=work.Width/2;Height=work.Height;
        var right=new Rect(work.Left+work.Width/2,work.Top,work.Width/2,work.Height);
        if(tab is null)OpenAt(Spawn(null),right);else Detach(tab,right);
    }
    Rect WorkArea() {
        try {
            var info=new MonitorInfo{Size=Marshal.SizeOf<MonitorInfo>()};
            var monitor=MonitorFromWindow(new WindowInteropHelper(this).Handle,2);
            if(monitor!=IntPtr.Zero && GetMonitorInfo(monitor,ref info) && PresentationSource.FromVisual(this)?.CompositionTarget is {} target) {
                var a=target.TransformFromDevice.Transform(new Point(info.Work.Left,info.Work.Top));var b=target.TransformFromDevice.Transform(new Point(info.Work.Right,info.Work.Bottom));
                return new Rect(a,b);
            }
        } catch {}
        return SystemParameters.WorkArea;
    }

    // Dragging a tab: along the strip it changes place, dropped on another window's strip it moves there, dropped
    // anywhere else it becomes a new window under the pointer.
    TabItem? dragTab;Point dragFrom;bool dragging;
    void HookDrag(FrameworkElement row,TabItem tab) {
        row.PreviewMouseLeftButtonDown+=(_,e)=>{
            for(var d=e.OriginalSource as DependencyObject;d is not null && d!=row;d=VisualTreeHelper.GetParent(d))if(d is Button)return;
            dragTab=tab;dragFrom=CursorAt();dragging=false;
        };
        row.PreviewMouseMove+=(_,e)=>{
            if(dragTab!=tab)return;
            if(e.LeftButton!=MouseButtonState.Pressed){EndDrag(row);return;}
            if(dragging)return;
            var p=CursorAt();if(Math.Abs(p.X-dragFrom.X)<14 && Math.Abs(p.Y-dragFrom.Y)<14)return;
            dragging=true;row.CaptureMouse();Mouse.OverrideCursor=Cursors.SizeAll;
        };
        row.PreviewMouseLeftButtonUp+=(_,e)=>{
            if(dragTab!=tab)return;
            var was=dragging;EndDrag(row);
            if(was){e.Handled=true;try{DropDragged(tab);}catch{status.Text="Вкладку не удалось перенести.";}}
        };
        row.LostMouseCapture+=(_,_)=>{if(dragTab==tab && dragging && Mouse.LeftButton!=MouseButtonState.Pressed){EndDrag(row);try{DropDragged(tab);}catch{}}};
    }
    void EndDrag(FrameworkElement row){dragTab=null;var was=dragging;dragging=false;Mouse.OverrideCursor=null;if(was && row.IsMouseCaptured)row.ReleaseMouseCapture();}
    void DropDragged(TabItem tab) {
        if(closed || !tabs.Items.Contains(tab))return;
        var p=CursorAt();
        var hwnd=GetAncestor(WindowFromPoint(new CursorPoint{X=(int)p.X,Y=(int)p.Y}),2);
        var target=Family.FirstOrDefault(w=>new WindowInteropHelper(w).Handle==hwnd);
        if(target==this && InStrip(p)){Reorder(tab,IndexAt(p));return;}
        if(target is not null && target!=this){if(MoveTab(tab,target,target.InStrip(p)?target.IndexAt(p):null))target.Activate();return;}
        if(tabs.Items.Count<2){status.Text="Это единственная вкладка окна.";return;}
        var at=PresentationSource.FromVisual(this)?.CompositionTarget is {} ct?ct.TransformFromDevice.Transform(p):p;
        var size=Bounds(0);Detach(tab,new Rect(at.X-120,at.Y-20,size.Width,size.Height));
    }
    void Reorder(TabItem tab,int index) {
        var from=tabs.Items.IndexOf(tab);if(index>from)index--;
        if(index==from)return;
        tabs.Items.Remove(tab);Insert(tab,index);tabs.SelectedItem=tab;
    }
    // Screen pixels (as the pointer) of a tab header.
    Rect ScreenRect(FrameworkElement e){var a=e.PointToScreen(new Point(0,0));var b=e.PointToScreen(new Point(e.ActualWidth,e.ActualHeight));return new Rect(a,b);}
    bool InStrip(Point p) {
        var heads=tabs.Items.Cast<TabItem>().Where(t=>t.IsVisible).ToList();if(heads.Count==0)return false;
        try {var first=ScreenRect(heads[0]);var win=ScreenRect((FrameworkElement)Content);return p.Y>=first.Top-24 && p.Y<=first.Bottom+24 && p.X>=win.Left && p.X<=win.Right;}
        catch {return false;}
    }
    int IndexAt(Point p) {
        var items=tabs.Items.Cast<TabItem>().ToList();
        for(int i=0;i<items.Count;i++){try{var r=ScreenRect(items[i]);if(p.X<r.Left+r.Width/2)return i;}catch{}}
        return items.Count;
    }
    static Point CursorAt(){GetCursorPos(out var p);return new Point(p.X,p.Y);}

    // Passwords and form autofill of the personal profile: one setting for the whole profile (<profile>/autofill.json).
    string AutofillFile=>Path.Combine(profile,"autofill.json");
    public bool AutofillOn {
        get {try{return JsonNode.Parse(File.ReadAllText(AutofillFile))?["on"]?.GetValue<bool>()!=false;}catch{return true;}}
        set {
            try{Directory.CreateDirectory(profile);File.WriteAllText(AutofillFile,new JsonObject{["on"]=value}.ToJsonString());}catch{status.Text="Настройка паролей не сохранена.";return;}
            if(PersonalCoreProfile() is {} core){core.IsPasswordAutosaveEnabled=value;core.IsGeneralAutofillEnabled=value;}
        }
    }
    async void ForgetPasswords() {
        if(MessageBox.Show(this,"Удалить все пароли, сохранённые в Cordyceps? Входы на сайты (cookies) останутся.","Пароли",MessageBoxButton.OKCancel,MessageBoxImage.Warning)!=MessageBoxResult.OK)return;
        try {
            if(PersonalCoreProfile() is not {} core){status.Text="Сначала откройте обычную вкладку.";return;}
            await core.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.PasswordAutosave);status.Text="Сохранённые пароли удалены.";
        } catch {status.Text="Пароли удалить не удалось.";}
    }
    // In a tab an agent opened Chromium must not fill a saved password: every password field is marked
    // autocomplete="new-password" as the page creates it (a MutationObserver from document start runs before Chromium
    // parses the form, and Chromium fills no saved password into such a field), and a field Chromium filled anyway is
    // emptied at once (on the autofill highlight's animation, on focus, input and change, and every 100 ms). Shadow roots
    // count too: attachShadow is wrapped before any page script runs, so even a closed root is watched.
    const string AgentPasswordGuard="""
(()=>{if(globalThis.__coPwGuard)return;globalThis.__coPwGuard=1;
const roots=new Set([document]);
const auto=el=>{try{return el.matches(':autofill');}catch(e){try{return el.matches(':-webkit-autofill');}catch(e2){return false;}}};
const mark=el=>{try{if(el.getAttribute('autocomplete')!=='new-password')el.setAttribute('autocomplete','new-password');if(auto(el))el.value='';}catch(e){}};
const scan=root=>{try{if(root.matches&&root.matches('input[type=password]'))mark(root);if(root.querySelectorAll)for(const el of root.querySelectorAll('input[type=password]'))mark(el);if(root.shadowRoot)watch(root.shadowRoot);}catch(e){}};
const hear=root=>{for(const ev of ['animationstart','focusin','input','change','pointerdown','keydown'])root.addEventListener(ev,e=>{const t=e.composedPath?e.composedPath()[0]:e.target;if(t&&t.matches&&t.matches('input[type=password]'))mark(t);else scanAll();},true);};
const watch=root=>{if(!root||(roots.has(root)&&root!==document))return;roots.add(root);
 new MutationObserver(list=>{for(const m of list){if(m.type==='attributes'){scan(m.target);continue;}for(const n of m.addedNodes)if(n.nodeType===1){scan(n);if(n.querySelectorAll)for(const h of n.querySelectorAll('*'))if(h.shadowRoot)watch(h.shadowRoot);}}})
  .observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['type','autocomplete']});
 hear(root);scan(root);};
const scanAll=()=>{for(const r of roots)scan(r);};
const attach=Element.prototype.attachShadow;
Element.prototype.attachShadow=function(...a){const r=attach.apply(this,a);try{watch(r);}catch(e){}return r;};
watch(document);setInterval(scanAll,100);})();
""";

    [StructLayout(LayoutKind.Sequential)] struct NativeRect{public int Left,Top,Right,Bottom;}
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo{public int Size;public NativeRect Monitor,Work;public uint Flags;}

    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(CursorPoint p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd,uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
}
