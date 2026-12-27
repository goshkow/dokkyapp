"""Интеграции с рабочим столом Linux через пользовательскую и системную шины D-Bus."""

import os
from pathlib import Path


def _call(bus, name, path, interface, method, signature, args, *, fds=False, chooser=False):
    # Модуль jeepney входит только в Linux-сборку.
    try:
        from jeepney import DBusAddress, HeaderFields, MatchRule, new_method_call
        from jeepney.io.blocking import open_dbus_connection
        from jeepney.wrappers import unwrap_msg

        message = new_method_call(DBusAddress(path, name, interface), method, signature, args)
        with open_dbus_connection(bus=bus, enable_fds=fds) as conn:
            if not chooser:
                return unwrap_msg(conn.send_and_get_reply(message, timeout=3))
            # Портал закрывает диалог при отключении вызывающего приложения.
            # Слушаем сигнал до отправки запроса, чтобы не потерять быстрый ответ.
            rule = MatchRule(type="signal", interface="org.freedesktop.portal.Request", member="Response")
            with conn.filter(rule) as signals:
                reply = unwrap_msg(conn.send_and_get_reply(message, timeout=3))
                response = conn.recv_until_filtered(signals, timeout=120)
                if (response.header.fields.get(HeaderFields.path) != reply[0]
                        or response.body[0] not in (0, 1)):  # 0 — открыто, 1 — пользователь отменил
                    raise OSError("Выбор приложения не удался")
                return reply
    except Exception as exc:
        # Отсутствие шины, сервиса или разрешения не должно останавливать приложение.
        raise OSError(f"Недоступен {interface}.{method}") from exc


def choose_application(target: Path) -> None:
    fd = os.open(target, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        _call("SESSION", "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
              "org.freedesktop.portal.OpenURI", "OpenFile", "sha{sv}",
              ("", fd, {"ask": ("b", True)}), fds=True, chooser=True)
    finally:
        os.close(fd)


def reveal(target: Path) -> None:
    _call("SESSION", "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1",
          "org.freedesktop.FileManager1", "ShowItems", "ass", ([target.as_uri()], ""))


def inhibit_idle():
    # logind освобождает запрет при закрытии дескриптора, в том числе при аварийном выходе.
    return _call("SYSTEM", "org.freedesktop.login1", "/org/freedesktop/login1",
                 "org.freedesktop.login1.Manager", "Inhibit", "ssss",
                 ("idle", "Докки", "Удалённое управление", "block"), fds=True)[0]


def power_source() -> str:
    name = "org.freedesktop.UPower"
    value = _call("SYSTEM", name, "/org/freedesktop/UPower",
                  "org.freedesktop.DBus.Properties", "Get", "ss", (name, "OnBattery"))[0]
    return "battery" if value == ("b", True) else "ac" if value == ("b", False) else "unknown"
