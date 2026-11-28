#!/bin/sh
# Supervisor for the wg profile (replaces Docker's restart loop for this node).
# Runs prepare.js (fetch and validate the node list, check that a listed node is
# reachable), then the cell. When either fails or the cell exits, it logs the attempt
# and waits BORG_RETRY_S seconds (default 60) before the next one: a gentle, visible
# retry, never a tight loop. Exit code 78 (configuration error: no node list URL, bad
# setting) ends the container after the same wait, so Docker's restart cannot spin.
set -u
umask 077
cd /peerTree
RETRY="${BORG_RETRY_S:-60}"
case "$RETRY" in ''|*[!0-9]*) echo "[borgios-docker] BORG_RETRY_S must be a number"; exit 78;; esac
[ "$RETRY" -ge 30 ] || { echo "[borgios-docker] BORG_RETRY_S must be at least 30 (no tight loops)"; exit 78; }
CELL="${BORG_CELL:-cronoTreeCell}"

# The ping check of peerTree.js is answered over the tunnel (see shims-wg/ping).
PATH="/opt/borgios/shims-wg:${PATH}"; export PATH

pid=""
trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; exit 0' TERM INT

n=0
while :; do
  n=$((n + 1)); BORG_ATTEMPT=$n; export BORG_ATTEMPT
  echo "[borgios-docker] ===== connect attempt $n at $(date -u +%Y-%m-%dT%H:%M:%SZ) ====="
  node /opt/borgios/bin/prepare.js
  rc=$?
  if [ "$rc" -eq 78 ]; then
    echo "[borgios-docker] configuration error, not retrying"
    echo "[borgios-docker] waiting ${RETRY} s before exiting (no restart storm)"; sleep "$RETRY"
    exit 78
  fi
  if [ "$rc" -eq 0 ]; then
    node --max-old-space-size=192 --require /opt/borgios/bin/preload.js "/opt/borgios/app/${CELL}.js" "$@" &
    pid=$!
    wait "$pid"; rc=$?
    pid=""
    echo "[borgios-docker] cell exited with code $rc (a rejected join, e.g. UKNOWN_NO_SOUP_4U from a root that has not whitelisted this node's address, ends here)"
  else
    echo "[borgios-docker] attempt $n did not start the cell (code $rc)"
  fi
  echo "[borgios-docker] next attempt in ${RETRY} s"
  sleep "$RETRY" & pid=$!
  wait "$pid"; pid=""
done
