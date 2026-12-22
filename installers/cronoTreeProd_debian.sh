#!/bin/bash

# CronoTreeCell installer for Debian/Ubuntu

apt update -y
apt upgrade -y

# Ensure hostname is mapped
sudo sed -i '/^127\.0\.1\.1[[:space:]]*'"$(hostname)"'$/!{/^127\.0\.0\.1[[:space:]]*localhost/ s/$/ '"$(hostname)"'/}' /etc/hosts

# Install time sync tools
apt install -y systemd-timesyncd chrony
timedatectl set-ntp true
systemctl restart systemd-timesyncd

# Set timezone
timedatectl set-timezone America/Toronto
hostnamectl set-hostname cronoTree

# Change SSH port
sed -i 's/#Port 22/Port 1441/g' /etc/ssh/sshd_config
echo "Changing SSH Port! Please reconnect"
systemctl restart sshd

# Open CronoTree ports
ufw allow 1441/tcp
ufw allow 13396/tcp
ufw allow 13397/tcp
ufw allow 13398/tcp

# Install Node.js 20
curl -sL https://deb.nodesource.com/setup_20.x -o nodesource_setup.sh
bash nodesource_setup.sh
apt install -y nodejs

# Base directories
mkdir -p /peerTree/keys
mkdir -p /peerTree/ftree
mkdir -p /peerTree/db
chmod 700 /peerTree/db
mkdir -p /mnt/db/dumps

cd /peerTree

# Fetch CronoTree core files
curl https://admin.bitmonky.com/bitMDis/peerReceptorObj.js   -o peerReceptorObj.js
curl https://admin.bitmonky.com/bitMDis/cronoTreeObj.js      -o cronoTreeObj.js
curl https://admin.bitmonky.com/bitMDis/cronoTreeCell.js     -o cronoTreeCell.js
curl https://admin.bitmonky.com/bitMDis/peerTree.js          -o peerTree.js
curl https://admin.bitmonky.com/bitMDis/peerCrypt.js         -o peerCrypt.js
curl https://admin.bitmonky.com/bitMDis/mkyDatef.js          -o mkyDatef.js
curl https://admin.bitmonky.com/bitMDis/networkWebConsole.js -o networkWebConsole.js
curl https://admin.bitmonky.com/bitMDis/bitWebMoniter.js     -o bitWebMoniter.js
curl https://admin.bitmonky.com/bitMDis/myNodeList-13390-peerPay.net -o keys/myNodeList-13396-cronoTreeCell.net

# Generate TLS keys
openssl genrsa -out keys/private.key 2048
openssl req -new -key keys/private.key -out keys/certificate.csr -subj "/CN=localhost"
openssl x509 -req -days 365 -in keys/certificate.csr -signkey keys/private.key -out keys/certificate.crt
rm keys/certificate.csr

mv keys/private.key keys/privkey.pem
mv keys/certificate.crt keys/fullchain.pem

chmod 644 keys/fullchain.pem
chmod 600 keys/privkey.pem

# Install Node dependencies
npm install axios
npm install portscanner
npm install node-schedule
npm install dns-sync
npm install elliptic
npm install bs58
npm install bitcoinjs-lib
npm i -g pm2

echo "CronoTreeCell setup complete!"
echo "Start with: pm2 start cronoTreeCell.js"


# Get Shell Farmer Database

curl https://admin.bitmonky.com/shellfarmer_debian.sh | bash

