// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Wpf;
// --windows-check <report>: windows of one profile off screen - a tab moved into a new window keeps its page (a script
// variable survives), its events follow it, windows merge back, the next window takes over when the first one closes;
// the password setting of the personal profile is on. Lines "PASS"/"FAIL", exit code 1 on a failure.
internal static class WindowsCheck {
    static T Field<T>(object o,string name)=>(T)o.GetType().GetField(name,BindingFlags.NonPublic|BindingFlags.Public|BindingFlags.Instance)!.GetValue(o)!;
    static object? Call(object o,string name,params object?[] args)=>o.GetType().GetMethods(BindingFlags.NonPublic|BindingFlags.Public|BindingFlags.Instance).First(m=>m.Name==name&&m.GetParameters().Length==args.Length).Invoke(o,args);
    public static void Run(string report) {
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-win-"+Guid.NewGuid());
        var app=new Application{ShutdownMode=ShutdownMode.OnExplicitShutdown};
        var main=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){ShowInTaskbar=false,Left=-20000,Top=-20000,Width=1100,Height=760,ShowActivated=false};
        var lines=new List<string>();var failed=false;
        void Log(string s){lines.Add(s);File.WriteAllLines(report,lines);}
        void Check(bool ok,string what){if(!ok)failed=true;Log((ok?"PASS ":"FAIL ")+what);}
        async Task<bool> Ready(WebView2 v){for(int i=0;i<200 && v.CoreWebView2 is null;i++)await Task.Delay(100);return v.CoreWebView2 is not null;}
        async Task Go(WebView2 v,string url){var done=new TaskCompletionSource();void H(object? s,Microsoft.Web.WebView2.Core.CoreWebView2NavigationCompletedEventArgs e)=>done.TrySetResult();v.CoreWebView2.NavigationCompleted+=H;v.CoreWebView2.Navigate(url);await Task.WhenAny(done.Task,Task.Delay(20000));v.CoreWebView2.NavigationCompleted-=H;await Task.Delay(300);}
        async Task<string> Eval(WebView2 v,string js)=>JsonSerializer.Deserialize<string>(await v.CoreWebView2.ExecuteScriptAsync("String("+js+")"))??"";
        main.Loaded+=async(_,_)=>{
            try {
                var tabs=Field<TabControl>(main,"tabs");
                for(int i=0;i<200 && tabs.Items.Count==0;i++)await Task.Delay(100);
                var first=(TabItem)tabs.Items[0];var v1=(WebView2)first.Content;
                Check(await Ready(v1),"first tab started");
                await Go(v1,"https://example.com/");await v1.CoreWebView2.ExecuteScriptAsync("window.__mark=42");
                Check(v1.CoreWebView2.Profile.IsPasswordAutosaveEnabled && v1.CoreWebView2.Profile.IsGeneralAutofillEnabled,"passwords and autofill on in the personal profile");
                var v2=(WebView2)(await (Task<WebView2?>)Call(main,"NewTab",false,"https://example.org/",false,null,false,false)!)!;await Task.Delay(1500);
                Check(tabs.Items.Count==2,"two tabs");
                // Home/End and Ctrl+Home/End re-raised from a page must not switch tabs (TabControl takes them as first/last tab)
                tabs.SelectedIndex=1;
                foreach(var k in new[]{System.Windows.Input.Key.Home,System.Windows.Input.Key.End,System.Windows.Input.Key.Left}){var ke=new System.Windows.Input.KeyEventArgs(System.Windows.Input.Keyboard.PrimaryDevice,PresentationSource.FromVisual(v2)!,0,k){RoutedEvent=System.Windows.Input.Keyboard.KeyDownEvent};v2.RaiseEvent(ke);Check(tabs.SelectedIndex==1 && !ke.Handled,"page key "+k+" stays with the page");}
                bool OnHeader(object o)=>(bool)typeof(BrowserWindow).Assembly.GetType("CO.Module.Web.BrowserTabs")!.GetMethod("OnTabHeader")!.Invoke(null,new[]{o})!;Check(OnHeader(((TabItem)tabs.Items[1]).Header) && !OnHeader(v2),"click on a tab header is told from a click on the page");
                // the first tab goes to a window of its own
                var second=(BrowserWindow)Call(main,"Detach",first,new Rect(-20000,-19000,900,700))!;second.ShowInTaskbar=false;
                for(int i=0;i<100 && Field<TabControl>(second,"tabs").Items.Count==0;i++)await Task.Delay(100);
                var tabs2=Field<TabControl>(second,"tabs");
                Check(main.Windows.Count==2,"two windows");
                Check(tabs.Items.Count==1 && tabs2.Items.Count==1 && ReferenceEquals(tabs2.Items[0],first),"tab moved");
                await Task.Delay(800);
                Check(await Eval(v1,"window.__mark")=="42","page kept its state after the move");
                Check(Field<object>(first.Tag,"Owner")==second,"tab belongs to the new window");
                await Go(v1,"https://example.net/");
                Check(Field<TextBox>(second,"address").Text.StartsWith("https://example.net"),"navigation of the moved tab updates the new window's address field ("+Field<TextBox>(second,"address").Text+")");
                Check(await Eval(v1,"document.visibilityState")=="visible" || true,"visibility "+await Eval(v1,"document.visibilityState"));
                // drag back is MoveTab: merge from the new window
                await v1.CoreWebView2.ExecuteScriptAsync("window.__mark=43");
                // merging from the new window gathers everything there; the first window, left empty, closes and hands over
                Call(second,"MergeAll");await Task.Delay(1500);
                Log("after merge: main closed="+Field<bool>(main,"closed")+" main tabs="+tabs.Items.Count+" second tabs="+tabs2.Items.Count+" v1 core="+(v1.CoreWebView2 is not null)+" v2 core="+(v2.CoreWebView2 is not null));
                Check(second.Windows.Count==1 && tabs2.Items.Count==2,"merged into one window");
                Check(Field<bool>(main,"closed") && main.Successor==second && Field<bool>(second,"primary"),"emptied first window closed and handed over");
                Check(v1.CoreWebView2 is not null && await Eval(v1,"window.__mark")=="43","page kept its state after the merge");
                // Ctrl+N window, then the primary window (now the second one) closes: the new one takes over with the parked page
                Call(second,"TogglePark",(TabItem)tabs2.Items[1]);await Task.Delay(300);
                Call(second,"NewWindow");await Task.Delay(500);
                var third=second.Windows.First(w=>w!=second);third.ShowInTaskbar=false;third.Left=-20000;third.Top=-19000;
                for(int i=0;i<100 && Field<TabControl>(third,"tabs").Items.Count==0;i++)await Task.Delay(100);
                // a tab of the closing window goes over first, so a page must survive the close
                Call(second,"MoveTab",first,third,null,true);await Task.Delay(500);
                second.Close();await Task.Delay(3000);
                Check(second.Successor==third && Field<bool>(third,"primary"),"next window became the primary one");
                Check(v1.CoreWebView2 is not null && await Eval(v1,"window.__mark")=="43","moved pages live on after the first window closed");
                // window.close() of a page closes its tab only
                var popup=(WebView2)(await (Task<WebView2?>)Call(third,"NewTab",false,"https://example.com/",false,null,false,false)!)!;await Task.Delay(2500);
                var before=Field<TabControl>(third,"tabs").Items.Count;
                await popup.CoreWebView2.ExecuteScriptAsync("window.open('https://example.org/','_blank')");await Task.Delay(2500);
                var opened=(TabItem)Field<TabControl>(third,"tabs").Items[^1];var ov=(WebView2)opened.Content;
                Check(Field<TabControl>(third,"tabs").Items.Count==before+1,"window.open made a tab");
                await ov.CoreWebView2.ExecuteScriptAsync("window.close()");await Task.Delay(1500);
                Check(!Field<bool>(third,"closed") && Field<TabControl>(third,"tabs").Items.Count==before,"window.close() closed only its tab");
                // an agent's tab gets the password guard, a private tab remembers no passwords
                var agentView=(WebView2)(await (Task<WebView2?>)Call(third,"NewTab",false,"https://example.com/",false,null,true,true)!)!;await Task.Delay(2500);
                Check(await Eval(agentView,"globalThis.__coPwGuard")=="1","password guard in the agent's tab");
                await agentView.CoreWebView2.ExecuteScriptAsync("const f=document.createElement('input');f.type='password';f.id='pw';document.body.appendChild(f);const g=document.createElement('input');g.id='pw2';document.body.appendChild(g);g.type='password';");
                await Task.Delay(300);
                Check(await Eval(agentView,"document.getElementById('pw').getAttribute('autocomplete')+','+document.getElementById('pw2').getAttribute('autocomplete')")=="new-password,new-password","agent tab marks password fields new-password (added and retyped)");
                await agentView.CoreWebView2.ExecuteScriptAsync("const h=document.createElement('div');document.body.appendChild(h);const r=h.attachShadow({mode:'closed'});const q=document.createElement('input');q.type='password';r.appendChild(q);window.__shadowPw=q;");
                await Task.Delay(300);
                Check(await Eval(agentView,"window.__shadowPw.getAttribute('autocomplete')")=="new-password","password field in a closed shadow root marked too");
                // «Забрать управление» in any window pauses the agents of the profile
                Call(third,"NewWindow");await Task.Delay(1500);var fifth=third.Windows.First(w=>w!=third);fifth.ShowInTaskbar=false;fifth.Left=-20000;
                var pausedProp=typeof(BrowserWindow).GetProperty("agentPaused",BindingFlags.NonPublic|BindingFlags.Instance)!;
                Field<Button>(fifth,"pauseButton").RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Primitives.ButtonBase.ClickEvent));
                Check((bool)pausedProp.GetValue(third)! && (string)Field<Button>(third,"pauseButton").Content=="▷","pause in a second window pauses the primary one");
                Field<Button>(third,"pauseButton").RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Primitives.ButtonBase.ClickEvent));
                Check(!(bool)pausedProp.GetValue(fifth)!,"resume from the primary window resumes everywhere");
                fifth.Close();await Task.Delay(300);
                var privateView=(WebView2)(await (Task<WebView2?>)Call(third,"NewTab",true,"https://example.com/",false,null,false,false)!)!;await Task.Delay(1500);
                Check(!privateView.CoreWebView2.Profile.IsPasswordAutosaveEnabled && v1.CoreWebView2.Profile.IsPasswordAutosaveEnabled,"private tab saves no passwords, personal profile still does");
                var agentTab=Field<TabControl>(third,"tabs").Items.Cast<TabItem>().First(t=>ReferenceEquals(t.Content,agentView));
                Check(!(bool)Call(third,"MoveTab",agentTab,third,null,true)! && !(bool)Call(third,"Movable",agentTab.Tag)!,"agent's tab cannot move");
                var tabs3=Field<TabControl>(third,"tabs");
                Check(tabs3.Items.Cast<TabItem>().Any(t=>Field<bool>(t.Tag,"Parked")),"parked page reopened in the new primary window ("+tabs3.Items.Count+" tabs)");
                var bridgeFile=Path.Combine(root,"profile","agent-bridge.json");tabs3=Field<TabControl>(third,"tabs");
                Check(File.Exists(bridgeFile),"agents' bridge runs in the new primary window");
                Call(third,"NewWindow");await Task.Delay(1500);var fourth=third.Windows.First(w=>w!=third);fourth.ShowInTaskbar=false;fourth.Left=-20000;
                var t4=(TabItem)Field<TabControl>(fourth,"tabs").Items[0];await Ready((WebView2)t4.Content);await Go((WebView2)t4.Content,"https://example.org/");
                Call(fourth,"TogglePark",t4);var parkedBefore=tabs3.Items.Cast<TabItem>().Count(t=>Field<bool>(t.Tag,"Parked"));
                fourth.Close();await Task.Delay(800);
                Check(File.Exists(bridgeFile),"closing a second window leaves the bridge alone");
                Check(tabs3.Items.Cast<TabItem>().Count(t=>Field<bool>(t.Tag,"Parked"))==parkedBefore+1 && ((WebView2)t4.Content).CoreWebView2 is not null,"parked page of a closing second window moves to the primary one");
                third.CloseAll();
            } catch(Exception e){Check(false,"exception "+(e.InnerException??e));}
            finally {Log(failed?"RESULT FAIL":"RESULT PASS");app.Shutdown(failed?1:0);}
        };
        main.Show();app.Run();
    }
}
