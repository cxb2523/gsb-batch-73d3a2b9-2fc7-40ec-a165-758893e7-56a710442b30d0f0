#!/bin/bash
# Runs the server in the background on this Mac: starts at login, restarts if it crashes.
#   npm run service:install    install / reinstall and start
#   npm run service:uninstall  stop and remove
#   npm run service:status     is it running?
#   npm run service:logs       follow the log
set -euo pipefail
LABEL="local.telegram-vod"
OLD_LABEL="local.poketv" # earlier name (PokeTV)
DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/telegram-vod.log"
NODE="$(command -v node)"
DOMAIN="gui/$(id -u)"

case "${1:-}" in
  install)
    [ -f "$DIR/.session" ] || { echo "Log in first: npm run login"; exit 1; }
    # Replace a service installed under the old name, so two copies don't fight over the port.
    launchctl bootout "$DOMAIN/$OLD_LABEL" 2>/dev/null || true
    rm -f "$HOME/Library/LaunchAgents/$OLD_LABEL.plist"
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$DIR/server.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    # bootout returns before the old job is fully gone; wait so bootstrap doesn't fail with error 5.
    for _ in $(seq 1 20); do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break; sleep 0.5; done
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "Installed. It starts automatically at login. Log: $LOG"
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Removed."
    ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
      launchctl print "$DOMAIN/$LABEL" | grep -E "^\s+(state|pid|last exit code)" || true
    else
      echo "Not installed."
    fi
    ;;
  logs) tail -n 50 -f "$LOG" ;;
  *) echo "usage: $0 install|uninstall|status|logs"; exit 1 ;;
esac
