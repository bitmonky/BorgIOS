#!/bin/bash

# Check if the user ID is 0 (root)
if [ "$(id -u)" -ne 0 ]; then
  echo "Error: This script must be run as root."
  exit 1
fi

echo ""
echo ""
echo "*** [/////////////////- BORG COLLECTIVE -/////////////////////////////0000]"
echo "***"
echo "***  Welcome To The BorgIOS Collective... "
echo "***  We Will Now Assume control of your system."
echo "***"
echo "***  TO RECOVER YOUR Machine Past This Point"
echo "***  Your only option is to re-install a new OS from scratch"
echo "***"
echo "*** [/////////////////- BORG COLLECTIVE -/////////////////////////////0000]"
echo ""

read -p "Do you want to continue? [y/N] " -n 1 REPLY
echo ""
if [[ "$REPLY" =~ ^[Yy]$ ]]; then
    echo "" 
    echo "Continuing With Assimilation"
    echo "BORG COLLECTIVE Software Installation In Progress..."
    echo ""
    # Add your script logic here
else
    echo "Aborting BorgIOS Take Over..."
    exit 1
fi

apt update -y
apt upgrade -y
apt-get install -y chrony

timedatectl set-timezone America/Toronto
hostnamectl set-hostname shardTree

#change default ssh port:

sed -i 's/#Port 22/Port 1441/g' /etc/ssh/sshd_config
echo "Changing ssh Port! Please Reconect"
systemctl restart sshd
systemctl restart mariadb

#Open SSH and ShardNet PeerTree Ports
ufw allow 1441/tcp
ufw allow 13550/tcp
ufw allow 13551/tcp
ufw allow 13361/tcp
#keep receptor port closed... If you use the receptor only allow your apps ip access
ufw allow from 127.0.0.1 to 127.0.0.1 port 13355 proto tcp


#allow webconsole access
ufw allow 13340/tcp

timedatectl set-ntp false

curl -sL https://deb.nodesource.com/setup_20.x -o nodesource_setup.sh
bash nodesource_setup.sh
apt install -y nodejs

mkdir /peerTree
mkdir /peerTree/keys
mkdir /peerTree/ftree
mkdir /mnt/db
mkdir /mnt/db/dumps


cd /peerTree

curl -k https://admin.bitmonky.com/bitMDis/peerTree.js            -o peerTree.js
curl -k https://admin.bitmonky.com/bitMDis/borgAgentCell.js       -o borgAgentCell.js
curl -k https://admin.bitmonky.com/bitMDis/borgAgentObj.js        -o borgAgentObj.js
curl -k https://admin.bitmonky.com/bitMDis/BorgECMail.js          -o BorgECMail.js
curl -k https://admin.bitmonky.com/bitMDis/peerCrypt.js           -o peerCrypt.js
curl -k https://admin.bitmonky.com/bitMDis/addslashes.js          -o addslashes.js
curl -k https://admin.bitmonky.com/bitMDis/mkyDatef.js            -o mkyDatef.js
curl -k https://admin.bitmonky.com/bitMDis/networkWebConsole.js   -o networkWebConsole.js
curl -k https://admin.bitmonky.com/bitMDis/bitWebMoniter.js       -o bitWebMoniter.js
curl -k https://admin.bitmonky.com/bitMDis/borgAccessAPI.js       -o borgAccessAPI.js
curl -k https://admin.bitmonky.com/bitMDis/borgAgentBrain.js      -o borgAgentBrain.js
curl -k https://admin.bitmonky.com/bitMDis/borgTestEnvMgr.js      -o borgTestEnvMgr.js
curl -k https://admin.bitmonky.com/bitMDis/borgRepoStreamMgr.js   -o borgRepoStreamMgr.js
curl -k https://admin.bitmonky.com/bitMDis/borgIOSptreeAPI.js     -o borgIOSptreeAPI.js
curl -k https://admin.bitmonky.com/bitMDis/borgIOSmemoryMgr.js    -o borgIOSmemoryMgr.js
curl -k https://admin.bitmonky.com/bitMDis/borgCoreSystems.js     -o borgCoreSystems.js

curl -k https://admin.bitmonky.com/bitMDis/pstartBorgAgentcell.sh -o pstartBorgAgentcell.sh
curl -k https://admin.bitmonky.com/bitMDis/myNodeList-13550-borgAgentCell.net -o keys/myNodeList-13550-borgAgentCell.net
chmod 774 p*.sh

# Create the 'keys/' directory if it doesn't exist
mkdir -p keys

# Generate a private key
openssl genrsa -out keys/private.key 2048

# Generate a certificate signing request (CSR)
openssl req -new -key keys/private.key -out keys/certificate.csr -subj "/CN=localhost"

# Generate a self-signed certificate
openssl x509 -req -days 365 -in keys/certificate.csr -signkey keys/private.key -out keys/certificate.crt

# Clean up the CSR file (optional)
rm keys/certificate.csr

echo "SSL certificates generated and stored in 'keys/' folder."

mv keys/private.key keys/privkey.pem
mv keys/certificate.crt keys/fullchain.pem

chmod 644 keys/fullchain.pem
chmod 600 keys/privkey.pem

npm install bitcoinjs-lib
npm install dns-sync
npm install elliptic
npm install axios
npm install portscanner
npm install bs58
npm install node-schedule
npm install node-fetch
npm i -g pm2


# Get Shell Farmer Database

curl https://admin.bitmonky.com/shellfarmer_debian.sh | bash

#curl -k https://admin.bitmonky.com/bitMDis/peerNodeMgr_debian.sh | bash
