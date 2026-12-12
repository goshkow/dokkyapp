import threading

import pytest

import koddi.storage.db as storage
from koddi.computer_use import macos_permissions as perms


@pytest.fixture
def mac(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "perms.sqlite3")
    storage.init_db()
    monkeypatch.setattr(perms.sys, "platform", "darwin")
    calls = []
    state = {"granted": False, "grant_after": None, "polls": 0}

    def granted(kind):
        state["polls"] += 1
        if state["grant_after"] is not None and state["polls"] > state["grant_after"]:
            state["granted"] = True
        return state["granted"]

    monkeypatch.setattr(perms, "granted", granted)
    monkeypatch.setattr(perms, "_reset", lambda kind: calls.append(("reset", kind)))
    monkeypatch.setattr(perms, "_prompt", lambda kind: calls.append(("prompt", kind)))
    monkeypatch.setattr(perms, "_open_settings", lambda kind: calls.append(("settings", kind)))
    monkeypatch.setattr(perms, "POLL_SECONDS", 0)
    return calls, state


def fake_clock(step=1.0):
    now = [0.0]

    def clock():
        now[0] += step
        return now[0]

    return clock


def test_granted_means_nothing_to_ask(mac):
    calls, state = mac
    state["granted"] = True
    assert perms.ensure("accessibility", threading.Event())
    assert calls == []


def test_first_ask_resets_old_record_and_shows_macos_prompt(mac):
    calls, state = mac
    state["grant_after"] = 3
    assert perms.ensure("accessibility", threading.Event(), clock=fake_clock())
    assert calls == [("reset", "accessibility"), ("prompt", "accessibility")]


def test_next_asks_open_settings_without_reset(mac):
    calls, _ = mac
    assert not perms.ensure("accessibility", threading.Event(), wait=3, clock=fake_clock())
    calls.clear()
    assert not perms.ensure("accessibility", threading.Event(), wait=3, clock=fake_clock())
    assert calls == [("prompt", "accessibility"), ("settings", "accessibility")]


def test_stop_ends_the_wait(mac):
    stop = threading.Event()
    stop.set()
    assert not perms.ensure("screen_recording", stop, wait=1000, clock=fake_clock())


def test_other_platforms_need_nothing(monkeypatch):
    monkeypatch.setattr(perms.sys, "platform", "win32")
    assert perms.granted("accessibility")
    assert perms.ensure("accessibility", threading.Event())
