using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class WindowFixture : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            var p = base.CreateParams;
            p.ExStyle |= 0x08000000;
            return p;
        }
    }

    WindowFixture(string folder, bool cover) {
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.None;
        ClientSize = new Size(480, 300);
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = cover ? Color.Gainsboro : Color.AliceBlue;
        var button = new Button { Bounds = new Rectangle(80, 48, 320, 54), Text = "Докки - тест" };
        var field = new TextBox { Bounds = new Rectangle(80, 145, 320, 28), Text = "" };
        var password = new TextBox { Bounds = new Rectangle(80, 220, 320, 28), UseSystemPasswordChar = true };
        Controls.AddRange(new Control[]{button,field,password});
        button.Click += delegate {
            button.Text = "Готово";
            File.WriteAllText(Path.Combine(folder, cover ? "wrong-window" : "clicked"), "ok");
        };
        field.TextChanged += delegate {
            File.WriteAllText(Path.Combine(folder, cover ? "wrong-window" : "text"), field.Text);
        };
        password.TextChanged += delegate { File.WriteAllText(Path.Combine(folder, "unsafe"), "error"); };
        Shown += delegate {
            File.WriteAllText(Path.Combine(folder, cover ? "cover" : "window"), Handle.ToInt64().ToString());
        };
        var timer = new Timer { Interval = 60000 };
        timer.Tick += delegate { Close(); };
        timer.Start();
    }

    [STAThread]
    static void Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        bool pair = args.Length == 2 && args[1] == "pair";
        var target = new WindowFixture(args[0], args.Length == 2 && !pair);
        if (pair) target.Shown += delegate { new WindowFixture(args[0], true).Show(); };
        Application.Run(target);
    }
}
