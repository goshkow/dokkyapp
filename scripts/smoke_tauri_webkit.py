"""Run Dokky's actual JS bridge and React bundle in WebKit with local fixtures.

Playwright supplies the browser, and a small stub supplies only the OS commands.
The native WKWebView and its Rust host are tested separately on a Mac.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import threading
from contextlib import contextmanager
from unittest.mock import patch

from playwright.sync_api import sync_playwright

import smoke_next
from ui_testkit import ROOT, browser_page

BRIDGE = (ROOT / "src-tauri/src/bridge.js").read_text(encoding="utf-8")
MAC_SCRIPT = """
if (self === top && location.hostname === '127.0.0.1' && location.pathname === '/ui/') {
    window.commands = [];
    window.__TAURI_INTERNALS__ = {
        async invoke(name, {action, data}) {
            if (name !== 'desktop') throw new Error('Unsupported command');
            window.commands.push(action);
            if (action === 'glass') window.lastGlass = data;
            if (action === 'frame') return {mode:'macos-native', maximized:false, visible:true};
            if (action === 'adjustWidth') return {left:0, right:0};
            return null;
        }
    };
}
""" + BRIDGE.replace("__DOKKY_CONFIG__", """{
    origin:location.origin, platform:'mac', role:'main', render:'gpu', glass:false
}""")


@contextmanager
def mac_page(api, *, init_script="", glass=False, **kwargs):
    source = MAC_SCRIPT
    if glass:
        source = source.replace("glass:false", "glass:true") + "\n" + (ROOT / "src-tauri/src/tuner.js").read_text(encoding="utf-8")
    with browser_page(api, webkit=True, init_script=source + "\n" + init_script, **kwargs) as page:
        page.set_default_timeout(12000)
        yield page
        page.wait_for_function("() => window.commands.includes('interactive')")
        assert page.evaluate("""() => {
            const root = document.documentElement;
            return root.classList.contains('platform-mac') &&
                root.dataset.captionMode === 'macos-native' &&
                root.dataset.windowControls === 'ready' &&
                !document.querySelector('.desktop-window-controls') &&
                window.commands.includes('ready') &&
                window.commands.indexOf('ready') < window.commands.indexOf('interactive');
        }""")
        for frame in page.frames[1:]:
            if "/app-surface" in frame.url:
                assert not frame.evaluate("!!(window.koddiDesktop || window.koddiWindowBridge)")
        assert not page.errors, page.errors[:2]


def scenario_glass():
    with mac_page(smoke_next.development_api(), glass=True) as page:
        page.locator("html.glass #composer").wait_for()
        page.set_viewport_size({"width": 1152, "height": 780})
        page.wait_for_function("""() => window.lastGlass?.enabled &&
            lastGlass.vw === innerWidth && lastGlass.vh === innerHeight &&
            ['composer', 'pill', 'product', 'mode'].every(id =>
                lastGlass.regions.some(r => r.id === id && r.r > 0)) &&
            lastGlass.regions.every(r => r.id && r.w > 0 && r.h > 0 &&
                [r.x, r.y, r.r].every(Number.isFinite))""")
        page.wait_for_timeout(1200)
        count = page.evaluate("window.commands.filter(c => c === 'glass').length")
        page.wait_for_timeout(550)
        assert page.evaluate("window.commands.filter(c => c === 'glass').length") == count
        page.evaluate("window.koddiTuneGlass()")
        panel = page.get_by_role("dialog", name="Настройка стекла")
        panel.get_by_role("button", name="Закрыть").click()
        panel.wait_for(state="hidden")
        smoke_next.open_chat(page)
        page.wait_for_function("""() => {
            const field = document.querySelector('#composer [data-field="live"]').getBoundingClientRect();
            const rect = lastGlass.regions.find(r => r.id === 'composer');
            return rect && Math.abs(rect.y - field.top) < 1 && field.top > innerHeight / 2;
        }""")
        assert page.evaluate("""() => {
            const box = selector => document.querySelector(selector).getBoundingClientRect();
            const controls = document.querySelectorAll('.composer-toolbar [data-glass]');
            return document.visibilityState === 'visible' &&
                box('.side-tiles').top >= box('.mode-switch').bottom + 8 &&
                box('.sidebar-scroll').top >= box('.side-tiles').bottom &&
                getComputedStyle(document.querySelector('.chat-edge-fade-bottom')).display === 'none' &&
                controls.length === 3 && [...controls].every(node => {
                    const box = node.getBoundingClientRect();
                    const r = lastGlass.regions.find(r => r.id === node.dataset.glass);
                    return r && Math.abs(r.x - box.left) < 1 && Math.abs(r.y - box.top) < 1 &&
                        Math.abs(r.w - box.width) < 1 && Math.abs(r.h - box.height) < 1;
                });
        }""")


def scenario_local_backend():
    """Verify both WebKit roles using real guarded routes and the production CSP."""
    with tempfile.TemporaryDirectory(prefix="dokky-webkit-") as profile:
        env = dict(os.environ, KODDI_DATA_DIR=profile, KODDI_INTERNAL_TEST="1",
                   DOKKY_SIDECAR="1", PYTHONPATH=str(ROOT / "backend"))
        env.pop("KODDI_PORT", None)
        with subprocess.Popen(
            [sys.executable, "-m", "koddi.desktop.sidecar", "--prefer-software"],
            env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        ) as child:
            timeout = threading.Timer(60, child.kill)
            timeout.start()
            try:
                session = json.loads(child.stdout.readline())
                assert json.loads(child.stdout.readline()) == {"action": "ready"}
                origin = f"http://127.0.0.1:{session['port']}"
                with sync_playwright() as pw:
                    browser = pw.webkit.launch(headless=True)
                    context = browser.new_context()
                    assert (context.request.get(origin + "/ui/")).status == 404
                    context.add_cookies([{
                        "name": "koddi_desktop_session", "value": session["key"],
                        "url": origin + "/", "httpOnly": True, "sameSite": "Strict",
                    }])
                    for role in ("main", "popup"):
                        page = context.new_page()
                        page.set_default_timeout(12000)
                        page.add_init_script(MAC_SCRIPT.replace("role:'main'", f"role:'{role}'"))
                        response = page.goto(origin + "/ui/" + ("?role=popup" if role == "popup" else ""))
                        assert response.ok
                        policy = response.header_value("content-security-policy") or page.locator(
                            'meta[http-equiv="Content-Security-Policy" i]'
                        ).get_attribute("content")
                        assert "script-src" in policy
                        if role == "main":
                            page.wait_for_function("() => window.commands.includes('interactive') && !!document.querySelector('#composer')")
                            child.stdin.write(b"interactive\n")
                            child.stdin.flush()
                        else:
                            page.wait_for_function("() => window.commands.includes('ready') && !!window.koddiRelayIn")
                            assert not page.evaluate("window.commands.includes('interactive')")
                        assert page.evaluate("async () => (await fetch('/api/health')).ok")
                        assert not page.evaluate("document.cookie.includes('koddi_desktop_session')")
                    browser.close()
                child.stdin.write(b"stop\n")
                child.stdin.flush()
                assert child.wait(timeout=15) == 0
            finally:
                timeout.cancel()
                if child.poll() is None:
                    child.kill()


def main():
    cases = {scenario.__name__.removeprefix("scenario_"): scenario for scenario in (
        scenario_local_backend, scenario_glass,
        smoke_next.scenario_boot_and_open, smoke_next.scenario_send_stream,
        smoke_next.scenario_cloud, smoke_next.scenario_cloud_send,
        smoke_next.scenario_history_anchor, smoke_next.scenario_cached_history,
        smoke_next.scenario_search, smoke_next.scenario_site_surface,
        smoke_next.scenario_live_stream, smoke_next.scenario_home_light,
    )}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", action="append", choices=cases)
    selected = parser.parse_args().case or cases
    failures = []
    with patch.object(smoke_next, "browser_page", mac_page):
        for name in selected:
            try:
                cases[name]()
            except Exception as exc:
                failures.append(exc)
                print("FAIL", name, type(exc).__name__, str(exc)[:280], flush=True)
            else:
                print("OK", name, flush=True)
    if failures:
        raise ExceptionGroup("WebKit scenarios", failures)


if __name__ == "__main__":
    main()
