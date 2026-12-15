using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Automation;
using System.Web.Script.Serialization;

class WindowTool {
    delegate bool Visit(IntPtr hwnd, IntPtr extra);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit callback, IntPtr extra);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect bounds);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    static void Reply(object obj) {
        byte[] data = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(obj));
        using (var stream = Console.OpenStandardOutput()) stream.Write(data,0,data.Length);
    }
    static string App(IntPtr hwnd, out int pid) {
        GetWindowThreadProcessId(hwnd, out pid);
        if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || pid <= 0) throw new InvalidOperationException();
        using (var proc = Process.GetProcessById(pid)) return proc.ProcessName;
    }
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point pt);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id,
        ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible result);

    static bool IsTargetControl(IntPtr control, IntPtr hwnd, int pid) {
        int owner;
        return control != IntPtr.Zero && GetWindowThreadProcessId(control, out owner) != 0 &&
            owner == pid && GetAncestor(control, 2) == hwnd && IsWindowVisible(control) && !IsIconic(hwnd);
    }

    static Accessibility.IAccessible StandardControl(AutomationElement target, IntPtr hwnd, int pid,
            System.Windows.Point point, bool edit) {
        var info = target.Current;
        string kind = edit ? "EDIT" : "BUTTON";
        bool forms = info.FrameworkId == "WinForm" && info.ClassName.StartsWith("WindowsForms10." + kind + ".", StringComparison.Ordinal);
        bool win32 = info.FrameworkId == "Win32" && String.Equals(info.ClassName, kind, StringComparison.OrdinalIgnoreCase);
        if (!forms && !win32) return null;
        // прокси UIA для стандартных кнопок и полей пытаются забрать фокус.
        // после проверки паттерна работаем с тем же элементом через MSAA, без повтора действия
        var control = new IntPtr(info.NativeWindowHandle);
        if (info.ControlType != (edit ? ControlType.Edit : ControlType.Button) || !IsTargetControl(control, hwnd, pid))
            throw new InvalidOperationException();
        Guid iid = typeof(Accessibility.IAccessible).GUID;
        Accessibility.IAccessible accessible;
        const uint client = 0xFFFFFFFC;
        Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow(control, client, ref iid, out accessible));
        var role = edit ? System.Windows.Forms.AccessibleRole.Text : System.Windows.Forms.AccessibleRole.PushButton;
        var denied = System.Windows.Forms.AccessibleStates.Unavailable | System.Windows.Forms.AccessibleStates.Protected |
            System.Windows.Forms.AccessibleStates.Invisible | System.Windows.Forms.AccessibleStates.Offscreen;
        if (edit) denied |= System.Windows.Forms.AccessibleStates.ReadOnly;
        if ((int)accessible.get_accRole(0) != (int)role || ((int)accessible.get_accState(0) & (int)denied) != 0 ||
            !Automation.Compare(target, AutomationElement.FromHandle(control)) || !target.Current.IsEnabled ||
            target.Current.IsPassword || !target.Current.BoundingRectangle.Contains(point) ||
            !IsTargetControl(control, hwnd, pid))
            throw new InvalidOperationException();
        return accessible;
    }

    sealed class Pointer : System.Windows.Forms.Form {
        [StructLayout(LayoutKind.Sequential, Pack=1)]
        struct Blend { public byte Operation, Flags, Alpha, Format; }
        [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr dst,
            ref Point location, ref Size size, IntPtr src, ref Point origin, uint key, ref Blend blend, uint flags);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr source);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr bitmap);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr bitmap);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);

        readonly IntPtr target;
        readonly Rect bounds;
        readonly Point screenPoint;
        readonly float scale;
        readonly int pid;
        readonly bool motion = System.Windows.Forms.SystemInformation.IsMenuAnimationEnabled;
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override System.Windows.Forms.CreateParams CreateParams {
            get {
                var p = base.CreateParams;
                // без фокуса и перехвата мыши, прозрачность для каждого пикселя
                p.ExStyle |= 0x08000000 | 0x80 | 0x20 | 0x80000;
                return p;
            }
        }
        public Pointer(IntPtr hwnd, Point pt, Rect rect, int owner) {
            target = hwnd;
            screenPoint = pt;
            pid = owner;
            bounds = rect;
            scale = Math.Max(1f, GetDpiForWindow(hwnd)/96f);
            ShowInTaskbar = false;
            FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
            StartPosition = System.Windows.Forms.FormStartPosition.Manual;
            int w = (int)(96*scale), h = (int)(60*scale);
            Bounds = Rectangle.Intersect(new Rectangle(pt.X-w, pt.Y-h, 2*w, 2*h),
                Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom));
        }
        void Draw(Graphics g, double ms) {
            float x = (screenPoint.X-Left)/scale, y = (screenPoint.Y-Top)/scale;
            int dx = x+64 > Width/scale && x*2 > Width/scale ? -1 : 1;
            int dy = y+44 > Height/scale && y*2 > Height/scale ? -1 : 1;
            double press = Math.Min(1, Math.Max(0, (ms-210)/520));
            float travel = motion ? (float)Math.Pow(Math.Max(0,1-ms/210),3) : 0;
            float size = motion ? 1f-0.17f*(float)Math.Sin(Math.PI*Math.Min(1,press*2)) : 1;
            Color blue = Color.FromArgb(26,99,250), light = Color.FromArgb(74,176,255);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            g.ScaleTransform(scale,scale);
            g.TranslateTransform(x,y);
            if (motion && press > 0 && press < 1) {
                float r = (float)(4+16*(1-Math.Pow(1-press,2)));
                using (var ring = new Pen(Color.FromArgb((int)(255*(1-press)),light),2))
                using (var halo = new SolidBrush(Color.FromArgb((int)(38*(1-press)),blue))) {
                    g.FillEllipse(halo,-r,-r,2*r,2*r);
                    g.DrawEllipse(ring,-r,-r,2*r,2*r);
                }
            }
            g.TranslateTransform(dx*32*travel,dy*(17*travel+4*(float)Math.Sin(Math.PI*travel)));
            var state = g.Save();
            using (var path = new GraphicsPath())
            using (var fill = new LinearGradientBrush(new Point(0,-1),new Point(10,20),light,blue))
            using (var stroke = new Pen(Color.White,3) { LineJoin = LineJoin.Round })
            using (var shadow = new Pen(Color.FromArgb(48,0,20,60),5) { LineJoin = LineJoin.Round }) {
                g.ScaleTransform(dx*size,dy*size);
                path.AddBezier(0f,2f,-.5f,.4f,.4f,-.5f,2f,0f);
                path.AddBezier(18f,7f,19.5f,7.6f,19.5f,9f,18f,9.5f);
                path.AddLine(11.6f,11.4f,9.5f,18f);
                path.AddBezier(9.5f,18f,9f,19.5f,7.6f,19.5f,7f,18f);
                path.CloseFigure();
                g.DrawPath(shadow,path);
                g.DrawPath(stroke,path);
                g.FillPath(fill,path);
            }
            g.Restore(state);
            int bx = dx > 0 ? 14 : -58, by = dy > 0 ? 15 : -33;
            if (x+bx < 0 || y+by < 0 || x+bx+44 > Width/scale || y+by+18 > Height/scale) return;
            using (var badge = new GraphicsPath())
            using (var color = new SolidBrush(blue))
            using (var font = new Font("Segoe UI",10.5f,FontStyle.Bold,GraphicsUnit.Pixel))
            using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center }) {
                badge.AddArc(bx,by,18,18,90,180);
                badge.AddArc(bx+26,by,18,18,270,180);
                badge.CloseFigure();
                g.FillPath(color,badge);
                g.DrawPath(Pens.White,badge);
                g.DrawString("Докки",font,Brushes.White,new RectangleF(bx,by,44,18),format);
            }
        }
        bool Render(double ms) {
            using (var bitmap = new Bitmap(Width, Height, PixelFormat.Format32bppPArgb)) {
                using (var g = Graphics.FromImage(bitmap)) Draw(g,ms);
                IntPtr dc = CreateCompatibleDC(IntPtr.Zero);
                if (dc == IntPtr.Zero) return false;
                IntPtr handle = IntPtr.Zero, old = IntPtr.Zero;
                try {
                    handle = bitmap.GetHbitmap(Color.FromArgb(0));
                    old = SelectObject(dc,handle);
                    if (old == IntPtr.Zero) return false;
                    var blend = new Blend { Alpha = (byte)(255*Math.Min(1,Math.Max(0,(3000-ms)/380))), Format = 1 };
                    Point pos = Location, origin = Point.Empty;
                    Size size = Size;
                    return UpdateLayeredWindow(Handle,IntPtr.Zero,ref pos,ref size,dc,ref origin,0,ref blend,2);
                } finally {
                    if (old != IntPtr.Zero) SelectObject(dc,old);
                    if (handle != IntPtr.Zero) DeleteObject(handle);
                    DeleteDC(dc);
                }
            }
        }
        bool Place() {
            Rect current;
            int owner;
            GetWindowThreadProcessId(target, out owner);
            if (owner != pid || !IsWindowVisible(target) || IsIconic(target) ||
                !GetWindowRect(target, out current) || !bounds.Equals(current)) return false;
            // располагаем сразу над целью, в том же слое окон
            IntPtr above = GetWindow(target,3);
            if (above == Handle) {
                if (IsWindowVisible(Handle)) return true;
                above = GetWindow(Handle,3);
            }
            if (above == IntPtr.Zero && (GetWindowLong(target,-20) & 8) != 0) above = new IntPtr(-1);
            const uint noActivate = 0x10, showWindow = 0x40, noOwnerZOrder = 0x200;
            return SetWindowPos(Handle,above,Left,Top,Width,Height,noActivate | showWindow | noOwnerZOrder);
        }
        public string Animate() {
            if (GetAncestor(WindowFromPoint(screenPoint),2) != target) return "occluded";
            if (!Render(0) || !Place() || !IsWindowVisible(Handle)) return "hidden";
            Reply(new { ok = true, cursor = "point" });
            try {
                var clock = Stopwatch.StartNew();
                double check = 0;
                while (clock.ElapsedMilliseconds < 3000) {
                    double ms = clock.Elapsed.TotalMilliseconds;
                    if (ms >= check) {
                        if (!Place()) break;
                        check = ms+90;
                    }
                    bool idle = ms > 750 && ms < 2600;
                    if (!idle && !Render(ms)) break;
                    System.Windows.Forms.Application.DoEvents();
                    System.Threading.Thread.Sleep(idle ? 80 : 16);
                }
            } catch (Exception) { /* действие уже завершено и подтверждено */ }
            return null;
        }
    }

    static AutomationElement FindElement(AutomationElement root, System.Windows.Point point, int pid) {
        var walker = TreeWalker.RawViewWalker;
        var current = root;
        int budget = 1200;
        for (int level=0; level<48; level++) {
            AutomationElement match = null;
            for (var child=walker.GetFirstChild(current); child!=null; child=walker.GetNextSibling(child)) {
                if (--budget < 0) throw new InvalidOperationException();
                var info = child.Current;
                if (info.IsOffscreen || !info.BoundingRectangle.Contains(point)) continue;
                if (match != null || info.ProcessId != pid || info.IsPassword || !info.IsEnabled)
                    throw new InvalidOperationException();
                match = child;
            }
            if (match == null && current != root) return current;
            if (match == null) break;
            current = match;
        }
        throw new InvalidOperationException();
    }

    static void Run(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        if (args[0] == "native-windows") {
            var items = new List<object>();
            EnumWindows(delegate(IntPtr h, IntPtr extra) {
                try {
                    int id;
                    string name = App(h, out id);
                    items.Add(new { app = name, pid = id, window = h.ToInt64().ToString() });
                } catch (Exception) { }
                return items.Count < 80;
            }, IntPtr.Zero);
            Reply(new { ok = true, windows = items });
            return;
        }
        IntPtr hwnd = new IntPtr(long.Parse(args[1]));
        int pid;
        Rect box;
        if (App(hwnd, out pid) != args[3] || pid.ToString() != args[2] || !GetWindowRect(hwnd, out box))
            throw new InvalidOperationException();
        int w = box.Right - box.Left, hgt = box.Bottom - box.Top;
        if (w < 40 || hgt < 40 || (long)w * hgt > 24000000) throw new InvalidOperationException();
        string digest;
        using (var bmp = new Bitmap(w, hgt, PixelFormat.Format24bppRgb))
        using (var ms = new MemoryStream()) {
            using (var g = Graphics.FromImage(bmp)) {
                var dc = g.GetHdc();
                try { if (!PrintWindow(hwnd, dc, 2)) throw new InvalidOperationException(); }
                finally { g.ReleaseHdc(dc); }
            }
            int checkPid;
            if (App(hwnd, out checkPid) != args[3] || checkPid != pid) throw new InvalidOperationException();
            // аппаратные поверхности иногда дают пустой кадр при успешном PrintWindow
            bool blank = true;
            Color sample = bmp.GetPixel(0,0);
            for (int y=0; y<hgt && blank; y+=Math.Max(1,hgt/64))
                for (int x=0; x<w; x+=Math.Max(1,w/64))
                    if (bmp.GetPixel(x,y) != sample) { blank = false; break; }
            if (blank) throw new InvalidOperationException();
            bmp.Save(ms, ImageFormat.Png);
            using (var sha = SHA256.Create())
                digest = BitConverter.ToString(sha.ComputeHash(ms.ToArray())).Replace("-", "").ToLowerInvariant();
            if (args[0] == "native-view") {
                using (var output = new FileStream(args[4], FileMode.CreateNew)) ms.WriteTo(output);
                Reply(new { ok = true, digest = digest });
                return;
            }
            Rect current;
            if (args[4] != digest || !GetWindowRect(hwnd, out current) || !box.Equals(current))
                throw new InvalidOperationException();
            int xPos = int.Parse(args[5]), yPos = int.Parse(args[6]);
            if (xPos < 0 || yPos < 0 || xPos > 999 || yPos > 999) throw new InvalidOperationException();
            var point = new System.Windows.Point(box.Left + w*xPos/1000.0, box.Top + hgt*yPos/1000.0);
            var root = AutomationElement.FromHandle(hwnd);
            var target = FindElement(root, point, pid);
            if (target.Current.ProcessId != pid || target.Current.IsPassword || !target.Current.IsEnabled)
                throw new InvalidOperationException();
            var ancestor = target;
            for (int i=0; i<64 && ancestor != null && !Automation.Compare(root, ancestor); i++)
                ancestor = TreeWalker.RawViewWalker.GetParent(ancestor);
            if (ancestor == null || !Automation.Compare(root, ancestor)) throw new InvalidOperationException();
            if (!GetWindowRect(hwnd, out current) || !box.Equals(current) ||
                !target.Current.BoundingRectangle.Contains(point) || target.Current.IsPassword ||
                App(hwnd, out checkPid) != args[3] || checkPid != pid) throw new InvalidOperationException();
            if (args[0] == "native-click") {
                var invoke = (InvokePattern)target.GetCurrentPattern(InvokePattern.Pattern);
                var button = StandardControl(target, hwnd, pid, point, false);
                if (button != null) button.accDoDefaultAction(0);
                else invoke.Invoke();
            } else if (args[0] == "native-fill" && target.Current.ControlType == ControlType.Edit) {
                string text;
                using (var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
                    text = reader.ReadToEnd();
                var value = (ValuePattern)target.GetCurrentPattern(ValuePattern.Pattern);
                if (value.Current.IsReadOnly || value.Current.Value != "") throw new InvalidOperationException();
                var field = StandardControl(target, hwnd, pid, point, true);
                if (field != null) {
                    if (field.get_accValue(0) != "") throw new InvalidOperationException();
                    field.set_accValue(0, text);
                } else value.SetValue(text);
            } else throw new InvalidOperationException();
            string cursor;
            try {
                using (var pointer = new Pointer(hwnd, new Point((int)point.X,(int)point.Y), box, pid))
                    cursor = pointer.Animate();
            } catch (Exception) {
                cursor = "hidden";
            }
            if (cursor != null) Reply(new { ok = true, cursor = cursor });
        }
    }
    [STAThread]
    static void Main(string[] args) {
        try { Run(args); }
        catch (Exception) { Reply(new { ok = false, error = "Проверьте видимость окна, элемент и получите свежий снимок" }); }
    }
}
