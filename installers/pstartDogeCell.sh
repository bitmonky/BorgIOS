#!/bin/bash

# BorgDogeNodeTreeCell updater for Debian/Ubuntu
# (Fetches updated files only — no configuration)

# Ensure /peerTree exists
mkdir -p /peerTree
cd /peerTree

# Fetch updated CronoTree core files
# ---------------------------------------------------------
# Download PeerTree core libs
# ---------------------------------------------------------
curl -fsSL https://admin.bitmonky.com/bitMDis/peerTree.js          -o peerTree.js
curl -fsSL https://admin.bitmonky.com/bitMDis/DStreamMgrObj.js     -o DStreamMgrObj.js
curl -fsSL https://admin.bitmonky.com/bitMDis/peerCrypt.js         -o peerCrypt.js
curl -fsSL https://admin.bitmonky.com/bitMDis/shellFarmerDB.js     -o shellFarmerDB.js
curl -fsSL https://admin.bitmonky.com/bitMDis/addslashes.js        -o addslashes.js
curl -fsSL https://admin.bitmonky.com/bitMDis/mkyDatef.js          -o mkyDatef.js
curl -fsSL https://admin.bitmonky.com/bitMDis/networkWebConsole.js -o networkWebConsole.js
curl -fsSL https://admin.bitmonky.com/bitMDis/bitWebMoniter.js     -o bitWebMoniter.js
curl -fsSL https://admin.bitmonky.com/bitMDis/ptreeReceptorObj.js  -o ptreeReceptorObj.js

# ---------------------------------------------------------
# Download BorgDogeNode organism files
# ---------------------------------------------------------
curl -fsSL https://admin.bitmonky.com/bitMDis/borgDogeCore.js     -o borgDogeCore.js
curl -fsSL https://admin.bitmonky.com/bitMDis/borgDogeDB.js       -o borgDogeDB.js
curl -fsSL https://admin.bitmonky.com/bitMDis/borgDogeLedger.js   -o borgDogeLedger.js
curl -fsSL https://admin.bitmonky.com/bitMDis/borgDogeNodeObj.js  -o borgDogeNodeObj.js
curl -fsSL https://admin.bitmonky.com/bitMDis/borgDogeNodeCell.js -o borgDogeNodeCell.js
curl -fsSL https://admin.bitmonky.com/bitMDis/borgDogeSchema.sql  -o /mnt/db/dumps/borgDogeSchema.sql
curl -fsSL https://admin.bitmonky.com/bitMDis/pstartDogeCell.sh   -o pstartDogeCell.sh

echo "borgDogeNodeCell files updated!"
echo "Run with: pm2 start borgDogeNodeCell.js"

# ---------------------------------------------------------
# Start Dogecoin node
# ---------------------------------------------------------
DOGE_DIR="/peerTree/borgDoge"
DOGE_DATA="${DOGE_DIR}/data"

if ! pgrep -x dogecoind >/dev/null 2>&1; then
    echo "Starting dogecoind..."
    /peerTree/borgDoge/dogecoind -datadir="${DOGE_DATA}"
    sleep 3
fi

if /peerTree/borgDoge/dogecoin-cli -datadir="${DOGE_DATA}" getblockchaininfo >/dev/null 2>&1; then
    echo "Dogecoin node is up."
else
    echo "WARNING: Dogecoin RPC not responding — check ${DOGE_DATA}/debug.log"
fi

node borgDogeNodeCell.js
