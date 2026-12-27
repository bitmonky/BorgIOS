#!/bin/bash
set -e

echo "=== BorgDogeNodeCell Installer (PeerTree) ==="

# ---------------------------------------------------------
# Firewall
# ---------------------------------------------------------
ufw allow 11403/tcp    # PeerTree network
ufw allow 11404/tcp    # Receptor port
ufw allow 11405/tcp    # Monitor port
#ufw allow 10399/tcp   # Websocket

ufw allow 22556/tcp    # Dogecore

# ---------------------------------------------------------
# Disable NTP (PeerTree uses chrony discipline)
# ---------------------------------------------------------
timedatectl set-ntp false

# ---------------------------------------------------------
# Install Node.js 20
# ---------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
    echo "Node.js not found, installing..."
    curl -fsL https://deb.nodesource.com/setup_20.x -o nodesource_setup.sh
    bash nodesource_setup.sh
    apt install -y nodejs
elif [[ "$(node -v)" != v20.* ]]; then
    echo "Node.js $(node -v) found, updating to v20..."
    curl -fsL https://deb.nodesource.com/setup_20.x -o nodesource_setup.sh
    bash nodesource_setup.sh
    apt install -y nodejs
else
    echo "Node.js 20 already installed ($(node -v)), skipping."
fi

# ---------------------------------------------------------
# Directory layout
# ---------------------------------------------------------
mkdir -p /peerTree
mkdir -p /peerTree/keys
mkdir -p /peerTree/ftree
mkdir -p /mnt/db
mkdir -p /mnt/db/dumps

cd /peerTree

echo '{"baseURL":"https://api.deepseek.com","apiKey":""}' > keys/opai.conf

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

curl -fsSL https://admin.bitmonky.com/bitMDis/myNodeList-11403-borgDogeNodeCell.net -o keys/myNodeList-11403-borgDogeNodeCell.net

chmod 774 pstartDogeCell.sh

# ---------------------------------------------------------
# TLS Certificate Generation
# ---------------------------------------------------------
mkdir -p keys

openssl genrsa -out keys/private.key 2048
openssl req -new -key keys/private.key -out keys/certificate.csr -subj "/CN=localhost"
openssl x509 -req -days 365 -in keys/certificate.csr -signkey keys/private.key -out keys/certificate.crt
rm keys/certificate.csr

mv keys/private.key keys/privkey.pem
mv keys/certificate.crt keys/fullchain.pem

chmod 644 keys/fullchain.pem
chmod 600 keys/privkey.pem

echo "SSL certificates generated."

# ---------------------------------------------------------
# Node dependencies
# ---------------------------------------------------------
npm install mysql
npm install mysql2
npm install axios
npm install portscanner
npm install bs58
npm install elliptic
npm install dns-sync
npm install bitcoinjs-lib
npm install node-schedule
npm install ws
npm install node-dogecoin
npm install -g pm2

# Install Shell Farmer DB And CronoTreeCell network.

curl https://admin.bitmonky.com/cronoTreeProd_debian.sh | bash


# ---------------------------------------------------------
# BorgDoge ledger database
# ---------------------------------------------------------
if ! command -v mysql >/dev/null 2>&1; then
    echo "MariaDB/MySQL client not found; installing MariaDB..."
    apt-get update
    apt-get install -y mariadb-server
fi

BORGDOGE_DBNAME="borgDoge"
BORGDOGE_DBUSER="borgDogeDBA"
BORGDOGE_DBCONF="/peerTree/borgdogedbconf"

DB_EXISTS=$(mysql -N -B -e "SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME='${BORGDOGE_DBNAME}';")
USER_EXISTS=$(mysql -N -B -e "SELECT User FROM mysql.user WHERE User='${BORGDOGE_DBUSER}' AND Host='localhost';")

if [ -z "${DB_EXISTS}" ]; then
    echo "Creating database '${BORGDOGE_DBNAME}'..."
    mysql -e "CREATE DATABASE \`${BORGDOGE_DBNAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;"
else
    echo "Database '${BORGDOGE_DBNAME}' already exists."
fi

if [ -z "${USER_EXISTS}" ]; then
    NEW_DB_PASS="$(openssl rand -hex 18)"
    echo "Creating database user '${BORGDOGE_DBUSER}'@'localhost'..."
    mysql -e "CREATE USER '${BORGDOGE_DBUSER}'@'localhost' IDENTIFIED BY '${NEW_DB_PASS}';"
    mysql -e "GRANT ALL PRIVILEGES ON \`${BORGDOGE_DBNAME}\`.* TO '${BORGDOGE_DBUSER}'@'localhost';"
    mysql -e "FLUSH PRIVILEGES;"
    printf '{"user":"%s","pass":"%s","host":"127.0.0.1","port":3306,"database":"%s"}\n' \
        "${BORGDOGE_DBUSER}" "${NEW_DB_PASS}" "${BORGDOGE_DBNAME}" > "${BORGDOGE_DBCONF}"
    chmod 600 "${BORGDOGE_DBCONF}"
    echo "New BorgDoge database credentials written to ${BORGDOGE_DBCONF}."
elif [ ! -f "${BORGDOGE_DBCONF}" ]; then
    NEW_DB_PASS="$(openssl rand -hex 18)"
    echo "Database user exists but ${BORGDOGE_DBCONF} is missing; resetting its password."
    mysql -e "ALTER USER '${BORGDOGE_DBUSER}'@'localhost' IDENTIFIED BY '${NEW_DB_PASS}';"
    printf '{"user":"%s","pass":"%s","host":"127.0.0.1","port":3306,"database":"%s"}\n' \
        "${BORGDOGE_DBUSER}" "${NEW_DB_PASS}" "${BORGDOGE_DBNAME}" > "${BORGDOGE_DBCONF}"
    chmod 600 "${BORGDOGE_DBCONF}"
else
    echo "Keeping existing BorgDoge database credentials in ${BORGDOGE_DBCONF}."
fi

echo "Loading/verifying BorgDoge ledger schema..."
mysql < /mnt/db/dumps/borgDogeSchema.sql

# ---------------------------------------------------------
# Dogecoin Core Install (BorgDoge)
# ---------------------------------------------------------
echo "=== Installing Dogecoin Core to /peerTree/borgDoge ==="

DOGE_VER="1.14.9"
DOGE_DIR="/peerTree/borgDoge"
DOGE_DATA="${DOGE_DIR}/data"
DOGE_PRUNE_MB="2200"   # MiB of recent block data to keep; minimum for automatic prune

mkdir -p "${DOGE_DIR}"
mkdir -p "${DOGE_DATA}"

# Download and extract Dogecoin Core
cd /tmp
curl -L -o "dogecoin-${DOGE_VER}-x86_64-linux-gnu.tar.gz" \
  "https://github.com/dogecoin/dogecoin/releases/download/v${DOGE_VER}/dogecoin-${DOGE_VER}-x86_64-linux-gnu.tar.gz"

tar -xzf "dogecoin-${DOGE_VER}-x86_64-linux-gnu.tar.gz"

# Install binaries into the borgDoge directory
cp "dogecoin-${DOGE_VER}/bin/dogecoind" "${DOGE_DIR}/"
cp "dogecoin-${DOGE_VER}/bin/dogecoin-cli" "${DOGE_DIR}/"

chmod 755 "${DOGE_DIR}/dogecoind"
chmod 755 "${DOGE_DIR}/dogecoin-cli"

# Cleanup downloaded archive
rm -rf "/tmp/dogecoin-${DOGE_VER}"*

# Generate RPC credentials for Doge (separate from shellFarmer)
DOGE_RPCUSER="borgDogeRPC"
DOGE_RPCPASS="$(openssl rand -hex 18)"

# Write dogecoin.conf — RPC locked to localhost only
# NOTE: daemon=0 because systemd manages the process (daemon=1 would fork
# and systemd would think the service exited). systemd provides restart=always.
cat > "${DOGE_DATA}/dogecoin.conf" <<EOF
# Dogecoin Core Configuration - BorgDoge
# RPC locked to localhost for security

server=1
daemon=0
listen=1

# Run as a pruned node instead of storing the full Dogecoin blockchain.
# Dogecoin Core 1.14.9 requires a target of at least 2200 MiB for automatic
# pruning.  Pruning is incompatible with txindex=1 and rescan=1.
prune=${DOGE_PRUNE_MB}
txindex=0

# RPC credentials
rpcuser=${DOGE_RPCUSER}
rpcpassword=${DOGE_RPCPASS}

# Bind RPC ONLY to localhost — do not expose externally
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
rpcport=22555

# Data directory
datadir=${DOGE_DATA}

# Performance
rpcworkqueue=100
EOF

chmod 600 "${DOGE_DATA}/dogecoin.conf"

# Store Doge RPC credentials alongside other PeerTree configs
echo "{\"user\":\"${DOGE_RPCUSER}\",\"pass\":\"${DOGE_RPCPASS}\",\"port\":22555,\"host\":\"127.0.0.1\"}" > "${DOGE_DIR}/dogecoinrpc.json"
chmod 600 "${DOGE_DIR}/dogecoinrpc.json"

# ---------------------------------------------------------
# systemd service — auto-start on boot, auto-restart on crash
# ---------------------------------------------------------
echo "Installing systemd unit for dogecoind..."

cat > /etc/systemd/system/dogecoind.service <<EOF
[Unit]
Description=Dogecoin Core Daemon (BorgDoge)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${DOGE_DIR}/dogecoind -datadir=${DOGE_DATA}
Restart=always
RestartSec=5
TimeoutStopSec=60
KillSignal=SIGINT
LimitNOFILE=100000

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload

# If a manual dogecoind is running from a previous install, stop it
if pgrep -x dogecoind >/dev/null 2>&1 && ! systemctl is-active --quiet dogecoind; then
    echo "Stopping pre-existing dogecoind..."
    "${DOGE_DIR}/dogecoin-cli" -datadir="${DOGE_DATA}" stop || pkill -x dogecoind
    sleep 3
fi

systemctl enable dogecoind.service
systemctl start dogecoind.service

# ---------------------------------------------------------
# Verify RPC is up (retry — RPC takes a moment after start)
# ---------------------------------------------------------
echo "Waiting for Dogecoin RPC to come up..."
DOGE_UP=0
for i in $(seq 1 15); do
    if "${DOGE_DIR}/dogecoin-cli" -datadir="${DOGE_DATA}" getblockchaininfo >/dev/null 2>&1; then
        DOGE_UP=1
        break
    fi
    sleep 2
done

if [ "${DOGE_UP}" -eq 1 ]; then
    echo "Dogecoin node is up."
    "${DOGE_DIR}/dogecoin-cli" -datadir="${DOGE_DATA}" getblockchaininfo | head -20
else
    echo "WARNING: Dogecoin RPC not responding after 30s."
    echo "Check: systemctl status dogecoind"
    echo "Check: tail -50 ${DOGE_DATA}/debug.log"
fi

echo "Dogecoin Core installed to ${DOGE_DIR}"
echo "Data directory: ${DOGE_DATA}"
echo "Pruned mode enabled: target ${DOGE_PRUNE_MB} MiB of block data."
echo "RPC credentials: ${DOGE_DIR}/dogecoinrpc.json"
echo "Service: systemctl status dogecoind"

# ---------------------------------------------------------
# Done
# ---------------------------------------------------------
echo "=== BorgDogeNodeCell install complete ==="
