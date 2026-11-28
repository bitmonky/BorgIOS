process.title = 'borgAgentCell';

const fs = require('fs');

// Create a writable stream for errors
//const errorLogStream = fs.createWriteStream('borgAgentErrors.log', { flags: 'a' });

// Override console.error to write to the file
//console.error = function (...args) {
//    errorLogStream.write(args.join(' ') + '\n');
//};

const options = {
  key: fs.readFileSync('keys/privkey.pem'),
  cert: fs.readFileSync('keys/fullchain.pem')
};
//const {MkyNetNode,MkyNetObj,MkyNetTab}   = require('./peerTree');
const {PeerTreeNet}     = require('./peerTree');
const {borgAgentObj,borgAgentCellReceptor} = require('./borgAgentObj.js');


/*******************
Create PeerTree Network Peer
*******************
*/

  var parm = process.argv[2];
  console.log('parm',parm);
  var reset = null
  if (parm == 'rootReset'){
    reset = true;
  }

  /***************************************************************
   *  Test-Env Overlay
   *  ------------------------------------------------------------
   *  BorgTestEnvMgr injects global.__BORG_TEST_ENV__ via
   *  container-entry.js so a sandboxed PeerTree network can run
   *  with its own ports / node index / bootstrap peer without
   *  editing the source under test.
   *
   *  In production this object is undefined and the defaults below
   *  are used exactly as before. Any field explicitly set in
   *  __BORG_TEST_ENV__ takes precedence.
   ***************************************************************/
  const PROD_DEFAULTS = {
    netPort     : 13550,
    recpPort    : 1396,
    monPort     : 13551,
    maxChildren : 25,
    netName     : 'borgAgentCell'
  };

  const testEnv = (typeof global !== 'undefined' && global.__BORG_TEST_ENV__) || null;

  const borg = {
    netPort     : (testEnv && testEnv.netPort)     || PROD_DEFAULTS.netPort,
    recpPort    : (testEnv && testEnv.recpPort)    || PROD_DEFAULTS.recpPort,
    monPort     : (testEnv && testEnv.monPort)     || PROD_DEFAULTS.monPort,
    maxChildren : (testEnv && testEnv.maxChildren) || PROD_DEFAULTS.maxChildren,
    netName     : (testEnv && testEnv.netName)     || PROD_DEFAULTS.netName
  };

  // Expose test-env metadata to downstream code (receptor, brain, net).
  // Production runs leave these undefined; nothing reads them unless set.
  const BORG_TEST_ENV = testEnv ? {
    nodeIndex     : testEnv.nodeIndex,
    bootstrap     : testEnv.bootstrap,
    bootstrapHost : testEnv.bootstrapHost || null
  } : null;

  if (BORG_TEST_ENV){
    console.log('[BorgTestEnv] Detected test environment overlay:',
      JSON.stringify({ config: borg, meta: BORG_TEST_ENV }));
    if (!BORG_TEST_ENV.bootstrap && BORG_TEST_ENV.bootstrapHost){
      console.log(`[BorgTestEnv] Node ${BORG_TEST_ENV.nodeIndex} will attempt to reach bootstrap peer '${BORG_TEST_ENV.bootstrapHost}'`);
    }
  }

  const mkyNet = new PeerTreeNet(options,borg.netName,borg.netPort,borg.monPort,borg.maxChildren);
  mkyNet.nodeType = borg.netName;

  // Let the network layer (and anything downstream) see the overlay too.
  if (BORG_TEST_ENV){
    mkyNet.borgTestEnv = BORG_TEST_ENV;
  }

  var streamOptions = null;
  if (parm == 'streamOn'){
    streamOptions = {
      key: fs.readFileSync('/etc/letsencrypt/live/16zvq6amrcxsz6bcnprshhdtjcel3thits.borgios.net/privkey.pem'),
      cert: fs.readFileSync('/etc/letsencrypt/live/16zvq6amrcxsz6bcnprshhdtjcel3thits.borgios.net/fullchain.pem'),
    };
  }
  main();

async function main(){
    await mkyNet.netStarted();

    // In a test env we may want to point the network at a bootstrap peer.
    // PeerTreeNet exposes a portal/bootstrap API; we attempt a best-effort
    // call here. If the method does not exist in the running PeerTree
    // version we just log and continue — the node will still come up and
    // the probe layer will reveal whether discovery worked.
    if (BORG_TEST_ENV && !BORG_TEST_ENV.bootstrap && BORG_TEST_ENV.bootstrapHost){
      try {
        if (typeof mkyNet.addBootstrapPeer === 'function'){
          mkyNet.addBootstrapPeer(BORG_TEST_ENV.bootstrapHost, borg.netPort);
          console.log(`[BorgTestEnv] Added bootstrap peer ${BORG_TEST_ENV.bootstrapHost}:${borg.netPort}`);
        } else if (typeof mkyNet.setBootstrapPeer === 'function'){
          mkyNet.setBootstrapPeer(BORG_TEST_ENV.bootstrapHost, borg.netPort);
          console.log(`[BorgTestEnv] Set bootstrap peer ${BORG_TEST_ENV.bootstrapHost}:${borg.netPort}`);
        } else {
          console.log('[BorgTestEnv] No bootstrap-peer API found on PeerTreeNet; relying on broadcast discovery.');
        }
      } catch (err){
        console.log('[BorgTestEnv] bootstrap peer setup failed:', err.message);
      }
    }

    mkyNet.updatePortalsFile(borg);
    startMemoryCell();
}
function startMemoryCell(rBranch){
    var mcell = new borgAgentObj(mkyNet,reset);
    const mcellReceptor = new borgAgentCellReceptor(mcell,borg.recpPort);
    console.log('Checking For Borg Stream Option::',streamOptions);
    if (streamOptions){
      console.log('Initiate Borg Stream Monitor');
      mcellReceptor.initWebStreamViewer(streamOptions);
    }
    mcell.attachReceptor(mcellReceptor);

    mcell.net.on('mkyReq',(res,j)=>{
      mcell.handleReq(res,j);
    });
    mcell.net.on('bcastMsg',j =>{
      mcell.handleBCast(j);
    });
    mcell.net.on('mkyReply', j =>{
      mcell.handleReply(j);
    });
    mcell.net.on('xhrFail', j =>{
      mcell.handleXhrError(j);
    });

    /***************************************************************
     *  Graceful shutdown for containers
     *  ------------------------------------------------------------
     *  Docker sends SIGTERM on `docker compose stop` / `down`.
     *  We forward it to the brain so state is serialized and any
     *  running test-env children are reaped, then exit cleanly.
     ***************************************************************/
    if (BORG_TEST_ENV){
      const shutdown = (sig) => {
        console.log(`[BorgTestEnv] Received ${sig}, shutting down...`);
        try {
          if (mcell && mcell.receptor && mcell.receptor.brain &&
              typeof mcell.receptor.brain.doShutdown === 'function'){
            mcell.receptor.brain.doShutdown();
          }
        } catch (err){
          console.error('[BorgTestEnv] shutdown error:', err.message);
        }
        process.exit(0);
      };
      process.on('SIGTERM', () => shutdown('SIGTERM'));
      process.on('SIGINT',  () => shutdown('SIGINT'));
    }
}