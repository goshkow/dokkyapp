import os
import sys
import tempfile
import threading
from pathlib import Path

import httpx
import pytest

from koddi import config
from koddi.desktop import autostart, session
from koddi.dokky import client, keychain

pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="Linux desktop")
REDIRECT = "http://127.0.0.1:8765/api/dokky/auth/callback"


def test_private_xdg_profile(tmp_path, monkeypatch):
    monkeypatch.delenv("KODDI_DATA_DIR")
    monkeypatch.delenv("KODDI_PORTABLE")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_DATA_HOME", "relative")
    assert config.data_dir() == tmp_path / ".local/share/dokky"
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    profile = tmp_path / "dokky"
    profile.mkdir()
    profile.chmod(0o755)
    assert config.data_dir() == profile
    assert profile.stat().st_mode & 0o777 == 0o700
    assert config.migrate_legacy_data() == []
    profile.rmdir()
    profile.symlink_to(tmp_path)
    with pytest.raises(PermissionError):
        config.data_dir()


def test_profile_activation_is_private_and_case_sensitive(tmp_path, monkeypatch):
    with tempfile.TemporaryDirectory(dir="/tmp") as runtime:
        monkeypatch.setenv("XDG_RUNTIME_DIR", runtime)
        monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path / "profile"))
        address = Path(session.activation_name())
        assert address.parent == Path(runtime)
        activated = threading.Event()
        with session.claim_profile(activated.set):
            assert session.claim_profile(lambda: None) is None
            assert activated.wait(2)
            monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path / "Profile"))
            assert session.activation_name() != str(address)
        assert not address.exists()


def test_autostart_installed_only(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    launcher = tmp_path / "dokky"
    monkeypatch.setattr(autostart, "LINUX_LAUNCHER", launcher)
    monkeypatch.setattr(autostart, "is_packaged_build", lambda: True)
    assert not autostart.available()
    with pytest.raises(ValueError):
        autostart.set_enabled(True)
    launcher.touch(mode=0o700)
    assert autostart.available() and not autostart.enabled()
    assert autostart.set_enabled(True) and autostart.enabled()
    entry = tmp_path / "autostart/com.goshkow.dokky.desktop"
    assert f"Exec={launcher}\n" in entry.read_text()
    assert not autostart.set_enabled(False)
    assert not entry.exists()


@pytest.mark.asyncio
async def test_keyring_unavailable_keeps_session_and_rejects_login(tmp_path, monkeypatch):
    monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", f"unix:path={tmp_path}/absent")
    account = client.DokkyClient(transport=httpx.MockTransport(lambda _: pytest.fail("OAuth requested")))
    account.store.path.write_bytes(b"existing-session")
    assert account.store.load() == {}
    with pytest.raises(client.DokkyError, match="Secret Service") as error:
        await account.begin(REDIRECT)
    assert error.value.code == "credentials_unavailable"
    assert account.login_status()["status"] == "error"
    with pytest.raises(client.DokkyError):
        account.store.save({"access_token": "do-not-save"})
    assert account.store.path.read_bytes() == b"existing-session"
    assert list(tmp_path.iterdir()) == [account.store.path]


def test_missing_collection_can_only_be_created_on_explicit_login(tmp_path, monkeypatch):
    from unittest.mock import Mock

    import secretstorage

    connection = Mock()
    existing = Mock(side_effect=RuntimeError("no default collection"))
    create = Mock()
    create.return_value.search_items.return_value = iter(())
    create.return_value.create_item.return_value.get_secret.return_value = b"x" * 32
    monkeypatch.setattr(secretstorage, "dbus_init", lambda: connection)
    monkeypatch.setattr(secretstorage, "get_collection_by_alias", existing)
    monkeypatch.setattr(secretstorage, "get_default_collection", create)
    with pytest.raises(keychain.KeychainUnavailable):
        keychain.linux_key(tmp_path, create=False)
    existing.assert_called_once_with(connection, "default")
    create.assert_not_called()
    assert keychain.linux_key(tmp_path, create=True) == b"x" * 32
    create.assert_called_once_with(connection)
    keychain.forget_cached_key()


@pytest.mark.skipif(os.getenv("DOKKY_TEST_SECRET_SERVICE") != "1", reason="Isolated CI keyring only")
@pytest.mark.asyncio
async def test_secret_service_login_and_reopen(tmp_path, monkeypatch):
    from koddi.storage import db

    monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "dokky.sqlite3")
    db.init_db()

    def server(request):
        if request.url.path == "/oauth/par":
            return httpx.Response(201, json={"request_uri": "urn:request:1"})
        if request.url.path == "/oauth/token":
            return httpx.Response(200, json={
                "access_token": "access-secret", "refresh_token": "refresh-secret",
                "expires_in": 900, "token_type": "Bearer",
            })
        assert request.url == client.API + "/bootstrap"
        assert request.headers["Authorization"] == "Bearer access-secret"
        return httpx.Response(200, json={"user": {"id": "test-linux"}})

    account = client.DokkyClient(transport=httpx.MockTransport(server))
    await account.begin(REDIRECT)
    await account.callback(code="one-time", state=account.pending["state"], issuer=client.ORIGIN)
    assert account.login_status()["status"] == "done"
    path = account.store.path
    assert path.stat().st_mode & 0o777 == 0o600
    assert not (tmp_path / keychain.KEY_FILE).exists()
    encrypted = path.read_bytes()
    assert b"access-secret" not in encrypted and b"refresh-secret" not in encrypted
    keychain.forget_cached_key()
    assert client.CredentialStore().load()["refresh_token"] == "refresh-secret"
    monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path / "other"))
    account.store.path.write_bytes(encrypted)
    assert account.store.load() == {}
    monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path))
    path.write_bytes(encrypted[:-1] + bytes([encrypted[-1] ^ 1]))
    assert account.store.load() == {}
    assert not path.exists()
