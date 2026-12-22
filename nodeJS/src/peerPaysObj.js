/******************************************************************
PeerPay - Object peerPaysObj

2024-0131 - Taken from peerShardTreeObj.js to be modified into the peerPaysObj
Status - Incomplete
*/
var dateFormat     = require('./mkyDatef');
const EventEmitter = require('events');
const https        = require('https');
const fs           = require('fs');
const EC           = require('elliptic').ec;
const ec           = new EC('secp256k1');
const bitcoin      = require('bitcoinjs-lib');
const crypto       = require('crypto');
const mysql        = require('mysql');
const schedule     = require('node-schedule');
const {MkyWebConsole} = require('./networkWebConsole.js');
const {pcrypt}        = require('./peerCrypt');

addslashes  = require ('./addslashes');

const algorithm = 'aes256';
const maxTranCopies = 10;
var   availTranNodes = 3; 

function encrypt(buffer,pword){
  pword = pword.substr(0,31);
  var cipher = crypto.createCipher(algorithm,pword);
  var crypted = Buffer.concat([cipher.update(buffer),cipher.final()]);
  return crypted; //.toString('base64');
}
 
function decrypt(buffer,pword){
  pword = pword.substr(0,31);
  var decipher = crypto.createDecipher(algorithm,pword);
  var dec = Buffer.concat([decipher.update(buffer) , decipher.final()]);
  return dec;
}
function calculateHash(txt) {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(txt).digest('hex');
}

// Exact 9-decimal helpers for pLedger amounts.  The ledger columns are
// DECIMAL(29,9); depending on the mysql driver's big-number settings they
// arrive as strings or already-rounded Numbers.  Compare and do arithmetic in
// BigInt units so the result never depends on that representation.
const PAY_SCALE = 1000000000n;
function amountToUnits(value) {
  const s = value === null || value === undefined ? '' : String(value).trim();
  if (!/^\d+(?:\.\d{1,9})?$/.test(s)) return null;
  const [whole, fraction = ''] = s.split('.');
  return BigInt(whole) * PAY_SCALE + BigInt((fraction + '000000000').slice(0, 9));
}
function amountFromUnits(units) {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const padded = abs.toString().padStart(10, '0');
  return (negative ? '-' : '') + padded.slice(0, -9) + '.' + padded.slice(-9);
}

/*********************************************
PeerPay Receptor Node: listens on port 
==============================================
This port is used for your regular apps to interact
with a peerPayCell on the PeerPay Payment network;
*/
const ftreeRoot = 'ftree/';

class peerShardToken{
   constructor(){
      this.publicKey   = null;
      this.privateKey  = null;
      this.signingKey  = null;
      this.openWallet();
   }
   calculateHash(txt) {
      const crypto = require('crypto');
      return crypto.createHash('sha256').update(txt).digest('hex');
   }
   signToken(token) {
      const sig = this.signingKey.sign(calculateHash(token), 'base64');
      const hexSig = sig.toDER('hex');
      return hexSig;
   }   
   openWallet(){
      var keypair = null;
      try {keypair =  fs.readFileSync('keys/peerShardToken.key');}
      catch {console.log('no wallet file found');}
      this.publicKey = null;
      if (keypair){
        try {
	  const pair = keypair.toString();
	  const j = JSON.parse(pair);
          this.publicKey     = j.publicKey;
          this.privateKey    = j.privateKey;
          this.shardOwnMUID  = j.shardOwnMUID;
	  this.shardCipher   = j.shardCipher;
          this.crypt         = new pcrypt(this.shardCipher);
          this.signingKey    = ec.keyFromPrivate(this.privateKey);
        }
        catch(err) {console.log('wallet file not valid', err);process.exit();
	}
      }
      else {
        const key = ec.genKeyPair();
        this.publicKey = key.getPublic('hex');
        this.privateKey = key.getPrivate('hex');

        console.log('Generate a new wallet key pair and convert them to hex-strings');
        var mkybc = bitcoin.payments.p2pkh({ pubkey: new Buffer.from(''+this.publicKey, 'hex') });
        this.branchMUID = mkybc.address;

        const pmc = ec.genKeyPair();
        this.pmCipherKey  = pmc.getPublic('hex');

        console.log('Generate a new wallet cipher key');
        mkybc = bitcoin.payments.p2pkh({ pubkey: new Buffer.from(''+this.pmCipherKey, 'hex') });
        this.shardCipher = mkybc.address;

        var wallet = '{"shardOwnMUID":"'+ this.branchMUID+'","publicKey":"' + this.publicKey + '","privateKey":"' + this.privateKey + '",';
        wallet += '"shardCipher":"'+this.shardCipher+'"}';
        console.log(wallet);
	fs.writeFile('keys/peerShardToken.key', wallet, function (err) {
          if (err) throw err;
         //console.log('Wallet Created And Saved!');
        });
      } 
    } 
}; 

class peerPaysCellReceptor{
  constructor(peerTree,recPort=13361){
    this.peer = peerTree;
    this.port = recPort;
    this.allow = ["127.0.0.1"];
    this.endPoints = null;
    this.endPointWatchTimer = 5*60*1000;
    this.readConfigFile();
    console.log('ATTACHING - cellReceptor on port'+recPort);
    console.log('GRANTING cellRecptor access to :',this.allow);
    this.results = ['empty'];
    const options = {
      key: fs.readFileSync('keys/privkey.pem'),
      cert: fs.readFileSync('keys/fullchain.pem')
    };
    this.shardToken = new peerShardToken();
    var bserver = https.createServer(options, (req, res) => {
      if (req.url == '/keyGEN'){
        // Generate a new key pair and convert them to hex-strings
        const key = ec.genKeyPair();
        const publicKey = key.getPublic('hex');
        const privateKey = key.getPrivate('hex');
        console.log('pub key length' + publicKey.length,publicKey);
        console.log('priv key length' + privateKey.length,publicKey);
        res.writeHead(200);
        res.end('{"publicKey":"' + publicKey + '","privateKey":"' + privateKey + '"}');
      }
      else {
        if (req.url.indexOf('/netREQ') == 0){
	  if (req.method == 'POST') {
            var body = '';
            req.on('data', (data)=>{
              body += data;
              // Too much POST data, kill the connection!
              //console.log('body.length',body.length);
              if (body.length > 300000000){
                console.log('max datazize exceeded');
                req.connection.destroy();
              }
            });
            req.on('end', ()=>{
              var j = null;
              try {
                j = JSON.parse(body);
              }
              catch(err){
                res.setHeader('Content-Type', 'application/json');
                res.writeHead(200);
	        res.end('{"result":"json parse error:","data","'+body+'"}');
		console.log('json error : ',body);
                return;
	      }	 
              if (this.checkBorgToken(j,res) === false){
                return;
              } 
              
	      res.setHeader('Content-Type', 'application/json');
              res.writeHead(200);

              if (j.msg.req == 'createOpeningBalance'){
                this.reqCreateOpeningBalance(j.msg,res,j.borgToken);
                return;
              }
              if (j.msg.req == 'makeUserTransaction'){
                this.reqMakeUserTransaction(j.msg,res,j.borgToken);
                return;
	      }	      
              if (j.msg.req == 'getUserBalance'){
                this.reqUserBalance(j.msg,res);
                return;
              }
              if (j.msg.req == 'getUserTransactions'){
                this.reqUserTransactions(j.msg,res,j.borgToken);
                return;
              }
	      if (j.msg.req === 'selectEndPoints'){
                this.selectEndPoints(j.msg, res)
                return;
              }
              res.end('{"netReq":"action '+j.msg.req+' not found"}');
            });
          }
	}	
        else {
          res.end('Wellcome To The PeerTree KeyGEN Server\nUse end point /keyGEN to request key pair');
        }
      }
    });
  
    bserver.on('connection', (sock)=> {
      if (this.allow.indexOf(sock.remoteAddress) < 0){
        //sock.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      } 
    });
    bserver.listen(this.port);
    this.watchEndPoints();
    console.log('peerPays Payment Receptor running on port:'+this.port);
  }
  checkBorgToken(j,res) {

    let doTry = this.peer.net.verifyLogin(j);
    if (doTry.result === true){
      return true;
    }
    // Reject Request.
    console.log(`checkBorgToken():: doTry`,doTry,j);
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(450);
    res.end(`{"result":false,"error": "Invalid BorgToken Request Rejected","msg":"${doTry.msg}"}`);
    return false;
  }
  // A payment is authorised by its own signature, not by the identity that
  // submits it to this cell.  That lets a trusted relay (e.g. BTrader) submit
  // a user-signed deposit, and lets an escrow-key holder submit a signed
  // payout from the escrow address.  All three bindings are required:
  //   trans.from === payment.from
  //   auth.tx      === sha256(JSON.stringify(payment))   (ledger / dedup id)
  //   p2pkh(auth.pubKey) === payment.from                 (signer is the payer)
  // Otherwise a signed payment could be replayed under a fresh auth.tx, or a
  // relayer could attach its own key while claiming somebody else's address.
  verifySignedPayment(trans) {
    try {
      if (!trans || !trans.payment || !trans.auth) return false;
      const payment = trans.payment;
      const auth    = trans.auth;
      if (!payment.from || !auth.pubKey || !auth.signature) return false;
      if (trans.from !== payment.from) return false;

      const msgHash = calculateHash(JSON.stringify(payment));
      if (!auth.tx || auth.tx !== msgHash) return false;

      const signer = bitcoin.payments.p2pkh({ pubkey: Buffer.from(String(auth.pubKey), 'hex') });
      if (signer.address !== payment.from) return false;

      const publicKey = ec.keyFromPublic(auth.pubKey, 'hex');
      return publicKey.verify(msgHash, auth.signature);
    }
    catch (err) {
      console.log('verifySignedPayment():: ', err.message);
      return false;
    }
  }
  async watchEndPoints() {
    try {
      let maxIPs = this.peer.net.maxEndPoints;
      if (maxIPs > this.peer.net.rnet.r.lnode) maxIPs = this.peer.net.rnet.r.lnode;

      const j = { shard: { nCopys: maxIPs } };

      console.log(`watchEndPoints():: fetching endpoints…`);

      let IPs = await this.peer.receptorReqNodeList(j);

      // results is a Map<ip, replyObject> — take the keys (the IPs)
      const ipList = Array.from(IPs.keys());          // or [...IPs.keys()]
      IPs = ipList.map(IP => `https://${IP}:${this.port}`);

      // Store them
      this.endPoints = [...IPs];

      console.log(`watchEndPoints():: updated endpoints:`, this.endPoints);

    } catch (err) {
      console.error("watchEndPoints() error:", err);
    }

    // Schedule next update
    setTimeout(() => this.watchEndPoints(), this.endPointWatchTimer);
  }
  selectEndPoints(j, res) {
    if (!this.endPoints || this.endPoints.length === 0) {
      return res.end(`{"result":"noEndpoints"}`);
    }

    res.end(JSON.stringify({
      result: "listOK",
      useReceptors: this.endPoints
    }));
  }
  readConfigFile(){
     var conf = null;
     try {conf =  fs.readFileSync('keys/ftreeFileMgr.conf');}
     catch {console.log('no config file found');}
     if (conf){
       try {
         conf = conf.toString();
         const j = JSON.parse(conf);
         this.port   = j.receptor.port;
         this.allow  = j.receptor.allow;
       }
       catch(err) {
         console.log('conf file not valid', err);
       }
     }
  }
  openShardKeyFile(j){
    const bitToken = bitcoin.payments.p2pkh({ pubkey: new Buffer.from(''+this.shardToken.publicKey, 'hex') }); 
    var mToken = {
      publicKey   : this.shardToken.publicKey,
      ownMUID     : bitToken.address,
      privateKey  : '************' // create from public key using bitcoin wallet algorythm.
    };
    return mToken;
  }
  async reqDeleteShard(j,res){
    var dres = {result : 0, msg : 'no shards deleted'};

    j.shard.token = this.openShardKeyFile(j);
    j.shard.signature = this.signRequest(j);

    j.shard.signature = this.signRequest(j);
    dres = await this.peer.receptorReqDeleteMyShard(j);
    res.end('{"result" : '+dres+'}');
  }
  bufferToBase64(arr){
    var i, str = '';
    for (i = 0; i < arr.length; i++) {
      str += '%' + ('0' + arr[i].toString(16)).slice(-2);
    }
    return decodeURIComponent(str);
  }
  signRequest(j){
    const stoken = j.shard.token.ownMUID + new Date(); 
    const sig = {
      ownMUID : j.shard.token.ownMUID,
      token : stoken,
      pubKey : this.shardToken.publicKey,
      signature : this.shardToken.signToken(stoken)
    }
    return sig;
  }
  async reqCreateOpeningBalance(j,res,borgToken){
    console.log(`reqCreateOpeningBalance():: `,j,borgToken);

    // Examine the transaction: it must be a zero-amount self transaction,
    // signed by the address it opens (self-submitted or relayed).  The
    // signature is the authority; the submitter's borgToken need not be that
    // address, which is what lets an escrow key holder open its account.
    let trans = j.trans;
    if (!trans || !trans.payment || trans.from !== trans.payment.to || trans.from !== trans.payment.from ||
        trans.payment.amount !== '0.000000000' || !this.verifySignedPayment(trans)){
      res.end('{"result":"tranFail","trans": '+ JSON.stringify(trans) +',"error" : "Invalid Opening Balance Transaction..."}');
      return;
    }

    //check for existing balance
    const bal = await this.peer.receptorReqUserBalance(j);
    
    if (bal.confirms > 0) {
      res.end('{"result":"tranFail","balance":'+bal.balance+',"confirms":'+bal.confirms+',"error" : "Account Already Exists..."}');
      return;
    }
    var IPs = await this.peer.receptorReqNodeList(j);
    availTranNodes = IPs.size;

    if (IPs.size == 0){
      res.end('{"result":"transFail","nRecs":0,"peerPays":"No Nodes Available Right Now"}');
      return;
    }
    var n = 0;
    var hosts = [];
    var nStored = 0;
    for (var [IP,pow] of IPs){
      try {
        j.pow = pow;
        var qres = await this.peer.receptorReqMakeUserTrans(j,IP);
        if (qres){
          nStored = nStored +1;
          hosts.push({host:qres.remMUID,ip:qres.remIp});
        }
      }
      catch(err) {
        console.log('peerPays transaction failed on:',IP);
      }
      console.log('n is:',n,'length:: ',IPs.size);
      if (n==IPs.size -1){
        const IPsOnly = Array.from(IPs.keys());
        if (nStored > 0) {
          await this.reqConfirmUserTrans(IPsOnly,j);  // notify hosts it is safe to set the confirmation status for the the txID
          res.end('{"result":"tranOK","nCopies":'+nStored+',"txID":"'+j.trans.auth.tx+'","hosts":'+JSON.stringify(hosts)+'}');
          return;
        }
        res.end('{"result":"transFail","nCopies":0,"peerPays":"No Confirmations"}');
        return;
      }
      n = n + 1;
    }
    return;
  }
  async reqMakeUserTransaction(j,res,borgToken){
    console.log('reqMakeUserTransaction:',j);

    // Accept a valid signed payment from its payer (self-submit) or from a
    // trusted relay submitting the payer's signed transaction (e.g. BTrader
    // forwarding a user-signed deposit).  verifySignedPayment binds auth.tx
    // to the payment and the signing key to payment.from, so a relay can not
    // alter the payment, forge the sender, or replay it under a new tx id.
    let trans = j.trans;
    const amountUnits = trans && trans.payment ? amountToUnits(trans.payment.amount) : null;
    if (amountUnits === null || !this.verifySignedPayment(trans)){
      res.end(JSON.stringify({ result: 'tranFail', trans: trans, error: 'Invalid or Unauthorized Transaction...' }));
      return;
    }    
    const bal = await this.peer.receptorReqUserBalance(j);
    const balUnits = amountToUnits(bal.balance);
    if (balUnits === null || balUnits < amountUnits){
      res.end('{"result":"tranFail","balance":'+bal.balance+',"confirms":'+bal.confirms+',"error" : "Insuficient Funds..."}');
      return;
    }

    var IPs = await this.peer.receptorReqNodeList(j);
    availTranNodes = IPs.size;

    console.log('XXRANDNODES:',IPs,availTranNodes);
    if (IPs.size == 0){
      res.end('{"result":"transFail","nRecs":0,"peerPays":"No Nodes Available Right Now"}');
      return;
    }
    var n = 0;
    var hosts = [];
    var nStored = 0;
    for (var [IP,pow] of IPs){
      try {
        j.pow = pow;
        var qres = await this.peer.receptorReqMakeUserTrans(j,IP);
        if (qres){
          nStored = nStored +1;
          hosts.push({host:qres.remMUID,ip:qres.remIp});
        }
      }
      catch(err) {
        console.log('peerPays transaction failed on:',IP);
      }
      console.log('n is:',n,'length:: ',IPs.size);
      if (n==IPs.size -1){
        const IPsOnly = Array.from(IPs.keys());
        if (nStored > 0) {
          await this.reqConfirmUserTrans(IPsOnly,j);  // notify hosts it is safe to set the confirmation status for the the txID
          res.end('{"result":"tranOK","nCopies":'+nStored+',"txID":"'+j.trans.auth.tx+'","hosts":'+JSON.stringify(hosts)+'}');
          return;
        }
        res.end('{"result":"transFail","nCopies":0,"peerPays":"No Confirmations"}');
        return;
      }
      n = n + 1;
    }
    return;
  }
  reqConfirmUserTrans(hosts,j){
    return new Promise( async (resolve,reject)=>{
      var nConf = 0;
      console.log('reqConfirmUserTrans::',hosts,j);
      for (var IP of hosts){
        try {
          var qres = await this.peer.receptorReqConfirmUserTrans(j,IP);
          if (qres){
            nConf = nConf +1;
          }
        }
        catch(err) {
          console.log('peerPays transaction failed on:',IP);
        }
      }
      resolve(nConf);
    });
  }
  async reqUserBalance(j,res){
    const balance = await this.peer.receptorReqUserBalance(j);
    const result = {
      result : true,
      balance : balance
    }
    res.end(JSON.stringify(result));
  }
  async reqUserTransactions(j,res,borgToken){
    console.log(`reqUserTransactions():: j`,j);
    // examin request for owner consent.
    let trans = j.trans;
    const reqAdr = j.userUID ?? j.user;

    if (reqAdr !== borgToken.Address){
      res.end('{"result":"tranFail","trans": JSON.stringify(trans),"error" : "Viewing User Transaction History Requires Owner Consent..."}');
      return;
    }

    const tranList = await this.peer.receptorReqUserTransactions(j);
    const result = {
      result       : tranList.result,
      transactions : Array.from(tranList.transactions.values()),
      warnings     : tranList.warnings
    }
    res.end(JSON.stringify(result));
  }};
/*----------------------------
End Receptor Code
=============================
*/
var dba = null
try {dba =  fs.readFileSync('paysdbconf');}
catch {console.log('database config file `dbconf` NOT Found.');}
try {dba = JSON.parse(dba);}
catch {console.log('Error parsing `dbconf` file');}

let reconnectTimer = null;
function scheduleReconnect(delay = 2000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    con = createConnection();
  }, delay);
  if (reconnectTimer.unref) reconnectTimer.unref();
}

let con = createConnection();

function createConnection() {
  const connection = mysql.createConnection({
    host:"127.0.0.1",
    user: dba.user,
    password: dba.pass,
    database: "peerPay",
    dateStrings: "date",
    multipleStatements: true,
    supportBigNumbers : true
  });
  connection.connect((err) => {
    if (err) {
      console.error('Error connecting to database:', err);
      if (con === connection) {
        con = null;
        scheduleReconnect(2000);
      }
    } else {
      console.log('Connected to database');
    }
  });

  connection.on('error', (err) => {
    console.error('BORG:MySQL Error:', err);
    if (err.fatal || err.code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR' || err.code === 'ECONNRESET') {
      console.log('Reconnecting after fatal error...');
      if (con !== connection) return;
      con = null;
      try {
        connection.removeAllListeners('error');
        connection.destroy();
      } catch (e) {
        console.log('connection.destroy():: failed', e.message);
      }
      scheduleReconnect(1000);
    }
  });

  return connection;
}

let heartbeatInFlight = false;
function heartbeat() {
  if (!con) {
    console.log('⚠️HeartBeat: No connection ');
    return;
  }
  if (heartbeatInFlight) return;

  const target = con;
  heartbeatInFlight = true;
  target.ping((err) => {
    heartbeatInFlight = false;
    if (target !== con) return;
    if (err) {
      console.error('BORG::mySQL::Heartbeat failed, attempting to reconnect...', err);
      con = null;
      try {
        target.removeAllListeners('error');
        target.destroy();
      } catch (e) {
        console.log('connection.destroy():: failed', e.message);
      }
      scheduleReconnect(500);
    }
  });

  // resetDb() uses the mysql2 pool; keep one pooled connection warm too.
  if (pool) {
    pool.query('SELECT 1', (err) => {
      if (err) console.error('BORG::pool::Heartbeat failed:', err.code || err.message);
    });
  }
}
const heartbeatInterval = setInterval(heartbeat, 3000);
if (heartbeatInterval.unref) heartbeatInterval.unref();
console.log('Heartbeat system initialized.');

var mysqlp = require('mysql2');
var pool  = mysqlp.createPool({
  connectionLimit : 100,
  host            : '127.0.0.1',
  user: dba.user,
  password: dba.pass,
  database: "peerPay",
  dateStrings     : "date",
  multipleStatements: true,
  supportBigNumbers : true,
  enableKeepAlive : true,
  keepAliveInitialDelay: 10000
});

pool.on('connection', (connection) => {
  connection.on('error', (err) => {
    console.error('BORG:POOL:Connection error:', err);
    if (err.fatal ||
        err.code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR' ||
        err.code === 'ECONNRESET') {
      console.log('Removing faulty connection...');
      connection.destroy(); // Remove bad connection
    }
  });
});

pool.on('error', (err) => {
  console.error('BORG:POOL:Error:', err.code || err.message);
});

function dbConFail(resolve,msg){
  console.log(msg);
  return resolve({result:false,msg:'dbERROR : '+msg});
}
function dbResult(con,resolve,value){
  con.release();
  return resolve({result:true,value:value});
}
function dbFail(con,resolve,msg){
  con.rollback();
  con.release();
  console.log('dbFAIL::',msg);
  return resolve({result:false,msg:'dbERROR : '+msg});
}
function getRandomInt(max) {
  return Math.floor(Math.random() * Math.floor(max));
}
class peerPaysObj {
  constructor(peerTree,reset){
    this.reset      = reset;
    this.isRoot     = null;
    this.status     = 'starting';
    this.net        = peerTree;
    this.receptor   = null;
    this.wcon       = new MkyWebConsole(this.net,con,this,'peerPaysCell');
  }
  startCell(){
    this.myPeers    = [];
    this.init();
  
    this.setNetErrHandle();
    this.sayHelloPeerGroup();
  }
  attachReceptor(inReceptor){
    this.receptor = inReceptor;
  }	  
  setNetErrHandle(){
    this.net.on('mkyRejoin',(j)=>{
      console.log('Network Drop Detected',j);
      this.status = 'starting';
      this.init();
    });
  }
  async init(){
    if (this.reset){
      await this.resetDb();
    }
  }
  /****************************************************************
  Local Modules
  =================================================================
  */
  getGoldRate(){
    return new Promise( (resolve,reject)=>{
      const https = require('https');

      const pmsg = {msg : 'sendGoldRate'}
      const data = JSON.stringify(pmsg);

      const options = {
        hostname : 'www.bitmonky.com',
        port     : 443,
        path     : '/whzon/bitMiner/getGoldRate.php',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': data.length
        }
      }
      const req = https.request(options, res => {
        var rdata = '';
        res.on('data', d => {
          console.log(d);
          rdata += d;
        });
        res.on('end',()=>{
          var reply = null;
          console.log('getGold Rate returned',rdata);
          try {reply = JSON.parse(rdata);}
          catch(err) {reply = {mkyRate:0.0};}
          resolve(reply.mkyRate);
        });
      });

      req.on('error', error => {
        console.error(error)
        resolve(0.0);
      });

      req.write(data);
      req.end();
    });
  }
  resetDb(){
    return new Promise( (resolve,reject)=>{
      var SQL = "";
      SQL =  "truncate table peerPay.accounts; ";
      SQL += "truncate table peerPay.accountsFolder; ";
      SQL += "truncate table peerPay.gPowKeys; ";
      SQL += "truncate table peerPay.payCells; ";
      SQL += "truncate table peerPay.qryLedgerResults; ";

      return pool.getConnection((err, con)=>{
        if (err){
          return dbConFail(resolve,err);
        }
        return con.query(SQL, async (err, result, fields)=>{
          if (err) {return dbFail(con,resolve,err+SQL);}
          console.log('Database Reset: connection released');
          return dbResult(con,resolve,'OK');
        });
      });
    });
  }
  sayHelloPeerGroup(){
    var breq = {
      to : 'peerPayCells',
      req : 'hello',
    }
    //console.log('bcast greeting to shardCell group: ',breq);
    this.net.broadcast(breq);
    const gtime = setTimeout( ()=>{
      this.sayHelloPeerGroup();
    },12*1000);
  }
  /*******************************************************************
  Network Handlers
  ====================================================================
  */
  handleXhrError(j){
    if (!j.msg)
      return;    
    const msg = j.msg;
  }
  handleReq(res,j){
    //console.log('root recieved: ',j);
    if (j.req == 'makeUserTrans'){
      this.doMakeUserTrans(j,res);
      return true;
    }
    if (j.req == 'confirmUserTrans'){
      this.doConfirmUserTrans(j,res);
      return true;
    }
    if (!this.isRoot && this.status != 'Online'){
      this.net.endRes(res,'');
      return true;
    }
    return false;
  }
  handleReply(j){
    //console.log('\n====================\nXXXPayCell reply handler',j);
    if (j.reply == 'helloBack'){
      this.doCountMyPeers(j.remIp);
    }
  }
  handleBCast(j){
    //console.log('bcast received: ',j);
    if (j.remIp == this.net.nIp && j.msg?.include !== 'self') {
      //console.log('ignoring bcast to self',this.net.nIp,j);
      return;
    } else if (j.msg?.include === 'self') {
      console.log('EXCEPTION allow bcast to self',this.net.nIp,j);
    }
    if (!j.msg.to) {return;}
    if (j.msg.to == 'peerPayCells'){
      if (j.msg.req){
        if (j.msg.req == 'sendUserBalance'){
          this.doSendUserBalance(j.msg,j.remIp);
        }
        if (j.msg.req == 'sendUserTransactions'){
          this.doSendUserTransactions(j.msg,j.remIp);
        }
        if (j.msg.req == 'sendNodeList'){
          console.log('DOPOW xxxx',j.remIp,j);
          this.doPow(j.msg,j.remIp,j.msg.reqId);
        }
        if (j.msg.req == 'hello'){
          this.doReplyHelloBack(j.remIp);
        }
        if (j.msg.req == 'stopNodeGenIP'){
          console.log('DOPOW stopNodeGenIP-XX Received:',j.remIp);
          this.doPowStop(j.remIp,j.msg.reqId);
        }
      }
    } 
    return;
  }
  /******************************************************************************
  Shared Modules:
  ===============================================================================
  */
  isValidSig(sig) {
    if (!sig){console.log('remMessage signature is null',sig);return false;}
    if (sig.hasOwnProperty('pubKey') === false) {console.log('remSig.pubKey is undefined',sig);return false;}
    if (!sig.pubKey) {console.log('remSig.pubKey is empty',sig);return false;}

    if (!sig.signature || sig.signature.length === 0) {
       return false;
    }

    // check public key matches the remotes address
    var mkybc = bitcoin.payments.p2pkh({ pubkey: new Buffer.from(''+sig.pubKey, 'hex') });
    if (sig.ownMUID !== mkybc.address){
      console.log('remote wallet address does not match publickey',sig);
      return false;
    }
    //verify the signature token with the public key
    const publicKey = ec.keyFromPublic(sig.pubKey,'hex');
    return publicKey.verify(calculateHash(sig.token), sig.signature);
  }
  /********************************************************************************
  Remote Peer To Peer Modules (Replies):
  =================================================================================
  */
  doSendUserBalance(j,remIp){
     var qres = {
        req     : 'sendUserBalanceRes',
        reqId   : j.reqId,
        user    : j.user,
        result  : false,
        balance : null,
        include : 'self'
     }
     var SQL = `SELECT pledToAdr,pledFromAdr,pledToBalance,pledFrBalance, pledUnixTime from pLedger  
        where (pledToAdr = '${j.user}' or pledFromAdr = '${j.user}') and pledTxStatus = 1 order by pledUnixTime desc limit 1`;

     con.query(SQL , async(err, result,fields)=>{
       if (err){
         console.log('error reading pLedger ',err);
         qres.msg = 'Database Error:: '+ err;
       }
       else {
         if (result.length == 0){
           console.log('User Not Found On This Node.');
           qres.msg = 'User Not Found On This Node';
         }
         else {
           qres.result = true;
           qres.balance = result[0];
         }
       }
       console.log('sending sendUserBalanceRes :',qres);
       this.net.sendReply(remIp,qres);
     });
  }
  doSendUserTransactions(j,remIp){
     var qres = {
        req          : 'sendUserTransactionRes',
        reqId        : j.reqId,
        result       : false,
        transactions : null,
        include      : 'self'
     }
     var SQL = `SELECT * from pLedger
        where (pledToAdr = '${j.user}' or pledFromAdr = '${j.user}') and pledTxStatus = 1 order by pledUnixTime desc `;

     con.query(SQL , async(err, result,fields)=>{
       if (err){
         console.log('error reading pLedger ',err);
         qres.msg = 'Database Error:: '+ err;
       }
       else {
         var repo = null;
         if (result.length == 0){
           console.log('User Not Found On This Node.');
           qres.msg = 'No User Transaction On This Node';
         }
         else {
           qres.result = true;
           qres.transactions = result;
         }
       }
       //console.log('sending sendUserTransactions :',qres);
       this.net.sendReply(remIp,qres);
     });
  }
  doConfirmUserTrans(j,remIp){
    const checkSQL = `
        update pLedger set pledTxStatus = 1
        WHERE pledTx = '${j.trans.auth.tx}';
    `;
    console.log('doConfirmUserTrans::SQL:',checkSQL,j);
    con.query(checkSQL, async (err, result) => {
      if (err) {
        console.log('Error confirming transaction: ', err);
        this.net.sendReply(remIp, {
          req     : 'confirmUserTransRes',
          txId    : j.trans.auth.tx,
          status  : 'error',
          message : 'Database error'
        });
        return;
      }
      this.net.sendReply(remIp, {
        req    : 'confirmUserTransRes',
        txId   : j.trans.auth.tx,
        status : 'success'
      });
    });
  }
  async doMakeUserTrans(j,remIp){  //verifyAndInsertTransaction(j, remIp) {
    // 1. Verify the signature
    const isSignatureValid = this.verifySignature(j.trans.payment,j.trans.auth);
    if (!isSignatureValid) {
        console.log('Invalid signature. Transaction rejected.',isSignatureValid);
        this.net.sendReply(remIp, {
            req     : 'makeUserTransRes', 
            reqId   : j.reqId,
            status  : 'error',
            message : 'Invalid signature'
        });
        return;
    }

    // 2. Check if the transaction already exists
    const checkSQL = `
        SELECT COUNT(*) AS count 
        FROM pLedger 
        WHERE pledTx = '${j.trans.auth.tx}';
    `;

    con.query(checkSQL, async (err, result) => {
        if (err) {
            console.log('Error checking for duplicate transaction: ', err);
            this.net.sendReply(remIp, {
                req    : 'makeUserTransRes',
                reqId  : j.reqId,
                statusv: 'error',
                message: 'Database error'
            });
            return;
        }

        if (result[0].count > 0) {
            console.log('Transaction already exists. Duplicate rejected.');
            this.net.sendReply(remIp, {
                req    : 'makeUserTransRes',
                reqId  : j.reqId,
                status : 'error',
                message: 'Duplicate transaction'
            });
            return;
        }

        // 3. Get Transantion User Current Balances
        const bFrom = await this.receptorReqUserBalance(j);

        // Check for opening balance   

        if (bFrom.confirms == 0 && j.trans.payment.to === j.trans.payment.from && j.trans.payment.amount === '0.000000000'){
          console.log('Inserting New Borg User opening account');
          j.trans.payment.toBalance = '0.000000000';
          j.trans.payment.frBalance = '0.000000000';
          this.doInsertTransaction(j, remIp);
          return;
        }
  
        const bTo   = await this.receptorReqUserBalance(j,j.trans.payment.to);

        if (bFrom.confirms == 0 || bTo.confirms == 0){
          console.log('Transaction Rejected Reason - NOCONF.');
          this.net.sendReply(remIp, {
            req     : 'makeUserTransRes',
            reqId   : j.reqId,
            status  : 'error',
            message : 'NOCONF'
          });
          return;
        }

        const fromUnits   = amountToUnits(bFrom.balance);
        const toUnits     = amountToUnits(bTo.balance);
        const amountUnits = amountToUnits(j.trans.payment.amount);

        if (fromUnits === null || toUnits === null || amountUnits === null){
            console.log('Transaction Rejected Reason - BAD_AMOUNT.');
            this.net.sendReply(remIp, {
                req     : 'makeUserTransRes',
                reqId   : j.reqId,
                status  : 'error',
                message : 'BAD_AMOUNT'
            });
            return;
        }

        if (fromUnits < amountUnits){
            console.log('Transaction Rejected Reason - NSF.');
            this.net.sendReply(remIp, {
                req     : 'makeUserTransRes',
                reqId   : j.reqId,
                status  : 'error',
                message : 'NSF'
            });
            return;
        }

        // Exact 9-decimal arithmetic: the DECIMAL(29,9) values may arrive as
        // strings (or already-rounded Numbers), so never compare/subtract them
        // as JavaScript Numbers.
        j.trans.payment.frBalance = amountFromUnits(fromUnits - amountUnits);
        j.trans.payment.toBalance = amountFromUnits(toUnits + amountUnits);

        // 4. If signature is valid and transaction is not a duplicate, insert it
        this.doInsertTransaction(j, remIp);
    });
  }

  // Helper function to verify the signature
  verifySignature(payment,auth) {
    const crypto = require('crypto');
    //return true; //CDDDDG REMOVE IN PROD XXXXX
    try {
      if (!payment || !auth) return false;
      const publicKey = ec.keyFromPublic(auth.pubKey, 'hex');
      const msgHash   = calculateHash(JSON.stringify(payment));

      // auth.tx is the dedup key (pLedger.pledTx) and is NOT covered by the
      // signature, so it must equal the payment hash.  Without this check the
      // same signed payment can be replayed with a fresh auth.tx each time.
      if (!auth.tx || auth.tx !== msgHash) return false;

      // The signer must be the paying address.  The HTTP receptor used to
      // rely on trans.from === borgToken.Address for this; a relayed payment
      // has no such borgToken, so every peer node must check the key binding.
      const signer = bitcoin.payments.p2pkh({ pubkey: Buffer.from(String(auth.pubKey), 'hex') });
      if (signer.address !== payment.from) return false;

      console.log(`verifySignature():: `,msgHash,JSON.stringify(payment));
      return  publicKey.verify(msgHash, auth.signature);
    }
    catch(err) {
      console.log('Verify Signature Error::', err);
      return null;
    }
  }
  doInsertTransaction(j, remIp) {
    console.log(j);
    var SQL = `
        INSERT INTO pLedger (
            pledPacID, pledTx, pledToAdr, pledFromAdr, pledAmount, 
            pledUnixTime, pledDate, pledToBalance,pledFrBalance, pledTxStatus, 
            pledSignature, pledSignKey
        ) VALUES (
            ${j.trans.payment.pacID}, '${j.trans.auth.tx}', '${j.trans.payment.to}', '${j.trans.payment.from}', 
            ${j.trans.payment.amount}, ${j.trans.payment.unixTime}, '${j.trans.payment.date}', 
            ${j.trans.payment.toBalance},${j.trans.payment.frBalance}, 0, '${j.trans.auth.signature}', 
            '${j.trans.auth.pubKey}'
        );
    `;

    console.log('doInsertTransaction: ' + SQL, j);

    con.query(SQL, async (err, result, fields) => {
        if (err) {
            console.log('Error inserting into pLedger: ', err);
            this.net.sendReply(remIp, {
                req     : 'makeUserTransRes',
                reqId   : j.reqId,
                status  : 'error',
                message : 'Database error'
            });
        } else {
            console.log('Transaction inserted successfully:', result);
            this.net.sendReply(remIp, {
                req        : 'makeUserTransRes',
                reqId      : j.reqId,
                status     : 'success',
                insertedId : result.insertId
            });
        }
    });
  }  
  composeRepoSig(j){
    var sig = {
      pubKey    : j.repoPubKey,
      ownMUID   : j.repoOwner,
      token     : j.repoOwner+j.repoName+j.repoHash,
      signature : j.repoSignature
    }
    return sig;
  }
  /**********************************************************************
  Local Node BroadCasts:
  =======================================================================
  */
  receptorReqStopIPGen(work,reqId){
    var req = {
      to    : 'peerPayCells',
      req   : 'stopNodeGenIP',
      reqId : reqId,
      work  : work
    }
    this.net.broadcast(req);
  }
  getActivePayerList(j){
    return new Promise( (resolve,reject)=>{
      var mkyReply = null;
      const maxIP = j.repo.nCopys;
      var   IPs = [];
      const gtime = setTimeout( ()=>{
        console.log('getActivePayerList():: Request Timeout:');
        this.net.removeListener('mkyReply', mkyReply);
        resolve(IPs);
      },7*1000);

      var req = {
        to : 'peerPayCells',
        req : 'sendActivePayer',
        repo : j.repo
      }

      this.net.broadcast(req);
      this.net.on('mkyReply', mkyReply = (r)=>{
        if (r.req == 'activePayerIP'){
          console.log('mkyReply Active Payer is:',r);
          if (this.verifyActivePayer(r)){
            if (IPs.length < maxIP && !IPs.includes(r.remIp)){
              IPs.push(r.remIp);
            }
            else {
              clearTimeout(gtime);
              this.net.removeListener('mkyReply', mkyReply);
              resolve(IPs);
            }
          }
        }
      });
    });
  }
  verifyActivePayer(r){
     console.log('verifyActivePayer: ',r);
     var signature = this.composeRepoSig(r.repo);
     console.log('building ActiveRep Signature',signature);
     if (this.isValidSig(signature)){ 
       console.log('ActiveRep Signature Is Valid:',signature);
       return true;
     }
     return false;
  }	  
  receptorReqNodeList(j){
    return new Promise( (resolve,reject)=>{
      var mkyReply = null;
      const maxIP = availTranNodes; 
      var results = new Map();
      
      const gtime = setTimeout( ()=>{
        console.log('Send Node List Request Timeout:',j,results);
        this.net.removeListener('mkyReply', mkyReply);
        resolve(results);
      },3*1000);

      const reqId = crypto.randomUUID();
      var req = {
        to    : 'peerPayCells',
        req   : 'sendNodeList',
        reqId : reqId,
        difficulty : 2,
        nodes : maxIP,
        work  : crypto.randomBytes(20).toString('hex') 
      }

      this.net.broadcast(req);
      this.net.on('mkyReply', mkyReply = (r)=>{
        if (r.req == 'pNodeListGenIP' && r.reqId == reqId){
          const checkPOW = this.net.gpow.doVerifyProof(r,req.difficulty);
          console.log('mkyReply NodeGen is:',checkPOW);
          const isThere = results.get(r.remIp);
          if (results.size < maxIP && !isThere && checkPOW){
            results.set(r.remIp,r);
          }
          else {
            this.receptorReqStopIPGen(req.work,reqId);
            clearTimeout(gtime);
            this.net.removeListener('mkyReply', mkyReply);
            resolve(results);
          }
        }
      });
    });
  }
  doPowStop(remIp){
    this.net.gpow.doStop(remIp);
  }
  doPow(j,remIp){
    this.net.gpow.doPow(j.difficulty,j.work,remIp,j.reqId);
  }
  doReplyHelloBack(remIp){
    var reply = {
      to   : 'peerPayCells',
      reply : 'helloBack'
    }
    //console.log('Sending reply helloBack::',remIp,reply);
    this.net.sendReply(remIp,reply);
  }
  doCountMyPeers(remIp){
    if (!this.isInMyPeers(remIp)){
      this.myPeers.push({IP:remIp,lastCall:Date.now()});
    }

    // count peers but first check lastCall time;
    const ctime = Date.now(); 
    const ptimeout = 20000;
    // Use filter to safely create a new array without timed-out peers
    this.myPeers = this.myPeers.filter(p => {
      const timeSinceLastCall = ctime - p.lastCall;
      return timeSinceLastCall <= ptimeout;
    });
    if (availTranNodes != this.myPeers.length){
      availTranNodes = this.myPeers.length;
      console.log('availTranNodes is now',availTranNodes);
    }
    return;    
  }
  isInMyPeers(remIp){
     for (let p of this.myPeers){
       if (p.IP === remIp){
         p.lastCall = Date.now();
         return true;
       }
     }
     return false;
  }
  /****************************************************************************
  Peer To Peer Requests:
  =============================================================================
  */
  extractBalance(r,userUID){
    //console.log('ExtractingBalance::',r,userUID);
    if (userUID == r.pledToAdr)
      return r.pledToBalance;
    return r.pledFrBalance;
  }
  receptorReqMakeUserTrans(j,toIp){
    console.log('receptorReqMakeUserTrans',j);
    return new Promise( (resolve,reject)=>{
     const reqId      = crypto.randomUUID();
     var mkyReply = null;
      const gtime = setTimeout( ()=>{
        console.log('PeerPay MakeUserTrans Request Timeout:');
        this.net.removeListener('mkyReply', mkyReply);
        resolve(null);
      },20000);

      var req = {
        to    : 'peerPayCells',
        req   : 'makeUserTrans',
        reqId : reqId,
        user  : j.userUID,
        trans : j.trans
      }

      console.log('sending request: ',req,toIp);
      this.net.sendMsg(toIp,req);

      // Handle bcast replies;

      this.net.on('mkyReply',mkyReply = (r) =>{
        console.log('receptorReqMakeUserTrans():: Got Response:: ', r);
        if (r.req == 'makeUserTransRes' && r.reqId == reqId && r.remIp == toIp){
          clearTimeout(gtime);
          this.net.removeListener('mkyReply', mkyReply);
          resolve(r);
        }
      });
    });
  }
  receptorReqConfirmUserTrans(j,toIp){
    console.log('receptorReqConfirmUserTrans',j);
    return new Promise( (resolve,reject)=>{
      var mkyReply = null;
      const gtime = setTimeout( ()=>{
        console.log('PeerPay ConfirmUserTrans Request Timeout:');
        this.net.removeListener('mkyReply', mkyReply);
        resolve(null);
      },5000);

      var req = {
        to    : 'peerPayCells',
        req   : 'confirmUserTrans',
        user  : j.userUID,
        trans : j.trans
      }

      console.log('sending request: ',req,toIp);
      this.net.sendMsg(toIp,req);

      // Handle bcast replies;

      this.net.on('mkyReply',mkyReply = (r) =>{
        console.log('receptorReqConfirmUserTrans():: Got Response:: ', r);
        if (r.req == 'confirmUserTransRes' && r.txId == j.trans.payment.tx && r.remIp == toIp){
          clearTimeout(gtime);
          this.net.removeListener('mkyReply', mkyReply);
          resolve(r);
        }
      });
    });
  }
  receptorReqUserBalance(j,adrTo=null){
    console.log('receptorReqUserBalance',j,'adrTo:',adrTo);
    return new Promise( (resolve,reject)=>{
       const reqId      = crypto.randomUUID();
       var   curBalance = 0;
       var mkyReply = null;
       var bal = {
         balance  : curBalance,
         time     : 0,
         confirms : 0
      }
      const gtime = setTimeout( ()=>{
        console.log('PeerPay GetUserBalance Request Timeout:');
        this.net.removeListener('mkyReply', mkyReply);
        resolve(bal);
      },1500);

      var reqAdr = j?.trans?.from ?? j.userUID ?? j.user;
      if (adrTo) {
        reqAdr = adrTo;
      } 
      var req = {
        to    : 'peerPayCells',
        req   : 'sendUserBalance',
        reqId : reqId,
        user  : reqAdr,
        include  : 'self'  
    }

      console.log('bcasting request: ',req);
      this.net.broadcast(req);

      // Handle bcast replies;

      this.net.on('mkyReply',mkyReply = (r) =>{
        if (r.req == 'sendUserBalanceRes' && reqId == r.reqId && reqAdr == r.user && r.result ){
          console.log('receptorReqUserBalance():: Got Response:: ', r,'bal::',bal);
          let inBalance = this.extractBalance(r.balance,reqAdr);
          if (bal.time === 0 ){  // first response
             bal.confirms = 1;
             bal.balance  = inBalance;
          }
          else if (r.balance.pledUnixTime > bal.time) {  // higher timestamp found use this one.
             bal.confirms = 1;
             bal.balance  = inBalance;
          }
          else if (r.balance.pledUnixTime === bal.time) {
             if (inBalance != curBalance) {  // Error!!! all balances for same timestamp should be the same!
                console.log(`Balance coruption encountered!`,req,r);
                // throw error here.
                clearTimeout(gtime);
                this.net.removeListener('mkyReply', mkyReply);
                bal.balance  = 0;
                bal.confirms = 0;
                bal.error    = 'CORUPTBALANCE';
                resolve(bal);
                return;
             }
             else {
               bal.confirms += 1;
               bal.balance = inBalance;
             }
          }
          else {
            return;
          }
          curBalance = inBalance;
          bal.time   = r.balance.pledUnixTime;

          var maxConf = maxTranCopies;
          if (availTranNodes < maxTranCopies){
             maxConf = availTranNodes;
          } 
          if (bal.confirms > maxConf - 1){
            clearTimeout(gtime);
            this.net.removeListener('mkyReply', mkyReply);
            resolve(bal);
          }
        }
      });
    });
  }
  receptorReqUserTransactions(j) {
    return new Promise((resolve) => {

      const uTrans = {
        result       : false,
        transactions : new Map(),   // key: pledTx, value: transaction object
        warnings     : false
      };

      const reqId = crypto.randomUUID();

      const gtime = setTimeout(() => {
        console.log('PeerPay GetUserTransaction Request Timeout:');
        this.net.removeListener('mkyReply', mkyReply);
        resolve(uTrans);
      }, 2500);

      const reqAdr = j.userUID ?? j.user;

      const req = {
        to    : 'peerPayCells',
        req   : 'sendUserTransactions',
        reqId : reqId,
        user  : reqAdr,
        include  : 'self'
      };

      this.net.broadcast(req);

      let nres = 0;

      const mkyReply = (r) => {
        if (r.req === 'sendUserTransactionRes' && r.reqId === reqId && r.result) {
          console.log(`XXX-sendUserTransactionRes`,r.remIp,availTranNodes);
          nres += 1;

          for (const trans of r.transactions) {
            const key = trans.pledTx;

            if (!uTrans.transactions.has(key)) {
              // First time seeing this transaction
              trans.confirms = 1;
              uTrans.transactions.set(key,trans);

            } else {
              // Already have a transaction with this pledTx
              const existing = uTrans.transactions.get(key);

              if (this.transactionsMatch(existing, trans)) {
                // Safe to increment confirms
                existing.confirms += 1;
              } else {
                console.error('receptorReqUserTransactions():: Transaction mismatch for pledTx:', key, 'Existing:', existing,'Incoming:', trans);
                uTrans.warnings = true;
              }
            }
          }

          if (nres > availTranNodes) {
            clearTimeout(gtime);
            this.net.removeListener('mkyReply', mkyReply);
            uTrans.result = true;
            resolve(uTrans);
          }
        }
      };

      this.net.on('mkyReply', mkyReply);
    });
  }

  transactionsMatch(a, b) {
    return (
      a.pledAmount    === b.pledAmount &&
      a.pledFromAdr   === b.pledFromAdr &&
      a.pledToAdr     === b.pledToAdr &&
      a.pledUnixTime  === b.pledUnixTime &&
      a.pledTxStatus  === b.pledTxStatus
    );
  }
};
function sleep(ms){
    return new Promise(resolve=>{
        setTimeout(resolve,ms)
    })
}

module.exports.peerPaysObj = peerPaysObj;
module.exports.peerPaysCellReceptor = peerPaysCellReceptor;
