#!/usr/bin/env bash
# Only for an isolated CI session inside dbus-run-session and Xvfb or Weston.
set -euo pipefail
: "${DBUS_SESSION_BUS_ADDRESS:?Требуется сеанс D-Bus}"
: "${RUNNER_TEMP:?Требуется временная папка CI}"
export HOME="$(mktemp -d "$RUNNER_TEMP/dokky-home-XXXXXX")"
export XDG_RUNTIME_DIR="$HOME/run"
export XDG_CONFIG_HOME="$HOME/.config"
export XDG_CACHE_HOME="$HOME/.cache"
export XDG_DATA_HOME="$HOME/.local/share"
mkdir -p -m 700 "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME"
export LIBGL_ALWAYS_SOFTWARE=1
if [[ "${1:-}" == wayland ]]; then
  # Xvfb gives the compositor a keyboard and pointer. The app only gets the
  # Wayland socket. No XWayland, DISPLAY or build virtualenv in this test.
  export WAYLAND_DISPLAY=dokky-ci
  weston --backend=x11-backend.so --socket="$WAYLAND_DISPLAY" --idle-time=0 \
    --width=1600 --height=1000 --no-config >"$RUNNER_TEMP/weston.log" 2>&1 &
  wm=$!
  unset DISPLAY
  export GDK_BACKEND=wayland XDG_SESSION_TYPE=wayland
  trap 'kill "$wm" 2>/dev/null || true' EXIT
  for _ in {1..100}; do
    [[ ! -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]] || break
    sleep .1
  done
  if [[ ! -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]]; then
    tail -30 "$RUNNER_TEMP/weston.log"
    exit 1
  fi
  printf '%s' test-only | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  PYTHONPATH="$PWD/backend" /usr/bin/python3 scripts/smoke_tauri_upgrade.py /usr/bin/dokky
  exit 0
fi

: "${DISPLAY:?Требуется тестовый дисплей}"
export GDK_BACKEND=x11
export DOKKY_TEST_SECRET_SERVICE=1
eval "$(printf '%s' test-only | gnome-keyring-daemon --unlock --components=secrets)"
python -c 'import secretstorage as s; s.get_default_collection(s.dbus_init()).ensure_not_locked()'

if [[ "${1:-}" == tests ]]; then
  python -m pytest -q tests/test_linux*.py tests/test_tauri_sidecar.py tests/test_dokky_client.py \
    tests/test_ingress.py tests/test_file_read_cache.py tests/test_packaged_paths.py tests/test_appearance_settings.py \
    tests/test_installer_diagnostics.py tests/test_answer_targets.py \
    tests/test_computer_use.py::test_screen_scope_is_explicit_short_lived_and_revocable
elif [[ "${1:-}" == installed ]]; then
  openbox >"$RUNNER_TEMP/openbox.log" 2>&1 &
  wm=$!
  trap 'kill "$wm" 2>/dev/null || true' EXIT
  /opt/dokky/koddi/computer_use/native/agent-desktop/agent-desktop status |
    jq -e 'select(.ok == true) | .data.permissions.accessibility.state'
  export DOKKY_TEST_SCREENSHOT="$RUNNER_TEMP/dokky-linux.png"
  python scripts/smoke_tauri_upgrade.py /usr/bin/dokky
else
  exit 2
fi
