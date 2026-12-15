"""Время от выбора строки до отрисовки истории в Chromium. Собранный клиент и изолированные ответы API."""

import argparse
import json
from pathlib import Path
from statistics import median

import ui_testkit
from smoke_next import development_api, open_project

INIT = """
const fetchOriginal = window.fetch;
window.fetch = async (...args) => {
  const path = String(args[0]);
  if (/chats\\/1\\/(plan|changes|coding-session)/.test(path)) await new Promise(resolve => setTimeout(resolve, 750));
  if (/chats\\/1\\/(messages|turn)([?]|$)/.test(path)) await new Promise(resolve => setTimeout(resolve, 210));
  return fetchOriginal(...args);
};
"""


def run(build, repeat, active=False):
    ui_testkit.WEB_NEXT = build
    api = development_api()
    page_data = api.extra["/api/chats/1/messages"]("GET", "", None, {})
    page_data[:0] = [{"id": n - 40, "role": "user" if n % 2 else "assistant",
                      "content": ("История **длинного диалога**. " * 25) + str(n),
                      "metadata": {}} for n in range(36)]
    if active:
        api.extra["/api/chats/1/turn"] = lambda *_: {"active": True, "turn": {"id": 9, "status": "running"}}
    stream = """
    if (path.includes('/chats/1/turn/events')) {
      window.attached = (window.attached || 0) + 1;
      return new Response(new ReadableStream({
        start(c) { args[1].signal.addEventListener('abort', () => c.error(new DOMException('abort','AbortError')), { once:true }); }
      }), {headers: {'Content-Type':'text/event-stream'}});
    }
    """
    init = INIT.replace("return fetchOriginal", stream + "return fetchOriginal") if active else INIT
    with ui_testkit.browser_page(api, init_script=init) as page:
        page.wait_for_selector("#prompt")
        open_project(page)
        times = []
        for i in range(repeat + 1):
            value = page.evaluate("""() => new Promise(resolve => {
                const row = document.querySelector('.chat-row[data-chat-id="1"] .chat-item');
                const start = performance.now();
                const tick = () => {
                  const feed = document.querySelector('#feed');
                  if (feed?.querySelector('.code-block') && feed.innerText.includes('таймере')) {
                    requestAnimationFrame(() => resolve(Math.round(performance.now()-start)));
                  } else if (performance.now()-start > 8000) resolve(null);
                  else requestAnimationFrame(tick);
                };
                row.click();
                requestAnimationFrame(tick);
            })""")
            if value is None:
                raise RuntimeError("История не появилась")
            times.append(value)
            page.wait_for_selector('#feed[aria-busy="false"]')
            if active:
                page.wait_for_function(f"window.attached >= {i+1}")
            page.wait_for_timeout(800)
            page.locator('.chat-row[data-chat-id="2"] .chat-item').click()
            page.wait_for_function("!document.querySelector('#feed .code-block') && document.querySelector('#feed[aria-busy=false]')")
            page.wait_for_timeout(250)
        if page.errors:
            raise RuntimeError(str(page.errors)[:200])
    return {"active": active, "first_ms": times[0], "reopen_ms": times[1:], "median_reopen_ms": median(times[1:]),
            "messages": len(page_data), "history_delay_ms": 210, "panel_delay_ms": 750}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--build", type=Path, default=ui_testkit.WEB_NEXT)
    parser.add_argument("--repeat", type=int, default=5, choices=range(1, 21))
    parser.add_argument("--active", action="store_true")
    args = parser.parse_args()
    print(json.dumps(run(args.build.resolve(), args.repeat, args.active)))
