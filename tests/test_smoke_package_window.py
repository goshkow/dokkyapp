import time
from types import SimpleNamespace

import pytest

pytest.importorskip("playwright.sync_api")
from scripts.smoke_package import wait_main_page


def test_main_page_after_popup():
    main = SimpleNamespace(url="about:blank")
    popup = SimpleNamespace(url="http://127.0.0.1:8000/ui/?role=popup")
    other = SimpleNamespace(url="http://127.0.0.1:9000/ui/")
    popup.wait_for_timeout = lambda _: setattr(main, "url", "http://127.0.0.1:8000/ui/#chat")
    context = SimpleNamespace(pages=[popup, other, main])
    assert wait_main_page(context, 8000, time.monotonic() + 1) is main


def test_missing_main_page():
    with pytest.raises(RuntimeError, match="ни одной страницы"):
        wait_main_page(SimpleNamespace(pages=[]), 8000, time.monotonic() + 1)
