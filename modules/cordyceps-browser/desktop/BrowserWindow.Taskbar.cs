// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Interop;
namespace CO.Module.Web;

// Own taskbar button (0.5.0): the window is an app of its own for Windows with the Cordyceps icon - the AppUserModelID
// CO Desktop gives the launcher app cordyceps-browser/app, so it is not grouped under CO. Pinned, the button starts
// CO Desktop with --app cordyceps-browser/app, which opens this window again through the app's launch op. Another host
// (the preview) gets the id and icon but no relaunch command, so its button cannot be pinned.
public sealed partial class BrowserWindow {
    const string TaskbarAppId="Freedom.CO.App.cordyceps-browser.app";
    void SetupTaskbar() {
        try {Icon=CordycepsIcon.Render(256);} catch {}
        SourceInitialized+=(_,_)=>{
            var exe=Environment.ProcessPath??"";
            var relaunch=Path.GetFileName(exe).Equals("CO.Desktop.exe",StringComparison.OrdinalIgnoreCase)?"\""+exe+"\" --app cordyceps-browser/app":"";
            TaskbarId.Set(new WindowInteropHelper(this).Handle,TaskbarAppId,relaunch,"Cordyceps",relaunch.Length>0?IconFile():"");
        };
        Closed+=(_,_)=>TaskbarId.Clear(new WindowInteropHelper(this).Handle);
    }
    // The shell needs the icon of a pinned button as a file: written next to the profile, rewritten when it changed.
    string IconFile() {
        try {
            var bytes=CordycepsIcon.Ico(16,20,24,32,40,48,64,256);
            var file=Path.Combine(Path.GetDirectoryName(Path.GetFullPath(profile))??profile,"cordyceps.ico");
            if(!File.Exists(file) || !File.ReadAllBytes(file).AsSpan().SequenceEqual(bytes)){File.WriteAllBytes(file+".tmp",bytes);File.Move(file+".tmp",file,true);}
            return file;
        } catch {return "";}
    }

    // The window's shell properties (PKEY_AppUserModel_*), the same scheme as CO Desktop's app windows.
    static class TaskbarId {
        static readonly Guid Fmt=new("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
        static readonly PropertyKey RelaunchCommand=new(Fmt,2),RelaunchIcon=new(Fmt,3),RelaunchName=new(Fmt,4),AppId=new(Fmt,5),PreventPinning=new(Fmt,9);
        public static void Set(IntPtr hwnd,string appId,string relaunch,string name,string icon)=>Apply(hwnd,store=>{
            // the relaunch properties first, the id last (the shell reads them when the id is set)
            if(relaunch.Length>0){if(icon.Length>0)SetString(store,RelaunchIcon,icon+",0");SetString(store,RelaunchCommand,relaunch);SetString(store,RelaunchName,name);}
            else {var key=PreventPinning;var pv=new PropVariant{vt=11,p=new IntPtr(-1)};store.SetValue(ref key,ref pv);}
            SetString(store,AppId,appId);
        });
        public static void Clear(IntPtr hwnd)=>Apply(hwnd,store=>{
            foreach(var k in new[]{AppId,RelaunchCommand,RelaunchName,RelaunchIcon,PreventPinning}){var key=k;var pv=new PropVariant();store.SetValue(ref key,ref pv);}
        });
        static void Apply(IntPtr hwnd,Action<IPropertyStore> set) {
            if(hwnd==IntPtr.Zero)return;
            var iid=new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
            try {
                if(SHGetPropertyStoreForWindow(hwnd,ref iid,out var obj)<0 || obj is null)return;
                try {var store=(IPropertyStore)obj;set(store);store.Commit();}
                finally {Marshal.ReleaseComObject(obj);}
            } catch {}
        }
        static void SetString(IPropertyStore store,PropertyKey key,string value) {
            var pv=new PropVariant{vt=31,p=Marshal.StringToCoTaskMemUni(value)};
            try {store.SetValue(ref key,ref pv);} finally {PropVariantClear(ref pv);}
        }
        [StructLayout(LayoutKind.Sequential)] struct PropertyKey{public Guid fmtid;public uint pid;public PropertyKey(Guid f,uint p){fmtid=f;pid=p;}}
        [StructLayout(LayoutKind.Sequential)] struct PropVariant{public ushort vt,r1,r2,r3;public IntPtr p,p2;}
        [ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IPropertyStore {
            [PreserveSig] int GetCount(out uint c);[PreserveSig] int GetAt(uint i,out PropertyKey k);[PreserveSig] int GetValue(ref PropertyKey k,out PropVariant v);
            [PreserveSig] int SetValue(ref PropertyKey k,ref PropVariant v);[PreserveSig] int Commit();
        }
        [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd,ref Guid riid,[MarshalAs(UnmanagedType.IUnknown)] out object? ppv);
        [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant pvar);
    }
}
