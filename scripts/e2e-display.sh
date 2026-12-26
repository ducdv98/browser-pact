#!/usr/bin/env bash
set -euo pipefail

mode=$1
shift

export E2E_HEADLESS=0
case "$mode" in
  headless)
    export E2E_HEADLESS=1
    exec "$@"
    ;;
  native)
    exec "$@"
    ;;
  xvfb)
    export E2E_OZONE_PLATFORM=x11
    exec xvfb-run -a -s '-screen 0 1280x900x24' "$@"
    ;;
  openbox)
    export E2E_OZONE_PLATFORM=x11
    exec xvfb-run -a -s '-screen 0 1280x900x24' bash -euo pipefail -c '
      openbox &
      wm=$!
      trap '\''kill "$wm" 2>/dev/null || true; wait "$wm" 2>/dev/null || true'\'' EXIT
      for ((attempt = 0; attempt < 100; attempt++)); do
        if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id"; then
          "$@"
          exit
        fi
        kill -0 "$wm" 2>/dev/null || break
        sleep 0.1
      done
      echo "Openbox did not start" >&2
      exit 1
    ' bash "$@"
    ;;
  wayland)
    exec dbus-run-session -- bash -euo pipefail -c '
      export XDG_RUNTIME_DIR
      XDG_RUNTIME_DIR=$(mktemp -d)
      export WAYLAND_DISPLAY=wayland-e2e E2E_OZONE_PLATFORM=wayland
      # The session names itself GNOME so the focus guard runs. Mutter and the Broker share
      # settings in this folder, so a run never changes the desktop settings of the machine.
      export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME GSETTINGS_BACKEND=keyfile
      export XDG_CONFIG_HOME="$XDG_RUNTIME_DIR/config"
      mkdir "$XDG_CONFIG_HOME"
      unset DISPLAY
      LIBGL_ALWAYS_SOFTWARE=1 mutter --headless --no-x11 --wayland \
        --virtual-monitor 1280x900 --wayland-display "$WAYLAND_DISPLAY" &
      compositor=$!
      trap '\''kill "$compositor" 2>/dev/null || true; wait "$compositor" 2>/dev/null || true; rm -rf "$XDG_RUNTIME_DIR"'\'' EXIT
      # A hosted machine that has just started once needed 10.5 s.
      for ((attempt = 0; attempt < 300; attempt++)); do
        if [[ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]]; then
          "$@"
          exit
        fi
        kill -0 "$compositor" 2>/dev/null || break
        sleep 0.1
      done
      echo "Mutter did not start" >&2
      exit 1
    ' bash "$@"
    ;;
  *)
    echo "Unknown e2e display mode: $mode" >&2
    exit 1
    ;;
esac
