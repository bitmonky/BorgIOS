#Debian/ubuntu - peerNodeMgr installer

#Open SSH and ShardNet PeerTree Ports
#keep receptor port closed... If you use the receptor only allow your apps ip access

#peerPay Ports

ufw allow 1555/tcp  
cd /peerTree
curl https://admin.bitmonky.com/bitMDis/peerNodeMgr.js             -o peerNodeMgr.js
curl https://admin.bitmonky.com/bitMDis/get_mkyNetMain30.sh        -o get_mkyNetMain30.sh
curl https://admin.bitmonky.com/bitMDis/networkWebConsole.js       -o networkWebConsole.js
pm2 restart peerNodeMgr
