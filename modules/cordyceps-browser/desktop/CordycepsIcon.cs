// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
namespace CO.Module.Web;

// The same 64-grid drawing as ../icon.svg: white stalks through a browser orbit on the cyan module plate.
// Keep both drawings together; the shell's .ico is generated from this renderer at run time.
public static class CordycepsIcon {
    static Color C(string hex)=>(Color)ColorConverter.ConvertFromString(hex);
    public static BitmapSource Render(int size) {
        var visual=new DrawingVisual();
        using(var g=visual.RenderOpen()) {
            g.PushTransform(new ScaleTransform(size/64.0,size/64.0));
            var plate=new LinearGradientBrush(C("#2fc0e0"),C("#1584b8"),new Point(0,0),new Point(1,1));
            g.DrawRoundedRectangle(plate,null,new Rect(0,0,64,64),15,15);
            var line=new Pen(Brushes.White,3.4){StartLineCap=PenLineCap.Round,EndLineCap=PenLineCap.Round,LineJoin=PenLineJoin.Round};
            g.PushTransform(new RotateTransform(-14,32,36));
            g.DrawEllipse(null,line,new Point(32,36),21,8);
            g.Pop();
            g.DrawGeometry(null,line,Geometry.Parse("M29 51C28 40 20 32 20 22M32 51C33 38 32 28 34 15M35 51C38 40 45 34 44 26"));
            foreach(var (x,y,r) in new[]{(20.0,21.0,3.0),(34.0,14.0,3.4),(44.0,25.0,2.8)})
                g.DrawEllipse(Brushes.White,null,new Point(x,y),r,r);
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
