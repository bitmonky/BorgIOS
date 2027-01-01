#!/bin/bash
curl https://admin.bitmonky.com/bitMDis/peerTree.js             -o peerTree.js
curl https://admin.bitmonky.com/bitMDis/shellFarmerDB.js        -o shellFarmerDB.js
curl https://admin.bitmonky.com/bitMDis/DStreamMgrObj.js        -o DStreamMgrObj.js
curl https://admin.bitmonky.com/bitMDis/peerCrypt.js            -o peerCrypt.js
curl https://admin.bitmonky.com/bitMDis/addslashes.js           -o addslashes.js
curl https://admin.bitmonky.com/bitMDis/mkyDatef.js             -o mkyDatef.js
curl https://admin.bitmonky.com/bitMDis/networkWebConsole.js    -o networkWebConsole.js
curl https://admin.bitmonky.com/bitMDis/bitWebMoniter.js        -o bitWebMoniter.js
curl -k https://admin.bitmonky.com/bitMDis/borgAgentCell.js     -o borgAgentCell.js
curl -k https://admin.bitmonky.com/bitMDis/borgAgentObj.js      -o borgAgentObj.js
curl -k https://admin.bitmonky.com/bitMDis/borgAccessAPI.js     -o borgAccessAPI.js
curl -k https://admin.bitmonky.com/bitMDis/borgAgentBrain.js    -o borgAgentBrain.js
curl -k https://admin.bitmonky.com/bitMDis/BorgECMail.js        -o BorgECMail.js
curl -k https://admin.bitmonky.com/bitMDis/borgCoreSystems.js   -o borgCoreSystems.js
curl -k https://admin.bitmonky.com/bitMDis/borgTestEnvMgr.js    -o borgTestEnvMgr.js
curl -k https://admin.bitmonky.com/bitMDis/borgRepoStreamMgr.js -o borgRepoStreamMgr.js
curl -k https://admin.bitmonky.com/bitMDis/borgIOSptreeAPI.js   -o borgIOSptreeAPI.js
curl -k https://admin.bitmonky.com/bitMDis/borgIOSmemoryMgr.js  -o borgIOSmemoryMgr.js

curl -k https://admin.bitmonky.com/bitMDis/keys/borgPortalsList.dat -o keys/borgPortalsList.dat
curl https://admin.bitmonky.com/bitMDis/pstartBorgAgentcell.sh  -o pstartBorgAgentcell.sh 


chmod 774 p*.sh
chmod 644 keys/fullchain.pem
chmod 600 keys/privkey.pem

rm borgAgentCellNodeErrors.log
 
echo $1
node borgAgentCell.js 
