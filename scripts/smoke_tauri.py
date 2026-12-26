"""Проверка настоящего окна WebView2 в одноразовом профиле без обращения к аккаунту."""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from playwright.sync_api import sync_playwright

from smoke_package import free_port, isolated_env, wait_api, wait_main_page
from smoke_tauri_ready import check_pending, wait_ready


def check_worker(exe, out, env):
    worker = exe.with_name("dokky-backend.exe")
    if not worker.is_file():
        return
    assert not (exe.parent / "PySide6").exists()
    pdf = subprocess.run([worker, "--read-pdf"], input=b"invalid pdf", env=env,
                         timeout=30, capture_output=True, check=True)
    assert json.loads(pdf.stdout)["status"] == "broken"
    profile = out / "newer"
    profile.mkdir()
    (profile / "newest-version").write_text("999.0.0")
    control = subprocess.run(
        [worker], input=b"", env=dict(env, KODDI_DATA_DIR=str(profile), DOKKY_SIDECAR="1"),
        timeout=30, capture_output=True, check=True,
    )
    assert json.loads(control.stdout) == {"error": "newer"}
    assert [entry.name for entry in profile.iterdir()] == ["newest-version"]
    print("PDF worker, newer profile guard OK", flush=True)
    check_pending(worker, out, env)


def check_caption(page, pid):
    """Test WM_NCHITTEST at the actual three rendered button centres.

    Send only to this test's main HWND, without moving the system pointer.
    """
    import ctypes as c
    from ctypes import wintypes as w

    user = c.WinDLL("user32", use_last_error=True)
    user.SetThreadDpiAwarenessContext.restype = c.c_void_p
    previous = user.SetThreadDpiAwarenessContext(c.c_void_p(-4))  # per-monitor V2
    windows = []

    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def find_main(hwnd, _):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(hwnd, c.byref(owner))
        if owner.value == pid and user.IsWindowVisible(hwnd):
            rect = w.RECT()
            user.GetClientRect(hwnd, c.byref(rect))
            windows.append((rect.right * rect.bottom, hwnd))
        return True

    try:
        user.EnumWindows(find_main, 0)
        hwnd = w.HWND(max(windows)[1])
        for expected in [True, False]:
            origin = w.POINT()
            assert user.ClientToScreen(hwnd, c.byref(origin))
            points = page.locator(".desktop-window-controls button").evaluate_all("""buttons =>
                buttons.map(b => {
                    const r = b.getBoundingClientRect();
                    return [b.dataset.windowAction, Math.round((r.x+r.width/2)*devicePixelRatio),
                        Math.round((r.y+r.height/2)*devicePixelRatio)];
                })""")
            assert len(points) == 3
            maximize = None
            for name, x, y in points:
                pos = ((origin.y + y) & 0xffff) << 16 | ((origin.x + x) & 0xffff)
                hit = c.c_size_t()
                assert user.SendMessageTimeoutW(hwnd, 0x84, 0, pos, 2, 2000, c.byref(hit))
                assert (hit.value == 9) == (name == "maximize"), (name, hit.value)
                if name == "maximize":
                    maximize = pos
            assert maximize is not None
            assert user.PostMessageW(hwnd, 0xa1, 9, maximize)
            assert user.PostMessageW(hwnd, 0xa2, 9, maximize)
            page.wait_for_function("""expected => window.__TAURI_INTERNALS__.invoke(
                'desktop', {action:'frame', data:null}).then(frame => frame.maximized === expected)
            """, arg=expected, timeout=5000)
            page.wait_for_timeout(250)
        print("Native maximize hit test, maximize and restore OK", flush=True)
    finally:
        if previous:
            user.SetThreadDpiAwarenessContext(c.c_void_p(previous))


def check_other_profile(exe, env):
    profile = Path(env["KODDI_DATA_DIR"]).with_name("other-profile")
    other = dict(env, KODDI_DATA_DIR=str(profile), KODDI_PORT=str(free_port()))
    other.pop("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", None)
    with subprocess.Popen([exe, "--prefer-software"], cwd=exe.parent, env=other) as child:
        try:
            wait_api(child, f"http://127.0.0.1:{other['KODDI_PORT']}", profile.parent)
            wait_ready(profile, child.pid, timeout=30)
            assert (profile / "WebView2").is_dir()
            (profile / "dokky-quit.signal").touch()
            assert child.wait(timeout=20) == 0
        finally:
            if child.poll() is None:
                child.terminate()
    assert not (profile / "render-starting").exists()
    print("Independent profile opened and closed OK", flush=True)


def check_window(page, proc, exe, env, profiles=False):
    check_caption(page, proc.pid)
    # One native animation and an immediate reset should return to the same width.
    initial = page.evaluate("innerWidth")
    result = page.evaluate("""() => window.__TAURI_INTERNALS__.invoke('desktop', {
        action: 'adjustWidth', data:{delta:36,side:'right',ms:200}
    })""")
    growth = result.get("left", 0) + result.get("right", 0)
    if growth > 2:
        page.wait_for_function("target => innerWidth >= target-1", arg=initial + growth, timeout=3000)
        page.wait_for_timeout(250)
        for side in ("left", "right"):
            if result[side]:
                page.evaluate("""data => window.__TAURI_INTERNALS__.invoke('desktop',
                    {action:'adjustWidth',data})""", {"delta": -result[side], "side": side, "ms": 0})
        page.wait_for_function("target => Math.abs(innerWidth-target)<=1", arg=initial, timeout=3000)
    assert page.evaluate("""async () => (await fetch('/api/settings', {
        method:'PUT', headers:{'Content-Type':'application/json'}, body:'{"close_to_tray":true}'
    })).ok""")
    def await_visibility(visible):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            status = page.evaluate("""async () => {
                const frame = await window.__TAURI_INTERNALS__.invoke('desktop',{action:'frame',data:null});
                return [frame.visible, !document.documentElement.hasAttribute('data-native-hidden')];
            }""")
            if status == [visible, visible]:
                return
            time.sleep(.15)
        raise AssertionError((visible, status))

    page.locator('[data-window-action="close"]').click()
    await_visibility(False)
    if profiles and exe.with_name("dokky-backend.exe").is_file():
        check_other_profile(exe, env)
        await_visibility(False)
    assert proc.poll() is None
    subprocess.run([exe, "--prefer-software"], cwd=exe.parent, env=env, check=True, timeout=12)
    await_visibility(True)
    print("Tray, activation OK, growth", growth, flush=True)


def check_tray_panel(page, popup, out):
    page.evaluate("""async () => {
        const invoke = (action, data=null) => window.__TAURI_INTERNALS__.invoke('desktop',{action,data});
        await invoke('tray', {theme:'dark', plan:'Plus',window:{remaining:83,hours:5},
            total:{remaining:57}, chats:['question','working','done','done','done'].map((mark,i) =>
              ({id:i+1, title:['Проверка проекта','Карта проекта','Новый чат','График','Документы'][i],mark}))});
        await invoke('testTray');
    }""")
    popup.get_by_text("Открыть Докки").wait_for(timeout=5000)
    popup.wait_for_function("() => document.hasFocus()", timeout=5000)
    popup.screenshot(path=str(out / "tray.png"))
    popup.get_by_text("Ещё 2 чата").click(timeout=5000)
    popup.get_by_text("Документы", exact=True).wait_for(timeout=5000)
    popup.get_by_role("button", name="Закрыть", exact=True).click(timeout=5000)
    popup.locator(".dokky-tray").wait_for(state="hidden", timeout=5000)
    page.bring_to_front()
    print("Tray panel OK", flush=True)


def check_popup(page, popup):
    popup.wait_for_function("() => !!window.koddiRelayIn && !!window.koddiWindowBridge")
    assert not popup.evaluate("""async () => {
        try {
            await window.__TAURI_INTERNALS__.invoke('desktop', {action:'product',data:'chat'});
            return true;
        } catch { return false; }
    }""")
    page.evaluate("""() => {
      const bridge = window.koddiWindowBridge;
      bridge.popupOpen(JSON.stringify({id:9001, x:100,y:100,w:80,h:32,
        vw:innerWidth,vh:innerHeight, side:'below',align:'start'}));
      const content = {id:9001,owner:'main',html:'<button>Проверка меню</button>',
        role:'menu',className:'',minWidth:200,side:'below',root:{className:'desktop-window platform-win',
          style:'',data:{theme:'dark'}}};
      bridge.relay(JSON.stringify({k:'call', id:9001, to:'popup',from:'main',f:'popupShow',a:[content]}));
    }""")
    popup.get_by_text("Проверка меню").wait_for(timeout=5000)
    popup.wait_for_function("() => document.hasFocus()", timeout=5000)
    page.evaluate("""() => window.koddiWindowBridge.popupClose(JSON.stringify({id:9001}))""")
    page.bring_to_front()


def check_first_screen(page):
    """A failed request must show retry without reporting a successful update."""
    route = "**/api/dokky/session"
    page.add_init_script("""
        window.addEventListener('koddi:app-ready', () => {
            window.firstScreen = document.querySelector('#auth-login') ? 'login' : 'workspace';
        }, {once: true});
    """)
    page.route(route, lambda r: r.fulfill(status=503, json={"detail": "Temporary failure"}))
    try:
        page.reload()
        page.locator("#auth-retry").wait_for(timeout=15000)
        assert not page.evaluate("window.firstScreen")
        page.unroute(route)
        page.route(route, lambda r: r.fulfill(json={"authenticated": False, "internal_test": False}))
        page.locator("#auth-retry").click()
        page.wait_for_function("() => window.firstScreen === 'login'", timeout=10000)
        assert page.locator("#auth-login").is_enabled()
    finally:
        page.unroute(route)
    print("Failed boot, retry, signed-out window OK", flush=True)


def check_flows(page, errors):
    """Run the same React acceptance checks inside the packaged WebView2 with its CSP intact."""
    from contextlib import contextmanager
    from unittest.mock import patch

    import smoke_next

    check_first_screen(page)

    @contextmanager
    def native_page(api, *, init_script=None):
        page.route("**/api/**", api.handle)
        page.errors = errors
        page.evaluate("""scope => {
            localStorage.clear();
            localStorage.setItem('koddi-product-scope',scope);
        }""", api.scope)
        page.reload(wait_until="load")
        try:
            if init_script:
                # The stream mock wraps fetch before the first send. Limit it
                # to this document so later scenarios keep their real bridge.
                page.evaluate(init_script)
            yield page
        finally:
            page.unroute_all(behavior="wait")

    with patch.object(smoke_next, "browser_page", native_page):
        for scenario in (
            smoke_next.scenario_boot_and_open, smoke_next.scenario_send_stream,
            smoke_next.scenario_cloud, smoke_next.scenario_cloud_send,
            smoke_next.scenario_history_anchor, smoke_next.scenario_search,
            smoke_next.scenario_cached_history, smoke_next.scenario_live_stream,
        ):
            scenario()
            print("OK", scenario.__name__, flush=True)


def check(exe: Path, bench: bool, qt_benchmark: Path | None = None, rate: int = 1,
          after_crash=False, flows=False):
    out = Path(tempfile.mkdtemp(prefix="dokky-tauri-"))
    print(out, flush=True)
    port, debug = free_port(), free_port()
    if qt_benchmark:
        # Only the disposable benchmark fixture, never a user's WebEngine profile.
        assert qt_benchmark.name.startswith("dokky-ui-bench-") and (qt_benchmark / "report.json").is_file()
        db = Path("profile/webengine/storage/Local Storage/leveldb")
        raw = (qt_benchmark / db / "000003.log").read_bytes()
        port = int(re.search(rb"_http://127\.0\.0\.1:(\d+)\x00\x01koddi-product-scope", raw)[1])
        shutil.copytree(qt_benchmark / db, out / db)
    env = isolated_env(out, "profile", port, debug)
    if after_crash:
        profile = out / "profile"
        profile.mkdir(exist_ok=True)
        (profile / "render-starting").write_text("software 0")
    env.setdefault("DOKKY_PYTHON", sys.executable)
    check_worker(exe, out, env)
    env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = f"--remote-debugging-port={debug}"
    with (out / "window.log").open("wb") as log:
        proc = subprocess.Popen([exe, "--prefer-software"], cwd=exe.parent, env=env, stdout=log, stderr=log)
        try:
            wait_api(proc, f"http://127.0.0.1:{port}", out)
            devtools = f"http://127.0.0.1:{debug}"
            deadline = time.monotonic() + 30
            while proc.poll() is None and time.monotonic() < deadline:
                try:
                    if httpx.get(devtools + "/json/version", timeout=1, trust_env=False).is_success:
                        break
                except httpx.HTTPError:
                    pass
                time.sleep(.2)
            else:
                details = (out / "window.log").read_text(encoding="utf-8", errors="replace")
                raise RuntimeError(f"WebView2 did not start CDP (exit={proc.poll()}, "
                                   f"ready={(out / 'profile/updates/ready.json').exists()}). {details[-1000:]}")
            with sync_playwright() as pw:
                browser = pw.chromium.connect_over_cdp(devtools, no_defaults=True)
                context = browser.contexts[0]
                page = wait_main_page(context, port, time.monotonic()+15)
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.wait_for_load_state()
                page.wait_for_timeout(1200)
                print(page.evaluate("""() => ({
                  location: location.pathname, title:document.title, cls:document.documentElement.className,
                  ready:document.documentElement.dataset.windowControls, bridge:!!window.koddiWindowBridge,
                  tauri:!!window.__TAURI_INTERNALS__, text:document.body.innerText.slice(0,60)
                })"""), flush=True)
                assert page.evaluate("""() => window.__TAURI_INTERNALS__.invoke('desktop', {action:'frame',data:null})""")["mode"] == "windows-caption-glyph"
                page.wait_for_function("() => document.documentElement.dataset.windowControls === 'ready' && !!document.querySelector('#composer')", timeout=12000)
                assert page.locator(".desktop-window-controls button").count() == 3
                if exe.with_name("dokky-backend.exe").is_file():
                    wait_ready(out / "profile", proc.pid)
                if qt_benchmark:
                    assert page.evaluate("localStorage.getItem('koddi-open-projects')") == '["1","2"]'
                    print("Qt preferences OK", flush=True)
                assert not page.evaluate("document.cookie.includes('koddi_desktop_session')")
                check_window(page, proc, exe, env, profiles=flows)
                assert page.evaluate("""async () => (await fetch('/api/settings', {
                    method:'PUT', headers:{'Content-Type':'application/json'}, body:'{"close_to_tray":false}'
                })).ok""")
                assert not page.evaluate("document.documentElement.classList.contains('software-rendering')")
                gpu = browser.new_browser_cdp_session().send("SystemInfo.getInfo")["gpu"]
                renderer = gpu["auxAttributes"].get("glRenderer", "")
                print("Renderer", renderer, "viewport", page.evaluate("[innerWidth,innerHeight,devicePixelRatio]"), flush=True)
                mode = page.evaluate("document.documentElement.dataset.renderer")
                if after_crash:
                    assert mode == "safe"
                    assert gpu["featureStatus"]["gpu_compositing"].startswith("disabled")
                else:
                    assert mode == "software"
                    assert "Microsoft Basic Render Driver" in renderer or "WARP" in renderer, renderer
                popup = next(w for w in context.pages if "?role=popup" in w.url)
                page.screenshot(path=str(out / "startup.png"))
                if exe.parent.name == "debug":
                    check_tray_panel(page, popup, out)
                check_popup(page, popup)
                print("popup OK",flush=True)
                if flows:
                    check_flows(page, errors)
                if bench:
                    from benchmark_windows_ui import scenario

                    cdp = context.new_cdp_session(page)
                    cdp.send("Performance.enable")
                    print("CPU throttling", rate, flush=True)
                    report = {mode: scenario(page, cdp, mode, out, rate)
                              for mode in ("chat", "development", "site")}
                    (out / "report.json").write_text(json.dumps(report, indent=2))
                    frame = next(f for f in page.frames if "/app-surface" in f.url)
                    assert not frame.evaluate("""async () => {
                        if (window.koddiDesktop || window.koddiWindowBridge) return true;
                        if (!window.__TAURI_INTERNALS__) return false;
                        try {
                            await window.__TAURI_INTERNALS__.invoke('desktop',{action:'frame',data:null});
                            return true;
                        } catch { return false; }
                    }""")
                assert not errors, errors[:2]
                page.locator('[data-window-action="close"]').click()
                assert proc.wait(timeout=20) == 0
                assert not (out / "profile/render-starting").exists()
                print("OK",flush=True)
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe",type=Path)
    parser.add_argument("--bench", action="store_true")
    parser.add_argument("--rate", type=int, choices=range(1, 9), default=1)
    parser.add_argument("--qt-benchmark", type=Path)
    parser.add_argument("--after-crash", action="store_true", help="Имитировать незавершённый сеанс WARP")
    parser.add_argument("--flows", action="store_true", help="Отправка, поиск и история на тестовых данных")
    args = parser.parse_args()
    check(args.exe.resolve(), args.bench, args.qt_benchmark, args.rate, args.after_crash, args.flows)
