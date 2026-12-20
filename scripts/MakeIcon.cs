using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Collections.Generic;

class MakeIcon {
    static byte[] Render(int size) {
        using (var image = new Bitmap(size,size))
        using (var g = Graphics.FromImage(image))
        using (var memory = new MemoryStream()) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.ScaleTransform(size/128f,size/128f);
            using (var square = new GraphicsPath()) {
                square.AddArc(1,1,54,54,180,90); square.AddArc(73,1,54,54,270,90);
                square.AddArc(73,73,54,54,0,90); square.AddArc(1,73,54,54,90,90); square.CloseFigure();
                using(var green=new SolidBrush(Color.FromArgb(28,86,70))) g.FillPath(green,square);
            }
            using (var book=new GraphicsPath()) {
                book.AddBezier(22,34,34,31,48,33,61,41);
                book.AddLine(61,41,61,98);
                book.AddBezier(61,98,47,90,36,89,22,91); book.CloseFigure();
                book.AddBezier(67,41,80,33,93,31,106,34);
                book.AddLine(106,34,106,91);
                book.AddBezier(106,91,91,89,81,90,67,98); book.CloseFigure();
                using(var paper=new SolidBrush(Color.FromArgb(255,249,231)))g.FillPath(paper,book);
            }
            using(var ribbon=new SolidBrush(Color.FromArgb(225,130,79)))
                g.FillPolygon(ribbon,new Point[]{new Point(79,31),new Point(92,28),new Point(92,67),new Point(85,62),new Point(79,69)});
            image.Save(memory,ImageFormat.Png);
            return memory.ToArray();
        }
    }
    public static void Main(string[] args) {
        int[] sizes={16,20,24,32,40,48,64,128,256};
        var pages=new List<byte[]>();
        using(var w=new BinaryWriter(File.Create(args[0]))) {
            w.Write((short)0);w.Write((short)1);w.Write((short)sizes.Length);
            int offset=6+16*sizes.Length;
            foreach(int n in sizes) {
                byte[] p=Render(n); pages.Add(p);
                w.Write((byte)n);w.Write((byte)n);w.Write((short)0);w.Write((short)1);
                w.Write((short)32);w.Write(p.Length);w.Write(offset);offset+=p.Length;
            }
            foreach(var p in pages) w.Write(p);
        }
    }
}
