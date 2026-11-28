#!/bin/sh
# Container entrypoint for one BorgIOS cronoTreeCell node.
# Replaces, inside the container only, what the installers do by hand:
# cert generation, dbconf file, node list. See README-docker.md section
# "How it differs from the installers".
set -eu
umask 077
cd /peerTree

# wg mode has its own supervisor (retry with backoff, its own ping shim).
if [ "${BORG_MODE:-testnet}" = "wg" ]; then
  exec /opt/borgios/bin/wg-run.sh "$@"
fi

# 1. Generate everything the cell reads from files (never from source edits).
node /opt/borgios/bin/prepare.js

# 2. Testnet only: the code asks "is the internet up" by running
#    `ping -c 1 8.8.8.8`; on an internal network that can never succeed and the
#    node would exit whenever a peer goes silent. The shim answers only that one
#    exact command. It is NOT used in any other mode. No date/chronyc shims are
#    installed on purpose (see README-docker.md "The clock").
if [ "${BORG_MODE:-testnet}" = "testnet" ] && [ "${BORG_FAKE_PING:-1}" = "1" ]; then
  PATH="/opt/borgios/shims:${PATH}"
  export PATH
fi

# 3. Run the cell as the only process (no pm2, no shell supervisor).
#    preload.js provides the 127.0.0.1:3306 -> DB forwarder (the code hardcodes
#    127.0.0.1) and, in testnet mode only, an optional test clock skew.
exec node --max-old-space-size=192 \
          --require /opt/borgios/bin/preload.js \
          "/opt/borgios/app/${BORG_CELL:-cronoTreeCell}.js" "$@"
