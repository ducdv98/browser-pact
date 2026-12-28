#!/usr/bin/env bash
set -euo pipefail

: "${BROWSER_PACT_FIREFOX:?Set BROWSER_PACT_FIREFOX to the Firefox executable.}"
work=$(mktemp -d /tmp/bp-firefox-XXXXXXXX)
scope="browser-pact-firefox-${work##*-}.scope"
cleanup() {
  systemctl --user stop "$scope" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$work/home"
case "${FIREFOX_E2E_DISPLAY:-openbox}" in
  openbox)
    display=(env -u WAYLAND_DISPLAY -u WAYLAND_SOCKET XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=Openbox
      bash scripts/e2e-display.sh openbox)
    ;;
  wayland)
    display=(xvfb-run -a bash scripts/e2e-display.sh wayland)
    ;;
  *)
    echo "FIREFOX_E2E_DISPLAY must be openbox or wayland." >&2
    exit 1
    ;;
esac

systemd-run --user --scope --unit="$scope" -q -p MemoryMax=6G \
  env HOME="$work/home" BROWSER_PACT_HOME="$work/state" \
  XDG_CONFIG_HOME="$work/home/.config" XDG_CACHE_HOME="$work/home/.cache" XDG_DATA_HOME="$work/home/.local/share" \
  "${display[@]}" node --test --test-concurrency=1 "$@" tests/firefox/*.smoke.ts tests/firefox/*.e2e.ts
