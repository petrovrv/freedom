// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
namespace CO.Module.Web;

// The Cordyceps icon, drawn in code (the same drawing as ../icon.svg, on a 256 grid): three glowing fruiting stalks
// growing through a tilted orbit on a dark plate. No binary image in the repository; the .ico for the shell is built
// from these renders at run time.
public static class CordycepsIcon {
    static Color C(string hex)=>(Color)ColorConverter.ConvertFromString(hex);
    static GradientStopCollection Stops(params (double At,string Color,double Alpha)[] s)=>new(s.Select(x=>{var c=C(x.Color);c.A=(byte)Math.Round(x.Alpha*255);return new GradientStop(c,x.At);}));
    public static BitmapSource Render(int size) {
        var visual=new DrawingVisual();
        using(var g=visual.RenderOpen()) {
            g.PushTransform(new ScaleTransform(size/256.0,size/256.0));
            g.DrawRoundedRectangle(new RadialGradientBrush(Stops((0,"#2a1a3d",1),(0.55,"#140e24",1),(1,"#07060d",1))){Center=new Point(0.5,0.78),GradientOrigin=new Point(0.5,0.78),RadiusX=0.8,RadiusY=0.8},null,new Rect(8,8,240,240),56,56);
            var ring=new LinearGradientBrush(Stops((0,"#5ff6d6",1),(1,"#3a7bff",1)),new Point(0,0),new Point(1,1));
            g.PushTransform(new RotateTransform(-14,128,150));
            g.DrawEllipse(null,new Pen(ring,9),new Point(128,150),92,34);
            g.Pop();
            var stalk=new LinearGradientBrush(Stops((0,"#b8360f",1),(0.55,"#ff7a1a",1),(1,"#ffd24a",1)),new Point(0,1),new Point(0,0));
            foreach(var (path,width) in new[]{("M118 226 C112 186 92 150 70 104 C62 86 64 70 74 58",15.0),("M128 226 C130 180 134 128 128 82 C125 60 132 42 146 32",17.0),("M138 226 C150 192 176 162 186 122 C190 104 186 92 178 84",13.0)})
                g.DrawGeometry(null,new Pen(stalk,width){StartLineCap=PenLineCap.Round,EndLineCap=PenLineCap.Round},Geometry.Parse(path));
            var glow=new RadialGradientBrush(Stops((0,"#ffe27a",0.95),(0.4,"#ff9a2a",0.45),(1,"#ff7a1a",0)));
            foreach(var (x,y,r) in new[]{(74.0,56.0,26.0),(147.0,31.0,30.0),(178.0,82.0,22.0)})g.DrawEllipse(glow,null,new Point(x,y),r,r);
            foreach(var (x,y,r,c) in new[]{(74.0,57.0,10.0,"#ffe58a"),(146.0,32.0,11.5,"#fff0a8"),(178.0,83.0,8.5,"#ffe58a")})g.DrawEllipse(new SolidColorBrush(C(c)),null,new Point(x,y),r,r);
            g.DrawGeometry(null,new Pen(ring,9){StartLineCap=PenLineCap.Round,EndLineCap=PenLineCap.Round},Geometry.Parse("M38 172 A92 34 -14 0 0 222 128"));
            foreach(var (x,y,r,a) in new[]{(104.0,44.0,3.5,0.8),(200.0,56.0,3.0,0.7),(52.0,92.0,2.5,0.6)}){var c=C("#ffd24a");c.A=(byte)(a*255);g.DrawEllipse(new SolidColorBrush(c),null,new Point(x,y),r,r);}
            g.Pop();
        }
        var bitmap=new RenderTargetBitmap(size,size,96,96,PixelFormats.Pbgra32);bitmap.Render(visual);bitmap.Freeze();return bitmap;
    }
    // An .ico with PNG frames (Windows Vista+ reads them), for the shell's relaunch icon of a pinned button.
    public static byte[] Ico(params int[] sizes) {
        var frames=sizes.Select(s=>{var e=new PngBitmapEncoder();e.Frames.Add(BitmapFrame.Create(Render(s)));using var m=new MemoryStream();e.Save(m);return (Size:s,Png:m.ToArray());}).ToList();
        using var o=new MemoryStream();using var w=new BinaryWriter(o);
        w.Write((short)0);w.Write((short)1);w.Write((short)frames.Count);
        var offset=6+16*frames.Count;
        foreach(var f in frames){w.Write((byte)(f.Size>=256?0:f.Size));w.Write((byte)(f.Size>=256?0:f.Size));w.Write((byte)0);w.Write((byte)0);w.Write((short)1);w.Write((short)32);w.Write(f.Png.Length);w.Write(offset);offset+=f.Png.Length;}
        foreach(var f in frames)w.Write(f.Png);
        w.Flush();return o.ToArray();
    }
}
