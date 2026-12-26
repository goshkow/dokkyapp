"""Замер Докки в Windows на тестовых данных. Окно должно оставаться видимым."""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

from smoke_next import SITE, SURFACE_PAGE, cloud_api, development_api, open_project
from smoke_package import free_port, isolated_env, wait_api, wait_main_page

# измеряем фактические интервалы вызовов страницы. это не время показа кадра монитором
FRAMES = """action => new Promise(resolve => {
  const feed = document.querySelector('#feed');
  const input = document.querySelector('#prompt');
  const write = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  const bottom = feed ? feed.scrollHeight - feed.clientHeight : 0;
  let start, last, step = 0;
  const frames = [];
  if (action === 'typing') input.focus();
  function tick() {
    const t = performance.now();
    start ??= t;
    if (last) frames.push(t - last);
    last = t;
    const elapsed = t - start;
    if (elapsed >= 3000) return resolve(frames);
    const offset = (1 - Math.cos(elapsed / 3000 * Math.PI * 2)) / 2;
    if (action === 'scroll') feed.scrollTop = bottom - Math.min(5100, bottom) * offset;
    if (action === 'typing' && step <= elapsed / 35) {
      write.call(input, 'проверка текста '.repeat(12).slice(0, ++step));
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }
    if (action === 'site') {
      scrollTo(0, 10000 * offset);
      if (step <= elapsed / 70) {
        if (++step % 4 === 0) state.chats[4].working = !state.chats[4].working;
        parentPost({type: 'state', state});
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})"""

SITE_PAGE = SURFACE_PAGE.replace("type: 'hello'", "type: 'hello', features: ['side']").replace(
    "window.parentPost =",
    """for(let i = 0; i < 200; i++) state.chats.push({...state.chats[0], id: 100+i, group: 'recent', title: 'Обсуждение '+i});
    window.parentPost =""",
) + (
    "<style>body{color:white;font:16px/1.6 Arial;padding:0 12% 0 30%}"
    "textarea{position:fixed;bottom:15px;left:30%;width:58%;height:65px;"
    "backdrop-filter:blur(14px) saturate(130%);background:#3338;border-radius:20px}</style>"
    + ("<h2>Проверка прокрутки</h2><p>" + "Сообщение в Докки. " * 30 + "</p>") * 100
    + "<textarea></textarea>"
)


def history(cloud):
    api = cloud_api() if cloud else development_api()
    messages = []
    for i in range(60):
        answer = (
            f"## Шаг {i + 1}\n\n"
            + "Сравните **результаты** при одинаковых настройках и *посмотрите* время кадра. " * 7
            + "\n\n- первый\n- второй\n\n```python\nfor i in range(10):\n    print(i)\n```\n\nИтог готов."
        )
        for j, role in enumerate(("user", "assistant")):
            key = 2 * i + j + 1
            message = {
                "id": f"msg_{key}" if cloud else key, "role": role, "status": "completed",
                "content": answer if j else f"Расскажи о способах ускорения программы {i + 1}",
                "created_at": f"2026-10-17T10:{i:02}:0{j}+00:00",
            }
            if cloud:
                message.update(attachments=[], artifacts=[], citations=[], activity=[])
            else:
                meta = {"turn_id": i + 1}
                if j:
                    meta.update(channel="final", status="completed", sequence=9, turn={"id": i + 1, "status": "completed", "timeline": []})
                message["metadata"] = meta
            messages.append(message)
    if cloud:
        api.extra["/api/dokky/cloud/chats/chat_1/messages"] = lambda *_: {"items": messages, "next_cursor": None}
    else:
        api.extra["/api/chats/1/messages"] = lambda *_: messages
    return api


def measure(cdp, action, run):
    def metrics():
        return {entry["name"]: entry["value"] for entry in cdp.send("Performance.getMetrics")["metrics"]}

    before = metrics()
    start = time.monotonic()
    frames = run()
    duration = time.monotonic() - start
    after = metrics()
    result = {"ms": round(duration * 1000), "layouts": after["LayoutCount"] - before["LayoutCount"]}
    for key in ("ScriptDuration", "LayoutDuration", "RecalcStyleDuration", "TaskDuration"):
        result[key] = round(1000 * (after[key] - before[key]))
    if frames is not None:
        frames.sort()
        result.update(
            frames=len(frames), over50=sum(t > 50 for t in frames),
            p50=round(frames[math.ceil(0.5 * len(frames)) - 1], 1),
            p95=round(frames[math.ceil(0.95 * len(frames)) - 1], 1), max=round(frames[-1], 1),
        )
    print(action, result, flush=True)
    return result


def scenario(page, cdp, mode, output, rate):
    site = mode == "site"
    cloud = mode == "chat"
    api = cloud_api() if site else history(cloud)
    if site:
        api.extra["/api/dokky/surface"] = lambda *_: {"available": True, "url": SITE + "/app-surface", "origin": SITE, "release": "r1", "host_id": "me"}
        api.extra["/api/dokky/surface/session"] = lambda *_: {"token": "dks1.test", "expires_in": 900}
        page.route(SITE + "/app-surface**", lambda route: route.fulfill(content_type="text/html", body=SITE_PAGE))
    page.route("**/api/**", api.handle)
    page.evaluate("scope => localStorage.setItem('koddi-product-scope', scope)", api.scope)
    page.reload(wait_until="load")
    page.wait_for_timeout(1400)
    assert page.evaluate("document.visibilityState === 'visible' && !!window.koddiDesktop")
    results = {}
    if site:
        page.wait_for_selector(".site-surface[data-status=ready]")
        target = page.frame(url=lambda url: url.startswith(SITE + "/app-surface"))
        assert target and target.evaluate("document.visibilityState === 'visible'")
    else:
        if not cloud:
            open_project(page)

        def enter():
            page.click("text=Машины Атом" if cloud else "text=Фризы при возврате из фона")
            page.wait_for_function("() => document.querySelectorAll('article.message').length === 120")

        results["open"] = measure(cdp, mode + ".open", enter)
        target = page
    page.wait_for_timeout(1600)
    if not site:
        gap = page.locator("#feed").evaluate("f => f.scrollHeight - f.scrollTop - f.clientHeight")
        assert abs(gap) <= 2, f"{mode}: last message is {gap}px below the viewport"
    page.screenshot(path=str(output / (mode + ".png")))
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": rate})
    for action in (["site"] if site else ["scroll", "typing"]):
        name = "updates" if site else action
        results[name] = measure(cdp, mode + "." + name, lambda: target.evaluate(FRAMES, action))
        page.wait_for_timeout(350)
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": 1})
    page.unroute_all()
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path, nargs="?", help="DokkyApp.exe (без пути запускается код из репозитория)")
    parser.add_argument("--rate", type=int, choices=range(1, 9), default=1, help="замедление CPU в Chromium для прокрутки и ввода")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--software", action="store_true", help="программный Direct3D 11 (WARP)")
    modes.add_argument("--safe", action="store_true", help="без аппаратного ускорения и Direct3D")
    args = parser.parse_args()
    if os.name != "nt" or (args.exe and not args.exe.is_file()):
        parser.error("Нужна Windows и корректный путь к сборке, если он задан")
    root = Path(__file__).resolve().parents[1]
    command = [args.exe.resolve()] if args.exe else [sys.executable, "-m", "koddi.desktop.web_host"]
    output = Path(tempfile.mkdtemp(prefix="dokky-ui-bench-"))
    print(output, flush=True)
    port, debug = free_port(), free_port()
    env = isolated_env(output, "profile", port, debug)
    if not args.exe:
        env["PYTHONPATH"] = str(root / "backend")
    if args.software:
        if args.exe:
            env["KODDI_WEBENGINE_GPU"] = "0"
        else:
            command.append("--prefer-software")
    if args.safe:
        env["KODDI_RENDERER"] = "safe"
    with (output / "window.log").open("wb") as log:
        proc = subprocess.Popen(command, cwd=args.exe.resolve().parent if args.exe else root, env=env, stdout=log, stderr=log)
        try:
            wait_api(proc, f"http://127.0.0.1:{port}", output)
            with sync_playwright() as pw:
                browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{debug}", no_defaults=True)
                page = wait_main_page(browser.contexts[0], port, time.monotonic() + 60)
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.wait_for_function("() => document.documentElement.dataset.windowControls === 'ready' && !!document.querySelector('#composer')")
                page.evaluate("""async () => {
                  const r = await fetch('/api/settings', {method:'PUT', headers:{'Content-Type':'application/json'}, body:'{"close_to_tray":false}'});
                  if (!r.ok) throw new Error('Не удалось настроить выход');
                }""")
                cdp = page.context.new_cdp_session(page)
                cdp.send("Performance.enable")
                gpu = browser.new_browser_cdp_session().send("SystemInfo.getInfo")["gpu"]
                report = {
                    "rate": args.rate, "viewport": page.evaluate("[innerWidth, innerHeight, devicePixelRatio]"),
                    "renderer": gpu["auxAttributes"].get("glRenderer"), "compositing": gpu["featureStatus"].get("gpu_compositing"),
                }
                print(report, flush=True)
                if not args.exe and (args.software or args.safe):
                    assert page.evaluate("document.documentElement.classList.contains('software-rendering')")
                    assert page.locator("#composer .composer-field").first.evaluate("n => getComputedStyle(n).backdropFilter === 'none'")
                for mode in ("chat", "development", "site"):
                    report[mode] = scenario(page, cdp, mode, output, args.rate)
                assert not errors, errors
                page.locator('[data-window-action="close"]').click()
                assert proc.wait(timeout=20) == 0
                (output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=15)


if __name__ == "__main__":
    main()
