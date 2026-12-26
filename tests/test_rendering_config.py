import os
import sys

import pytest

from koddi.desktop import configure_webengine_rendering

KEYS = ("KODDI_RENDERER", "KODDI_WEBENGINE_GPU", "QTWEBENGINE_CHROMIUM_FLAGS", "QSG_RHI_BACKEND", "QSG_RHI_PREFER_SOFTWARE_RENDERER", "QT_QUICK_BACKEND")


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for key in KEYS:
        monkeypatch.delenv(key, raising=False)
    yield
    # функция меняет os.environ напрямую: после теста переменные не должны утекать в другие
    for key in KEYS:
        os.environ.pop(key, None)


def flags() -> list[str]:
    return os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "").split()


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
def test_gpu_mode_is_default_with_gpu_compositing():
    configure_webengine_rendering()
    assert os.environ["QSG_RHI_BACKEND"] == "d3d11"
    assert "--use-angle=d3d11" in flags()
    assert "--ignore-gpu-blocklist" not in flags()
    # композитинг процессором в одном потоке давал 50-60 мс на кадр: его в обычном режиме быть не должно
    assert "--disable-gpu-compositing" not in flags() and "--disable-gpu" not in flags()
    assert os.environ.get("QT_QUICK_BACKEND") != "software"


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
@pytest.mark.parametrize("value", ["0", "false", "off", "software"])
def test_software_mode_uses_warp_not_single_thread_compositing(monkeypatch, value):
    monkeypatch.setenv("KODDI_WEBENGINE_GPU", value)
    configure_webengine_rendering()
    # программный Direct3D 11 (WARP) и в Qt Quick, и в Chromium: многопоточно, видеокарта не нужна
    assert os.environ["QSG_RHI_BACKEND"] == "d3d11"
    assert os.environ["QSG_RHI_PREFER_SOFTWARE_RENDERER"] == "1"
    assert "--use-angle=d3d11-warp" in flags()
    assert "--disable-gpu-compositing" not in flags()
    assert os.environ.get("QT_QUICK_BACKEND") != "software"


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
def test_diagnostic_renderers(monkeypatch):
    monkeypatch.setenv("KODDI_RENDERER", "d3d11")
    configure_webengine_rendering()
    assert os.environ.pop("QSG_RHI_BACKEND") == "d3d11" and "--use-angle=d3d11" in flags()
    os.environ.pop("QTWEBENGINE_CHROMIUM_FLAGS", None)
    monkeypatch.setenv("KODDI_RENDERER", "opengl")
    configure_webengine_rendering()
    assert os.environ["QSG_RHI_BACKEND"] == "opengl" and "--use-angle=gl" in flags()


def test_safe_renderer_is_cpu_only(monkeypatch):
    monkeypatch.setenv("KODDI_RENDERER", "safe")
    configure_webengine_rendering()
    assert os.environ["QT_QUICK_BACKEND"] == "software"
    assert "--disable-gpu" in flags() and "--disable-gpu-compositing" in flags()
    assert "QSG_RHI_BACKEND" not in os.environ


def test_custom_flags_are_kept(monkeypatch):
    monkeypatch.setenv("QTWEBENGINE_CHROMIUM_FLAGS", "--custom-flag")
    configure_webengine_rendering()
    assert os.environ["QTWEBENGINE_CHROMIUM_FLAGS"].startswith("--custom-flag")


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
@pytest.mark.parametrize("flag", ["--use-angle=vulkan", "--use-gl=desktop", "--disable-gpu"])
def test_user_renderer_flags_win(monkeypatch, flag):
    monkeypatch.setenv("QTWEBENGINE_CHROMIUM_FLAGS", flag)
    monkeypatch.setenv("QSG_RHI_BACKEND", "opengl")
    configure_webengine_rendering()
    assert flags() == [flag]
    assert os.environ["QSG_RHI_BACKEND"] == "opengl"


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
def test_warp_keeps_software_adapter_when_compositing_is_disabled(monkeypatch):
    monkeypatch.setenv("QTWEBENGINE_CHROMIUM_FLAGS", "--disable-gpu-compositing")
    configure_webengine_rendering("software")
    assert flags() == ["--disable-gpu-compositing", "--use-angle=d3d11-warp"]
    assert os.environ["QSG_RHI_PREFER_SOFTWARE_RENDERER"] == "1"


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path))
    return tmp_path


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
def test_window_fallback_replaces_previous_backend(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "_ENV_BEFORE", dict.fromkeys(desktop._RENDER_KEYS))
    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: True)
    configure_webengine_rendering()
    assert desktop.prepare_window_rendering() == "gpu"
    assert flags() == ["--use-angle=d3d11"]
    assert desktop.prepare_window_rendering() == "software"
    assert flags() == ["--use-angle=d3d11-warp"]
    assert os.environ["QSG_RHI_PREFER_SOFTWARE_RENDERER"] == "1"
    assert desktop.prepare_window_rendering() == "safe"
    assert "QSG_RHI_PREFER_SOFTWARE_RENDERER" not in os.environ
    assert "QSG_RHI_BACKEND" not in os.environ
    assert "--disable-gpu" in flags() and not any(value.startswith("--use-angle") for value in flags())


def test_crash_before_window_falls_back_step_by_step(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: True)
    assert desktop._launch_mode("gpu") == "gpu"
    # окно не загрузилось, отметка осталась: следующий запуск без видеокарты
    assert desktop._launch_mode("gpu") == "software"
    assert desktop.auto_render_mode() == "software"
    assert desktop._launch_mode("gpu") == "safe"
    assert desktop._launch_mode("gpu") == "safe"


def test_clean_exit_keeps_mode(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: True)
    for _ in range(3):
        assert desktop._launch_mode("gpu") == "gpu"
        desktop.clear_render_mark()
    assert desktop.auto_render_mode() == ""


def test_no_direct3d11_starts_without_gpu(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: False)
    assert desktop._launch_mode("gpu") == "software"
    desktop.clear_render_mark()
    assert desktop._launch_mode("gpu") == "software"


def test_user_choice_clears_automatic_fallback(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: True)
    desktop._launch_mode("gpu")
    desktop._launch_mode("gpu")
    assert desktop.auto_render_mode() == "software"
    desktop.save_render_mode("gpu")
    assert desktop.auto_render_mode() == ""


def test_window_setup_skipped_off_windows_and_with_manual_override(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setenv("KODDI_RENDERER", "d3d11")
    assert desktop.prepare_window_rendering() == ""
    assert not desktop.startup_mark_file().exists()


def test_second_instance_does_not_count_as_crash(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: True)
    desktop.startup_mark_file().write_text("gpu 4242", encoding="utf-8")
    monkeypatch.setattr(desktop, "_process_alive", lambda pid: pid == 4242)
    assert desktop._launch_mode("gpu") == "gpu"
    assert desktop.auto_render_mode() == ""
    # второй экземпляр выходит и не стирает отметку первого
    desktop.clear_render_mark()
    assert desktop.startup_mark_file().read_text(encoding="utf-8") == "gpu 4242"


def test_fallback_is_retried_after_update(data_dir, monkeypatch):
    from koddi import desktop

    desktop.auto_mode_file().write_text("software 0.0.1", encoding="utf-8")
    assert desktop.auto_render_mode() == ""


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
def test_compatibility_shortcut_and_user_choice(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(sys, "argv", ["dokky", "--prefer-software"])
    monkeypatch.setattr(desktop, "_ENV_BEFORE", dict.fromkeys(desktop._RENDER_KEYS))
    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: pytest.fail("не нужно обращаться к видеокарте"))
    assert desktop.prepare_window_rendering() == "software"
    assert "--use-angle=d3d11-warp" in flags()
    assert not desktop.render_mode_file().exists()
    desktop.render_mode_file().write_bytes(b"\xff")
    assert desktop.saved_render_mode() == "software"
    desktop.clear_render_mark()
    desktop.save_render_mode("safe")
    assert desktop.prepare_window_rendering() == "safe"
    assert "--disable-gpu" in flags()
    desktop.clear_render_mark()
    desktop.save_render_mode("gpu")
    assert desktop.selected_render_mode() == "gpu"


@pytest.mark.skipif(os.name != "nt", reason="режимы отрисовки Windows")
def test_renderer_crash_survives_clean_host_exit_and_does_not_skip_a_mode(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: True)
    assert desktop._launch_mode("gpu") == "gpu"
    desktop.renderer_failed()
    desktop.renderer_failed()
    desktop.clear_render_mark()
    assert desktop._launch_mode("gpu") == "software"
    desktop.renderer_failed()
    assert desktop.selected_render_mode() == "safe"
    desktop.save_render_mode("gpu")
    desktop.renderer_failed()
    assert desktop.selected_render_mode() == "gpu"


def test_corrupt_mark_does_not_prevent_launch(data_dir, monkeypatch):
    from koddi import desktop

    monkeypatch.setattr(desktop, "d3d11_hardware_ok", lambda: True)
    desktop.startup_mark_file().write_bytes(b"gpu \xff")
    desktop.auto_mode_file().write_bytes(b"\xff")
    assert desktop._launch_mode("gpu") == "gpu"
