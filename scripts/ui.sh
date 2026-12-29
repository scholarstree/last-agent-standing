#!/usr/bin/env bash
# Last Agent Standing web UI: start | stop | restart | status | build
# Runs the production Next.js server from ui/ on $PORT (default 7777), detached, logging to runs/.ui.log.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UI="$ROOT/ui"
PORT="${PORT:-7777}"
LOG="$ROOT/runs/.ui.log"
PIDFILE="$ROOT/runs/.ui.pid"

pid_on_port() { ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2; }

build() { (cd "$UI" && pnpm install --frozen-lockfile >/dev/null 2>&1 || pnpm install) && (cd "$UI" && pnpm build); }

start() {
  if [ -n "$(pid_on_port)" ]; then echo "port $PORT already in use (pid $(pid_on_port))"; exit 1; fi
  [ -d "$UI/.next" ] || build
  mkdir -p "$ROOT/runs"
  cd "$UI"
  setsid nohup pnpm exec next start -p "$PORT" >"$LOG" 2>&1 </dev/null &
  echo $! >"$PIDFILE"
  for _ in $(seq 1 40); do
    if curl -fs -o /dev/null "http://localhost:$PORT/api/runs"; then echo "UI running on http://localhost:$PORT (log: $LOG)"; return 0; fi
    sleep 0.25
  done
  echo "server did not answer yet; see $LOG"
}

stop() {
  local p; p="$(pid_on_port || true)"
  if [ -f "$PIDFILE" ]; then
    local pg; pg="$(cat "$PIDFILE")"
    kill -- "-$pg" 2>/dev/null || kill "$pg" 2>/dev/null || true
    rm -f "$PIDFILE"
  fi
  [ -n "$p" ] && kill "$p" 2>/dev/null || true
  for _ in $(seq 1 20); do [ -z "$(pid_on_port)" ] && break; sleep 0.25; done
  echo "stopped"
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  rebuild) stop; build; start ;;
  build) build ;;
  status) p="$(pid_on_port || true)"; if [ -n "$p" ]; then echo "running on :$PORT (pid $p)"; else echo "not running"; fi ;;
  *) echo "usage: $0 {start|stop|restart|rebuild|build|status}  (PORT=$PORT)"; exit 2 ;;
esac
