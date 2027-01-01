const crypto = require("crypto");
const fs = require("fs");
process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = 0;

const https  = require('https');
const path   = require('path');

const shardSize    = 256 * 1024;
const MAX_FAIL_REQ = 8;
const MKYC_portDeepSeek = 13581;

function sleep(ms){
  return new Promise(resolve=>{
    setTimeout(resolve,ms)
  });
}
class Mutex {
  constructor() {
    this._locked = false;
    this._waiters = [];
  }

  async lock() {
    if (!this._locked) {
      this._locked = true;
     //console.log(`lock():: locking`);
      return;
    }
    return new Promise( (resolve) => {
      this._waiters.push(resolve);
     //console.log(`lock():: n waiting =`, this._waiters.length);
    });
  }

  unlock() {
    if (this._waiters.length > 0) {
      const next = this._waiters.shift();
     //console.log(`lock():: n exiting =`, this._waiters.length);
      next();
    } else {
      this._locked = false;
     //console.log(`lock():: unlocked `, this._waiters.length);
    }
  }
}

class BorgIOSmemoryMgr {
  constructor(net,borg) {
    this.net  = net;
    this.borg = borg;
    this.cell = null;
    this.streams  = new Map();     // streamId → streamMeta / conversation
    this.dstreams = new Map();
    this.memFiles = new Map();     // streamId → Buffer ( in memory file system);
    this.sentShardListener();      // start listening for sendBinShard results.
    this.shardPortals = new Map(); 
    this.initializeShardPortals();

   //console.log(`BorgIOSmemoryMgr:: shardPortals`,this.shardPortals);
  }
  initializeShardPortals() {
    const portals = this.net.portal.getPortalsAll('shardTreeCell');

    this.shardPortals = portals;   // keep original if needed
    this.shardPortalsMap = new Map();

    for (const node of portals.nodes) {
      this.shardPortalsMap.set(node.ip, {
        ip: node.ip,
        port: portals.port,
        pKey: node.pKey,
        errors: node.errors || 0,
        lastSuccess: node.date || 0,
        lastFailure: 0,
        bannedUntil: 0
      });
    }

    this.portalIndex = 0; // round‑robin index
  }  
  attachCell(cell){
   this.cell = cell;
   //console.log('hello');
  }
  storeUserMemoryToTree(weights, memStr, ownerMUID, memHash) {
    return new Promise(async(resolve,reject) => {
     //console.log('getRatedWords::');
     //console.log('ptreeStoreMem',ownerMUID, memHash, memStr, 'BorgAgentMemory', 3, weights);
  
      try {
        const j = await this.borg.PTree.ptreeStoreMem(ownerMUID, memHash, memStr, 'BorgAgentMemory', 3, weights);
       //console.log('ptreeStoreMem::result',j);
        resolve(true);
        return ; //jres.result === "memOK";
      }
      catch (error) {
       //console.error("Error storing memory:", error);
        resolve(false)
        return;
      }
    });
  }
  getRatedWords(weights, memStr) {
    return new Promise(async(resolve,reject)=>{
      const r = {
        result: false,
        weights: []
      };

      if (weights.length === 0) {
       //console.error("Weights list is undefined or null",weights,memStr);
        resolve(r);
        return;
      }

      // Split Word Groups Into Equal Weighted tokens
      weights.forEach(wrec => {
        if (wrec.word.includes(" ")) {
          const subwords = wrec.word.split(" ");
          subwords.forEach(word => {
            const w = {
              word: word,
              weight: wrec.weight
            };
            r.weights.push(w);
            r.result = true;
          });
        }
        else {
          r.weights.push(wrec);
          r.result = true;
        }
      });

      this.addMinorWordsTo(r.weights, this.prepWords(memStr));

      resolve(r);
    });
  }
  prepWords(str) {
    if (!str || str.trim() === '') return null;

    const words = [' i ', ' in ', ' on ', ' there ', ' is ', ' are ', ' as ', ' the ', ' a ', ' to ', ' and ', ' too ', ' of ', ' for '];
    words.forEach(word => {
      str = str.replace(new RegExp(word, 'gi'), ' ');
    });

    str = str.replace(/[\p{P}\p{S}]+/gu, " ").toLowerCase();

    const list = str.split(' ').map(word => word.slice(0, this.PTC_maxWordLength));
    const newStr = list.filter(word => word.trim() !== '').join(' ');

    return newStr.length > 0 ? newStr : null;
  }

  addMinorWordsTo(weights, words) {
   //console.log("Adding Minor Words:");

    const wordList = words.split(' '); // Split words by space
    wordList.forEach(word => {
      if (!this.isInWeights(weights, word)) {
        const w = {
          word: word,
          weight: 1
        };
        weights.push(w);
        ////console.log(`Minor Word Added: ${JSON.stringify(w)}`);
      }
    });

    return weights;
  }
  isInWeights(weights, word) {
    return weights.some(w => w.word === word);
  }
  async doStoreAgentMemory(agentMem){
     const fullMemory = this.net.deepClone(agentMem.memory);

     fullMemory.renderHtml = agentMem.renderHtml;
     const memStr  = JSON.stringify(fullMemory);
     const memHash = this.net.calculateHash(memStr);

     let weights  = agentMem.keyWords;
    //console.log(`doStoreMemory():: weights`,weights);

     const process = await this.getRatedWords(weights,JSON.stringify(agentMem.memory));
    //console.log(`doStoreMemory():: process.result`,process);
     if (process.result === false) {
       return false;
     }
     weights = process.weights;

    //console.log(`doStoreMemory():: final weights is `,weights);
     if (await this.storeUserMemoryToTree(weights, memStr, this.net.peerMUID, memHash)){
       const doTry = await this.uploadMemoryFile(memStr, this.net.peerMUID, memHash);
      //console.log(`doStoreMemory():: `,doTry);
     }
  }
  async doStoreMemory(memory){
     const memStr  = JSON.stringify(memory);
     const memHash = this.net.calculateHash(memStr);

     const prompt = this.buildStoreMemoryPrompt(memory);
     let weights  = await this.sendOAIPrompt(prompt);
    //console.log(`doStoreMemory():: weights`,weights);
     try {
       weights = JSON.parse(weights);
     } catch {
       weights = {keyWords:[]};
     }  
     const process = await this.getRatedWords(weights.keyWords,memStr);
    //console.log(`doStoreMemory():: process.result`,process);
     if (process.result === false) {
       return false;
     }
     weights = process.weights;
     
    //console.log(`doStoreMemory():: final weights is `,weights);
     if (await this.storeUserMemoryToTree(weights, memStr, this.net.peerMUID, memHash)){
       const doTry = await this.uploadMemoryFile(memStr, this.net.peerMUID, memHash);
      //console.log(`doStoreMemory():: `,doTry);
     }
  }
  async uploadMemoryFile(memStr,peerMUID,memHash){
    const fholder = `${memHash}.tmp`;
    const targetDir = 'uploads/';
    const targetFile = path.join(targetDir, fholder);

    fs.writeFile(targetFile, memStr, 'utf8', (err) => {
      if (err) {
       //console.log(`uploadMemoryFile():: `, { result: false, data: 'File Write Failed', error: err.message });
        return false;
      }
    });
 
   //console.log(`uploadMemoryFile():: File written successfully to ${targetFile}`);

    const j = {
       req      : 'uploadUserFile',
       fileName : `${memHash}.mem`,
       filePath : targetFile,
       mimeType : 'text/plain',
    };
     
    const p = await this.net.portal.selectPortal('shardTreeCell');

    const service = {
       endPoint : '/storeShard/',
       filename : j.filePath,
       host     : p.host,
       port     : p.port,
       raw      : true
    };

    // Try streaming file to the shardTreeCell network.
    let doTry = await this.borg.DStream.streamTo(service,'memoryfile');
   //console.log(`doUploadFile():: doTry`,doTry);
   //console.log(`doUploadFile():: hashes`,doTry.stream.shardHashes);

    if (doTry.result === 'xhrFail' || doTry?.res?.result !== 'STREAM_META_ACK'){
      let errorMsg = `doUploadFile():: stream to shard network failed Try later...`;
     //console.log(errorMsg);
      return false;
    }

    let ostream = await this.borg.DStream.uploadResult(doTry.stream.streamId);
   //console.log(`uploadMemoryFile():: ostream`,ostream,ostream.shardHashes);
    return true;
  }
  buildStoreMemoryPrompt(memory) {
    const memoryString = JSON.stringify(memory, null, 2);
  
  
    const spamWarning = `
    ⚠️ SPAM FILTER ACTIVE:
    Be active in down grading or excluding words that are intentionaly not aligned with the overall meaning of the memory so that the content
    will only be retrieved in searches that truely match the meaning of the memory. 
    `;

    return `TASK: Extract weighted keywords from memory for semantic retrieval.

    INPUT MEMORY (JSON):
    ${memoryString}

    ${spamWarning}

    OUTPUT FORMAT (ONLY JSON, no extra fields):
    {"keyWords": [{"word": "keyword", "weight": 1.0-10.0}]}

    RULES:
    1. Max 30 keywords
    2. Down grade or eliminate spammy words.
    3. Keywords may or maynot appear in the actual content
    4. Natural weight distribution (few high, some medium, many low)
    5. NO duplicates
    6. Return ONLY the JSON object

    Generate keywords now:`;
  }
  sendOAIPrompt(prompt, mod = 'deepseek-reasoner', temp = 0.0) {
    return new Promise((resolve,reject) => {
      this.connections = [];
      var stream = null;
      var newID  = null;
     //console.log('Stream Connections: ',this.connections.length);
      if (this.connections.length > 0){
        newID = this.connections.length;
       //console.log('staring new stream:',newID);
        this.connections[0].res.write(`data: ${JSON.stringify({action:"NEW_CONVERSATION::BEGIN!",id:newID})}\n\n`);
        this.connections.push({conId:newID,res:null});
      }

      const data = JSON.stringify({
        action: "getTextStream", // Ensure this matches the server logic
        prompt: prompt,
        useModel: mod,
        maxTokens: 8020,
        temperature: temp
      });

      // Define request options
      const options = {
        hostname: 'antsrv.bitmonky.com',
        port: MKYC_portDeepSeek,
        path: '/netREQ',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data, 'utf8'),
        },
      };
      var rot      = `\n\nReasoning:\n\n`;
      var finA     = `\n\nFinal Answer:\n\n`;
      var fin      = '';
      var usage    = null
      var startROT = false;
      var startFIN = false;

      // Create the HTTPS request
      const req = https.request(options, (res) => {
       //console.log(`Status Code: ${res.statusCode}`);
       //console.log('Streaming response:\n');
        // Handle incoming data as a stream
        res.on('data', (chunk) => {
          const data = chunk.toString();
          // Print the streamed data (Reasoning of Thought or Content)
          //process.stdout.write("\x1B[2J\x1B[0f");
          if (newID) stream = this.connections[newID].res;
          if (data.startsWith('data: Reasoning of Thought:')) {
             if (startROT === false) {
               if (stream) {
                 stream.write(`data: Reasoning:\n\n`);
                 this.connections[0].res.write('data: '+JSON.stringify({action:"start",id:newID})+`\n\n`);
                //console.log(rot);startROT=true;
               }
             }
             if (stream) stream.write(data.replace('data: Reasoning of Thought: ', ''));
             const bitstr = data.replace('data: Reasoning of Thought: ', '');
             process.stdout.write(bitstr);
             rot += bitstr;
          } else if (data.startsWith('data: Content:')) {
            if (startFIN === false) {if (stream) stream.write(`data: Content:\n\n`);console.log(fin);startFIN = true;}
            if (stream) stream.write(data.replace('data: Content: ', ''));
            const finstr = data.replace('data: Content: ', '');
            process.stdout.write(finstr);
            fin += finstr;
          }
          else if (data.startsWith('usage: Content:')){
            usage = JSON.parse(data.replace('usage: Content: ',''));
           //console.log(`\n\nUsage:`,usage);
          }
          else if (data.startsWith('{"result":"json parse error"}')){
           //console.log('Server Error::',data);
            fin += data;
          }
        });

        // Handle when the stream ends
        res.on('end', () => {
         //console.log('\nStream ended.');
          fin = fin.replace(/```json\n{/, "{")
                .replace(/}\n```/, "}")
                .replace(/} ```/, "}")
                .replace(/}\n```/, "}");
          if (stream) stream.end();
          resolve(fin);
        });
      });

      // Handle request error
      req.on('error', (error) => {
       //console.log('Error:', error.message);
        resolve(error.message);
      });

      // Send the request payload
      req.write(data);
      req.end();
    });
  }
  prepareTempFile(filepath, fileSize) {
    const file = filepath;
   //console.log(`prepareTempFile`,file);
    return null;

    // Check if cache file already exists
    let cacheExists = false;
    let cacheSize = 0;
    try {
      if (fs.existsSync(file)) {
        const stats = fs.statSync(file);
        cacheSize = stats.size;
        cacheExists = true;
        //console.log(`prepareTempFile():: cache file exists: ${file} (${cacheSize} bytes)`);
      }
    } catch (err) {
     //console.error("Failed to check cache file:", err);
    }

    // If cache exists and matches expected size, keep it
    if (cacheExists && cacheSize === fileSize) {
      //console.log(`prepareTempFile():: using existing cache file (${fileSize} bytes)`);
      return file;
    }

    // Otherwise, create new file or truncate existing
    // Remove old file if it exists and size doesn't match
    if (cacheExists) {
      try {
        fs.unlinkSync(file);
       //console.log(`prepareTempFile():: removed stale cache file (size mismatch: ${cacheSize} vs ${fileSize})`);
      } catch (err) {
       //console.error("Failed to remove old temp file:", err);
      }
    }

    // Pre-allocate the file to full size
    const fd = fs.openSync(file, 'w');
    fs.ftruncateSync(fd, fileSize);
    fs.closeSync(fd);
    //console.log(`prepareTempFile():: created new file (${fileSize} bytes)`);

    return file;
  }
  prepareBlobMemFile(streamId, fileSize) {

    // Remove any stale buffer
    if (this.memFiles.has(streamId)) {
      this.memFiles.delete(streamId);
    }

    // Allocate full-size buffer in RAM
    const buffer = Buffer.alloc(fileSize);

    // Store it in the memFile map
    this.memFiles.set(streamId, buffer);

    return buffer;
  }
  sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
  }

  async writeShardToFile(stream,shard) {
    const index     = shard.shardIdx;
    const isFinal   = (index === stream.count - 1);

    // 2. Validate shard hash
    const actualHash = this.sha256(shard.shard);
    if (actualHash !== expectedShardId) {
     //console.log(`writeShardToFile():: BAD_HASH `,actualHash,expectedShardId);
      return { ok: false, reason: "BAD_HASH", index };
    }
    const tempFilePath = `memories/${shard.shardId}.mem`;
    const writeStream = fs.createWriteStream(tempFilePath, { 
      flags: 'w',  // truncate/overwrite
      autoClose: true 
    });
    writeStream.write(shard.shard);
    writeStream.end();

    return { ok: true, index };
  }
  // ---------------------------------------------------------
  // Create a stream descriptor for outgoing messages
  // ---------------------------------------------------------
  async createStreamMsg(service,msg,type,winSize,nCopys=3,blob=null) {
    const filename = msg.filename;
    let streamId;
    let shards;
    
    // CASE 1: File-based stream (deterministic)
    if (type === 'file') {
      streamId = await this.getHash(msg.filename);
      shards   = await this.getShardMap(msg.filename);
    }

    // CASE 2: Blob-based stream (content-addressed)
    else if (blob) {
      streamId = this.sha256(blob);                     // deterministic for memFile/dsBuffer
      shards   = this.getBlobShardMap(blob);
    }

    // CASE 3: Memory stream without blob (rare)
    else {
      streamId = await this.getHash(msg.filename);      // small file direct to memory buffer
      shards   = await this.getShardMap(msg.filename);
    }

    const fmap = {
      service,
      streamId,
      filename,
      requestMutex: new Mutex(),
      reqId       : msg.reqId,
      shardSize   : shards.shardSize,
      shardHashes : shards.shardHashes,
      count       : shards.count,
      totalSize   : shards.totalSize,
      type        : type,
      winSize     : winSize,
      nCopys      : nCopys,

      // State machine
      status      : "metaDataSent",   // metaDataSent → metaDataACK → transferring → completed
      acked       : false,
      completed   : false,

      // Progress
      shardsSent    : 0,
      pendingShards : new Set([...Array(shards.count).keys()]),
      inFlight      : new Set(),
      blastPorts    : new Map(),
      blastIdx      : 0,
      shardsSentOK  : new Map(),
      inProgress    : false,

      // Diagnostics
      sentAt      : Date.now()
    };

    if (blob) {
      fmap.buffer = streamId;
      this.memFiles.set(streamId,blob);
    }
    this.streams.set(streamId, fmap);

    return {
      streamId,
      shardSize: fmap.shardSize,
      shardHashes : fmap.shardHashes,
      count       : fmap.count,
      totalSize   : fmap.totalSize,
      type        : type,
      winSize     : winSize,
      filename
    };
  }

  // ---------------------------------------------------------
  // Send a normal PeerTree message that includes a stream descriptor
  // ---------------------------------------------------------
  setStatus(sId,status){
     const stream = this.streams.get(sId);
     stream.status = status;
     return;

  }
  async doBlastShardBatch(service, streamId) {
    const stream = this.streams.get(streamId);
    if (!stream) {
     //console.log(`Stream not found.`,streamId);
      return;
    }
    // Nothing to do if stream is already complete
    if (stream.completed) return;

    // Fill the window
   //console.log(`doBlastShardBatch():: pending ${stream.pendingShards.size} inFlight: ${stream.inFlight.size}`);
    while (
      stream.inFlight.size < stream.winSize &&
      stream.pendingShards.size > 0
    ){
      const mutex = stream.requestMutex;
      await mutex.lock();
      try {        
        const shardIdx = stream.pendingShards.values().next().value;
        stream.pendingShards.delete(shardIdx);

        const shard    = stream.shardHashes[shardIdx];
        const shardId  = shard.hash;
        const shardHID = this.net.calculateHash(`${shardId}-${this.net.peerMUID}`);
        const shardSig = this.net.signToken(shardHID);
        shard.hashHID  = shardHID;
       //console.log(`stream shardHashes`,stream.shardHashes[shardIdx]);

        // Mark as in-flight
        stream.inFlight.add(shardIdx);   
       //console.log(`hashing:: ${shardId}-${this.net.peerMUID}-${Date.now()}`);
       //console.log(`doBlastShardBatch():: shard.hashID `,`${shard.hashHID}:${shardHID}`);
       //console.log(`doBlastShardBatch():: service is `,service);

        const portal = this.getNextBlastPort(stream);
        if (portal) {
          service.host = portal.ip;
        }

        // Dispatch the shard
       //console.log(`doBlastShardBatch():: `,service, stream.streamId, shardIdx, shardId,shardHID,shardSig);
        this.sendStreamShard(service, stream.streamId, shardIdx, shardId,shardHID,shardSig);

        // Optional: status update
        this.setStatus(stream.streamId, `sending:${shardIdx}`);
       
      } finally {
        mutex.unlock();
      }
    }
  }
  getNextBlastPort(stream) {
    const now = Date.now();
    const portals = Array.from(stream.blastPorts.values());
    if (portals.length === 0) return null;

    for (let i = 0; i < portals.length; i++) {
      const portal = portals[stream.blastIdx % portals.length];
      stream.blastIdx = (stream.blastIdx + 1) % portals.length;

      // Skip banned portals
      if (portal.bannedUntil && portal.bannedUntil > now) {
        continue;
      }

      return portal;
    }

    // If all portals are banned, pick the least-banned one
    return portals.reduce((a, b) =>
      (a.bannedUntil || 0) < (b.bannedUntil || 0) ? a : b
    );
  }
  // ---------------------------------------------------------
  // Send a shard to a remote host
  // ---------------------------------------------------------
  async sendStreamShard(service, streamId, shardIdx,shardId,shardHID,shardSig) {
    const stream = this.streams.get(streamId);
    if (!service ) service = stream.service;

    const shard = await this.getShardData(streamId, shardIdx);
    const msg = {
      streamId : streamId,
      shardId  : shardId,
      shardIdx : shardIdx,
      reqTime  : Date.now(),
      shard    : shard,

      // Required by /storeShard/ endpoint
      hash     : shardId,                    // canonical shard hash
      hashID   : shardHID,                   // shart Identity pointer
      hashSig  : shardSig,
      opKey    : this.net.publicKey,
      encrypt  : stream.encrypt || 0,
      expires  : stream.expires || 0,
      nCopys   : stream.nCopys  || 3,
      pass     : stream.pass    || 0,
      fptr     : shardIdx*stream.shardSize,
      index    : shardIdx,
      from     : this.net.peerMUID 
    } 
     
    // Then send raw binary shard
    service.endPoint = '/storeShard/'
   //console.log(`sendStreamShard()::`,msg);
    this.sendBinaryShardCX(service, msg);
    this.setStatus(streamId,'transfering:'+shardId);
  }

  // ---------------------------------------------------------
  // Remove stream metadata
  // ---------------------------------------------------------
  removeStream(streamId) {
    this.memFiles.delete(streamId);
    this.streams.delete(streamId);
  }
  closeOutgoingStream(stream){
    this.removeStream(stream.streamId);
  }
  getHash(filePath) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash("sha256");
      const stream = fs.createReadStream(filePath);

      stream.on("data", chunk => hash.update(chunk));
      stream.on("end", () => resolve(hash.digest("hex")));
      stream.on("error", reject);
    });
  }
  getBlobShardMap(blob, shardSize = 256 * 1024) {

    const shardHashes = [];
    const totalSize   = blob.length;

    let offset = 0;

    while (offset < totalSize) {
      const end = Math.min(offset + shardSize, totalSize);
      const shard = blob.slice(offset, end);

      const hash = crypto.createHash("sha256")
                       .update(shard)
                       .digest("hex");

      shardHashes.push(hash);

      offset = end;
    }

    return {
      shardSize,
      shardHashes,
      count: shardHashes.length,
      totalSize
    };
  }
  getShardMap(filePath, shardSize = 256 * 1024) {
    return new Promise((resolve, reject) => {
      const shardHashes = [];
      let shardBuffer = Buffer.alloc(0);
      let totalSize = 0;

      const stream = fs.createReadStream(filePath);

      stream.on("data", chunk => {
        totalSize += chunk.length;

        // Append chunk to current shard buffer
        shardBuffer = Buffer.concat([shardBuffer, chunk]);

        // Process full shards
        while (shardBuffer.length >= shardSize) {
          const shard = shardBuffer.slice(0, shardSize);

          const hash = crypto.createHash("sha256")
                           .update(shard)
                           .digest("hex");

          shardHashes.push({hash:hash,hashHID:null});

          shardBuffer = shardBuffer.slice(shardSize);
        }
      });

      stream.on("end", () => {
        // Process final partial shard
        if (shardBuffer.length > 0) {
          const hash = crypto.createHash("sha256")
                           .update(shardBuffer)
                           .digest("hex");
          shardHashes.push({hash:hash,hashHID:null});
        }

        resolve({
          shardSize,
          shardHashes,
          count: shardHashes.length,
          totalSize
        });
      });

      stream.on("error", reject);
    });
  }
  getShardData(streamId, shardIdx) {
    return new Promise(async (resolve, reject) => {

      const stream = this.streams.get(streamId);
      if (!stream) return reject(new Error("Unknown streamId"));

      const start = shardIdx * stream.shardSize;
      const end   = Math.min(start + stream.shardSize, stream.totalSize);

      // CASE 1: memFile / dsBuffer (RAM)
      //console.log(`getShardData::() stream is `,stream);
      if (stream.hasOwnProperty('buffer') && stream.buffer !== null && (stream.type === 'memFile' || stream.type === 'dsBuffer')) {
        try {
          const slice = stream.buffer.slice(start, end);
          return resolve(slice);
        } catch (err) {
          return reject(err);
        }
      }

      // CASE 2: file (disk)
      const chunks = [];
      const fstream = fs.createReadStream(stream.filename, {
        start,
        end: end - 1   // inclusive
      });

      fstream.on("data", chunk => chunks.push(chunk));
      fstream.on("end", () => resolve(Buffer.concat(chunks)));
      fstream.on("error", reject);
    });
  }
  gatherShards(stream) {
    const handler = async (data) => {
      if (data.streamId !== stream.streamId) return;

      try {
        await this.onShardReceived({
          streamId: stream.streamId,
          shard: {
            portal   : data.toHost,
            shardId  : data.hash,
            shardIdx : data.index,
            error    : data.error,
            shard    : data.data
          }
        });
      } catch (err) {
        // If shard processing fails, close the stream
        this.closeIncomingStream(stream);
      }
    };

    this.net.on('requestBinShardOk', handler);
    stream._shardHandler = handler;
  }

  closeIncomingStream(stream, withError = false) {
    // Remove shard event listener
    if (stream._shardHandler) {
      this.net.removeListener('binShard', stream._shardHandler);
      stream._shardHandler = null;
    }
  
    // Mark stream as completed
    stream.inProgress = false;
    stream.completed = true;
    stream.status = "completed";

    // Diagnostics
    stream.timeElapsed = Date.now() - stream.startAt;

    // Remove from active streams
   //console.log(`Stream ${stream.streamId} completed in ${stream.timeElapsed}ms`);
    let httpRes = stream.httpRes;
    let filePath = stream.tempFilePath;
    let mimeType = stream.mimeType;
   //console.log(`closeIncomingStream():: mimeType`, mimeType);

    if (mimeType.startsWith("video/")) {
     //console.log(`closeIncomingStream():: is video true`);
      // Only end clients if they still exist and stream wasn't already closed
      if (stream.videoClients && stream.videoClients.length > 0) {
        for (const client of stream.videoClients) {
          try {
           //console.log(`closeIncomingStream():: ending video client stream`);
            client.end();
          } catch (err) {
           //console.warn("Video client already ended", err);
          }
        }
      }
      //this.dstreams.delete(stream.streamId);
      return;
    }

    if (withError) {
     //console.error("getFileFromRepo():: File read error: MAX_TRIES");
      if (httpRes && !httpRes.headersSent) {
        httpRes.writeHead(500);
        httpRes.end("File read error");
      }
      this.dstreams.delete(stream.streamId);
      return;
    }

    // For non-video files, deliver file
    if (httpRes && !httpRes.headersSent) {
      const headers = {
        "Content-Type": stream.mimeType,
        "Content-Length": stream.totalSize,
        "Accept-Ranges": "bytes"
      };

      headers["ETag"] = `"${stream.streamId}"`;
      headers["Content-Disposition"] = `inline; filename="${stream.origName}"`;

      // Send headers
      httpRes.writeHead(200, headers);

      // Create a read stream and pipe it out
      const fileStream = fs.createReadStream(filePath);

      fileStream.on("error", err => {
       //console.error("getFileFromRepo():: File read error:", err);
        if (!httpRes.headersSent) {
          httpRes.writeHead(500);
          httpRes.end("File read error");
        }
      });

      // Pipe file to client
      fileStream.pipe(httpRes);
    }

    // remove stream
    this.dstreams.delete(stream.streamId);
  }
  async doOpenMemStream(memories, service, qry, winSize = 12) {
   //console.log(`doOpenStream():: repo.file`,memories);

    const fmap = {
      requestMutex : new Mutex(),
      inRetry      : new Map(),
      nextToSend   : 0,
      service      : service,
      streamId     : this.net.calculateHash(JSON.stringify(memories)),
      filename     : this.net.calculateHash(qry),
      origName     : qry.slice(0,80),
      mimeType     : 'text/html',
      reqId        : crypto.randomUUID(),
      response     : 'na',
      request      : 'sendShard',
      shardSize    : 0,
      shardHashes  : memories,
      count        : memories.length,
      type         : 'memQry',

      // State machine
      status    : "readyForShards",
      acked     : true,
      completed : false,

      // Progress
      shardsReceived : 0,
      pendingShards  : new Set([...Array(memories.length).keys()]),
      inFlight       : new Set(),
      windowSize     : winSize,
      inProgress     : true,

      // Diagnostics
      startAt: Date.now(),
      timeElapsed: 0,
      _backgroundDownloadStarted: false
    };

/*
    // Storage
    if (fmap.type === 'memFile' || fmap.type === 'dsBuffer') {
      fmap.buffer = this.prepareBlobMemFile(fmap.streamId, fmap.totalSize);
    } else {
      fmap.tempFilePath = await this.prepareTempFile(fmap.filename, fmap.totalSize);
    }
*/
    this.dstreams.set(fmap.streamId, fmap);

    // 🔥 NEW: Try to stream from cache first (with range support)
    const streamedFromCache = await this.streamFromCacheFast(fmap);
    if (streamedFromCache) {
     //console.log(`doOpenStream():: streamed from cache for ${fmap.streamId}`);
      return fmap;
    }

    // If not fully cached, handle video streaming with range support
    if (fmap.mimeType.startsWith("video/")) {
     //console.log(`doOpenStream():: is video: handling range request`);
      await this.handleRangeRequest(fmap.streamId, httpRes);
      return fmap;
    }

    // For non-video files, use normal shard retrieval
    this.dstreams.set(fmap.streamId, fmap);

    // Start requesting shards
    this.gatherShards(fmap);

    // Kick off the first batch of shard requests
    this.requestShardBatch(fmap.streamId, service);
    return fmap;
  }
  getNextPortal() {
    const now = Date.now();
    const portals = Array.from(this.shardPortalsMap.values());
    if (portals.length === 0) return null;

    for (let i = 0; i < portals.length; i++) {
      const portal = portals[this.portalIndex % portals.length];
      this.portalIndex = (this.portalIndex + 1) % portals.length;

      // Skip banned portals
      if (portal.bannedUntil && portal.bannedUntil > now) {
        continue;
      }

      return portal;
    }

    // If all portals are banned, pick the least-banned one
    return portals.reduce((a, b) =>
      (a.bannedUntil || 0) < (b.bannedUntil || 0) ? a : b
    );
  }
  async requestShardBatch(streamId,service) {
    //console.log(`requestShardBatch():: `);
    const stream = this.dstreams.get(streamId);
    if (!stream) {
     //console.log(`requestShardBatch():: stream NOT OPEN.`);
      return;
    }

    // If nothing left, close stream
    if (stream.pendingShards.size === 0 && stream.inFlight.size === 0) {
      return;
    }

    const mutex = stream.requestMutex;
    await mutex.lock();
    try {
      // Fill the window
     //console.log(`requestShardBatch():: pending ${stream.pendingShards.size} inFlight: ${stream.inFlight.size} winSize${stream.windowSize} `);
      let portal = {host:'localhost',port:80,endpoint:'/'};
      while (
        stream.inFlight.size < stream.windowSize &&
        stream.pendingShards.size > 0
      ) {
        const shardIdx = this.getLowestPendingShard(stream.pendingShards);
        if (shardIdx === null) return;

/*
        // Check if shard exists locally FIRST (acts as a cache)
        const foundLocal = await this.checkLocalShard(streamId, shardIdx,portal);

        if (foundLocal) {
          // The shard was found locally and the event has been emitted
          // The onShardReceived handler will process it
          // Continue to the next shard without making a network request
         //console.log(`requestShardBatch():: shard ${shardIdx} found in local cache, skipping network request`);
          continue;
        }
*/
        // If not found locally, proceed with network request
        // Move shard from pending → inFlight

        stream.pendingShards.delete(shardIdx);
        stream.inFlight.add(shardIdx);
        let shard = stream.shardHashes[shardIdx];

        // 🔥 ROTATE PORTAL NODE HERE
        portal = this.getNextPortal();
        if (portal) {
          service.host = portal.ip;
          service.port = this.shardPortals.port;  // shared port
        }
        const msg = {
          req       : "requestShard",
          sIndex    : shardIdx,
          shard : {
            streamId  : streamId,
            ownerID   : this.net.peerMUID,
            hash      : shard.hash,
            hashID    : shard.shardHID,
            encrypted : 0,
            shardSize : stream.shardSize,
            isMemory  : true
          }
        };
       //console.log(`requestShardBatch():: sending `,shardIdx,stream.shardHashes[shardIdx].hash,portal.ip);
       //console.log(` `);
        this.sendMsgCX(service, msg);
      }
    } finally {
      mutex.unlock();
    }
  }
  async checkLocalShard(streamId, shardIdx,portal) {
    const stream = this.dstreams.get(streamId);
    if (!stream) {
     //console.log(`checkLocalShard():: stream not found ${streamId}`);
      return false;
    }

    // Check if we have a local file or buffer that already contains this shard
    const shard = stream.shardHashes[shardIdx];
    if (!shard) {
     //console.log(`checkLocalShard():: shard ${shardIdx} not found in shardHashes`);
      return false;
    }

    let shardData = null;

    // CASE 1: Check if we have a buffer (memFile or dsBuffer)
    if (stream.hasOwnProperty('buffer') && stream.buffer !== null && 
       (stream.type === 'memFile' || stream.type === 'dsBuffer')) {
      const start = shardIdx * stream.shardSize;
      const end = Math.min(start + stream.shardSize, stream.totalSize);
    
      try {
        shardData = stream.buffer.slice(start, end);
      } catch (err) {
       //console.log(`checkLocalShard():: error reading from buffer: ${err}`);
        return false;
      }
    }
    // CASE 2: Check if we have a temporary file on disk
    else if (stream.tempFilePath) {
     //console.log(stream.tempFilePath);
      process.exit(1);
      try {
        const start = shardIdx * stream.shardSize;
        const end = Math.min(start + stream.shardSize, stream.totalSize);
      
        // Check if file exists
        if (!fs.existsSync(stream.tempFilePath)) {
         //console.log(`checkLocalShard():: temp file not found ${stream.tempFilePath}`);
          return false;
        }

        // Read the shard from the file
        const fd = fs.openSync(stream.tempFilePath, 'r');
        const buffer = Buffer.alloc(end - start);
        const readBytes = fs.readSync(fd, buffer, 0, buffer.length, start);
        fs.closeSync(fd);

        if (readBytes === 0) {
         //console.log(`checkLocalShard():: no data read from file for shard ${shardIdx}`);
          return false;
        }

        shardData = buffer;
      } catch (err) {
       //console.log(`checkLocalShard():: error reading from file: ${err}`);
        return false;
      }
    } else {
     //console.log(`checkLocalShard():: no storage available for stream ${streamId}`);
      return false;
    }

    // Validate the shard data we read
    if (!shardData || shardData.length === 0) {
     //console.log(`checkLocalShard():: shard data is empty for ${shardIdx}`);
      return false;
    }

    // Verify the shard hash matches
    const actualHash = this.sha256(shardData);
    if (actualHash !== shard.hash) {
     //console.log(`checkLocalShard():: hash mismatch for shard ${shardIdx}`);
     //console.log(`  shard: `,shard);
     //console.log(`  expected: ${shard.hash}`);
     //console.log(`  actual:   ${actualHash}`);
      return false;
    }

    // Move shard from pending → inFlight
    stream.pendingShards.delete(shardIdx);
    stream.inFlight.add(shardIdx);

    // Construct the shard object as if it came from remote
    const shardObj = {
      streamId : streamId,
      toHost   : portal.host,
      hash     : shard.hash,
      index    : shardIdx,
      error    : false,
      data     : shardData
    };

   //console.log(`checkLocalShard():: found shard ${shardIdx} locally, emitting event`);

    // Emit the same event as if it came from the remote node
    this.net.emit('requestBinShardOk', shardObj);

    return true;
  }
  getLowestPendingShard(pendingShards) {
    let lowest = Infinity;
    for (const idx of pendingShards) {
      if (idx < lowest) lowest = idx;
    }
    return lowest === Infinity ? null : lowest;
  }
  async maxTriesExceeded(stream,idx,hash){

    const tryIdx = stream.inRetry.get(idx);
    if (!tryIdx) stream.inRetry.set(idx,{nFail: 0});
    else {
      tryIdx.nFail++;

      if (tryIdx.nFail > MAX_FAIL_REQ){
       //console.log(`onShardReceived():: MAX_FAIL_REQ closeIncomingStream`);
        //this.net.pushEvent('borg-event',{req:"updateMemQry",error:true,hash:hash});
        return true;
      }
    }
    await sleep(500);

    stream.pendingShards.add(idx);
    return false;
  }
  async onShardReceived(j) {
    const { streamId, shard } = j;
   //console.log(`onShardReceived():: j`,j);
    const stream = this.dstreams.get(streamId);
    if (!stream) return;
    if (shard.shard === null){
     //console.log(`onShardReceived():: shard req error ${shard.shardId} ${shard.shardIdx} ${shard.error}`,shard.portal);
      const portal = this.shardPortalsMap.get(shard.portal);
      if (portal) {
        const now = Date.now();

        portal.errors = (portal.errors || 0) + 1;
        portal.lastFailure = now;
        portal.consecutiveFailures = (portal.consecutiveFailures || 0) + 1;

        // 🔥 HARD BAN: disable this portal for 2 minutes
        portal.bannedUntil = now + 2 * 60 * 1000;

       //console.log(`Portal ${portal.ip} banned until ${portal.bannedUntil}`);
        portal.errors = (portal.errors || 0) + 1;

        // re-send request
        stream.inFlight.delete(shard.shardIdx);
        await this.maxTriesExceeded(stream,shard.shardIdx,shard.shardId);
        this.requestShardBatch(streamId,stream.service);
        return;
      }

      stream.inFlight.delete(shard.shardIdx);
     //console.log('borg-event',{req:"updateMemQry",error:true,hash:shard.shardId});
      //this.net.pushEvent('borg-event',{req:"updateMemQry",error:true,hash:shard.shardId});
      //if (await this.maxTriesExceeded(stream,shard.shardIdx,shard.shardId)){
      //  return;
      //}

      this.requestShardBatch(streamId,stream.service);
      return;
    }
    const idx = shard.shardIdx;

    // 0. Ensure this shard was expected
    if (!stream.inFlight.has(idx)) {
      // Unexpected shard — ignore or log
     //console.warn(`Shard ${idx} for stream ${streamId} not in flight`,j);
      return;
    }

    // Remove from inFlight
    stream.inFlight.delete(idx);

    // 1. Validate + write shard
   //console.log(`onShardReceived():: writing to file ${shard.shardIdx} ${shard.shardId}`);

    // If this is a video send shard directly to video

    // 1b. Send Memory To Memory Qry Dispplay
    const memIdx = shard.shardId;

   //console.log(`Memory Found `,shard);
    // Use BorgEnventAPI to send memory to browser.
    //this.net.pushEvent('borg-event',{req:"updateMemQry",error:false,hash:shard.shardId,html:shard.shard.toString()});

    const result = await this.writeShardToFile(stream,shard);
    if (!result.ok) {
     //console.warn(`Shard ${idx} rejected for stream ${streamId}: ${result.reason}`);

      // Try Re-request this shard

      if (await this.maxTriesExceeded(stream,shardIdx,shard.hashId)){
        return;
      }

      // Continue filling the window
      this.requestShardBatch(streamId,stream.service);
      return;
    }

    // 2. Mark shard as completed
    stream.shardsReceived++;

    // 3. If all shards done, close stream
    if (
      stream.shardsReceived === stream.count &&
      stream.inFlight.size === 0 &&
      stream.pendingShards.size === 0
    ) {
     //console.log(`onShardReceived():: closeIncomingStream`);
      return this.closeIncomingStream(stream);
    }

    // 4. Otherwise request more shards
    //console.log(`requestShardBatch():: (${streamId}.${stream.service}`);
    this.requestShardBatch(streamId,stream.service);
  }
  sentShardListener(){
    this.net.on('xhrBinShardOK',(shard) =>{
      const stream = this.streams.get(shard.streamId);
      if (!stream) {
        return;
      }
      this.onShardSentACK(shard.service,stream,shard);
    });
    this.net.on('xhrBinShardFailed',(shard) =>{
      const stream = this.streams.get(shard.streamId);
      if (!stream) {
        return;
      }
      this.onShardSentACK(shard.service,stream,shard);
    });
  }
  async onShardSentACK(service,stream,shard) {
    const { streamId, index } = shard;
    if (!stream) return;

    // 0. Ensure this shard was actually in flight
    if (!stream.inFlight.has(index)) {
     //console.warn(`ACK for shard ${index} of ${streamId} not in flight`);
      return;
     }
    //console.log(`onShardSentACK():: shard: ${shard.hash} result ${shard.res.result} n ${shard.res.nStored} stored;`);
     //this.net.pushEvent('borg-event',{req:"updateUpload",text:`Shard ${index} of ${stream.shardHashes.length} - ${shard.res.nStored} Saved To PeerTreeCell`});

     // 1. Remove from inFlight
     stream.inFlight.delete(index);

     // 2. Mark shard as completed
     stream.shardsSentOK.set(index,{shardId:shard.res.shardID,nCopys:shard.res.nStored,excTime:Date.now() - shard.reqTime,hostIPs:shard.res.hosts});

     // 3. If all shards done, close stream
     if (
       stream.shardsSentOK.size === stream.count &&
       stream.inFlight.size === 0 &&
       stream.pendingShards.size === 0
     ) {
      //console.log(`onShardSentACK():: closeOutgoingStream: elasped Time`,Date.now() - stream.sentAt);
       const yellow = s => `\x1b[33m${s}\x1b[0m`;
       const green  = s => `\x1b[32m${s}\x1b[0m`;

       [...stream.shardsSentOK.entries()]
       .sort((a, b) => a[0] - b[0])   // sort by shard index
       .forEach(([index, info]) => {
         //console.log(`${yellow(`shard ${index}`)}: ` +  `shardId=${green(info.shardId)}, ` +  `copies=${info.nCopys}, time=${info.excTime}ms`);
       });
       this.net.emit(`streamToSTreeOK:${streamId}`);
       return this.closeOutgoingStream(stream);
     }

     // 4. Otherwise send more shards
     this.doBlastShardBatch(service, stream.streamId);
  }
  uploadResult(reqStreamId){
    return new Promise( (resolve) => {
      this.net.once(`streamToSTreeOK:${reqStreamId}`, () =>{
        const stream = this.streams.get(reqStreamId);
        const ostream = {
          streamId    : stream.streamId,
          totalSize   : stream.totalSize,
          filename    : stream.filename,
          shardSize   : stream.shardSize,
          shardHashes : stream.shardHashes,
          count       : stream.count
        }

        resolve(ostream);
      });
    });
  }

  // Check if a range of shards is cached
  async checkShardsCached(stream, startShard, endShard) {
    // If we have shardsReceived count and it covers the range
    if (stream.shardsReceived >= endShard + 1) {
      return true;
    }
  
    // More precise check - verify each shard
    for (let i = startShard; i <= endShard; i++) {
      if (!stream.shardsReceived || stream.shardsReceived <= i) {
        // Check if shard exists in file
        try {
          const fd = fs.openSync(stream.tempFilePath, 'r');
          const buffer = Buffer.alloc(stream.shardSize);
          const readBytes = fs.readSync(fd, buffer, 0, stream.shardSize, i * stream.shardSize);
          fs.closeSync(fd);
        
          if (readBytes === 0) {
            return false;
          }
        
          // Check if zeros (empty)
          const isZero = !buffer.some(byte => byte !== 0);
          if (isZero) {
            return false;
          }
        } catch (err) {
          return false;
        }
      }
    }
    return true;
  }

  // Stream from cache if valid (with range support)
  async keepStreaming(streamId,res,fname,ftype){
   //console.log(`keepStreaming()::`,streamId);
    const input = fname;
    const origName = input.split('/').pop();

    const stream = {
      streamId     : streamId,
      tempFilePath : `memories/MEM_ID.mem`,
      httpRes      : res,
      origName     : origName,
      filename     : origName,
      mimeType     : ftype
    }; //this.dstreams.get(streamId);

    if ( await this.streamFromCacheFast(stream)){
      return true;
    }
   //console.log(`streamFromCacheFast():: failed to find stream`);
    return false;
  }
  async streamFromCacheFast(stream) {
    return false;
   //console.log(`streamFromCacheFast()::`);
    // Check if cache file exists and has correct size
    if (!stream.tempFilePath || !fs.existsSync(stream.tempFilePath)) {
      return false;
    }
    const fhash = await this.getHash(stream.tempFilePath);
    if (fhash !== stream.streamId) {
     //console.log(`streamFromCacheFast():: cache hash not matching streamId`,fhash,stream.streamId);
      return false;
    }

    const fstats = fs.statSync(stream.tempFilePath);
    stream.totalSize = fstats.size;

   //console.log(`streamFromCacheFast():: cache found for ${stream.streamId}, streaming directly!`);

    const httpRes = stream.httpRes;
    const fileSize = stream.totalSize;
  
    // Parse Range header if present
    let range = httpRes.req.headers.range;
    let start = 0;
    let end = fileSize - 1;
    let statusCode = 200;

   //console.log(`streamFromCacheFast():: range`,range);
    if (range) {
      // Range: bytes=start-end
      const parts = range.replace(/bytes=/, "").split("-");
      start = parseInt(parts[0], 10);
      end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    
      // Clamp to valid range
      start = Math.max(0, start);
      end = Math.min(fileSize - 1, end);
    
      // If start > end or out of range, send full file
      if (start > end || start >= fileSize) {
        start = 0;
        end = fileSize - 1;
        statusCode = 200;
      } else {
        statusCode = 206; // Partial Content
      }
    }

    const contentLength = end - start + 1;
  
    // Build headers
    const headers = {
      "Content-Type": stream.mimeType,
      "Content-Length": contentLength,
      "Accept-Ranges": "bytes",
      "ETag": `"${stream.streamId}"`,
      "Content-Disposition": `inline; filename="${stream.origName}"`
    };

    // Add range-specific headers for 206 responses
    if (statusCode === 206) {
      headers["Content-Range"] = `bytes ${start}-${end}/${fileSize}`;
    }
   //console.log(headers);
    //if (more === false) 
    httpRes.writeHead(statusCode, headers);
  
    // Create read stream for the specific range
    const fileStream = fs.createReadStream(stream.tempFilePath, {
      start: start,
      end: end
    });
  
    fileStream.on("error", err => {
     //console.error("streamFromCacheFast():: file read error:", err);
      if (!httpRes.headersSent) {
        httpRes.writeHead(500);
        httpRes.end("File read error");
      }
    });

    fileStream.pipe(httpRes);
  
    // Clean up stream after completion
    fileStream.on("end", () => {
      stream.inProgress = false;
      stream.completed = true;
      stream.status = "completed";
      stream.timeElapsed = Date.now() - stream.startAt;
      //this.dstreams.delete(stream.streamId);
     //console.log("streamFromCacheFast():: closing stream.timeElapsed",stream.timeElapsed);
    });
  
    return true;
  }

  // Start initial video stream
  async startVideoStream(stream, httpRes) {
   //console.log(`startVideoStream():: starting video stream for ${stream.streamId}`);
  
    // Send headers
    httpRes.writeHead(200, {
      "Content-Type": stream.mimeType,
      "Transfer-Encoding": "chunked",
      "Accept-Ranges": "bytes",
      "ETag": `"${stream.streamId}"`,
      "Content-Disposition": `inline; filename="${stream.origName}"`
    });
  
    stream.videoClients.push(httpRes);
  
    // Start background download if not already started
    if (!stream._backgroundDownloadStarted) {
      stream._backgroundDownloadStarted = true;
      this.gatherShards(stream);
      this.requestShardBatch(stream.streamId, stream.service);
    }
  
    return true;
  }

  // Stream a range by fetching shards on-demand
  async streamRangeWithShardFetching(stream, httpRes, start, end, startShard, endShard) {
   //console.log(`streamRangeWithShardFetching():: fetching shards ${startShard}-${endShard} on-demand`);
  
    // Send headers for partial content
    const contentLength = end - start + 1;
    const headers = {
      "Content-Type": stream.mimeType,
      "Accept-Ranges": "bytes",
      "ETag": `"${stream.streamId}"`,
      "Content-Range": `bytes ${start}-${end}/${stream.totalSize}`,
      "Transfer-Encoding": "chunked"
    };
    httpRes.writeHead(206, headers);
  
    // Create a queue for shard requests
    let shardBuffer = new Map();
    let nextShardToSend = startShard;
  
    // Listen for shard arrivals
    const shardHandler = async (data) => {
     //console.log(` streamRangeWithShardFetching(`,data);
      if (data.error) return;
      if (data.streamId !== stream.streamId) return;
    
      const idx = data.index;
      if (idx < startShard || idx > endShard) return;
    
      // Store shard data
      shardBuffer.set(idx, data.data);
    
      // Send shards in order
      while (shardBuffer.has(nextShardToSend)) {
        const shardData = shardBuffer.get(nextShardToSend);
        const shardStart = nextShardToSend * stream.shardSize;
      
        // Calculate offset within this shard for the range
        let sliceStart = Math.max(0, start - shardStart);
        let sliceEnd = Math.min(shardData.length, end - shardStart + 1);
      
        if (sliceStart < sliceEnd) {
          const chunk = shardData.slice(sliceStart, sliceEnd);
          try {
            httpRes.write(chunk);
          } catch (err) {
           //console.warn("Range stream client disconnected", err);
            // Clean up
            this.net.removeListener('requestBinShardOk', shardHandler);
            return;
          }
        }
      
        shardBuffer.delete(nextShardToSend);
        nextShardToSend++;
      }
    
      // Check if complete
      if (nextShardToSend > endShard) {
        httpRes.end();
        this.net.removeListener('requestBinShardOk', shardHandler);
      }
    };
  
    // Register shard handler
    this.net.on('requestBinShardOk', shardHandler);
  
    // Request missing shards
    for (let i = startShard; i <= endShard; i++) {
      // Check if already in flight or pending
      if (!stream.inFlight.has(i) && !stream.pendingShards.has(i)) {
        // Check if shard exists locally first
        const foundLocal = await this.checkLocalShard(stream.streamId, i, {host:'local'});
        if (!foundLocal) {
          // Request this shard from network
          stream.pendingShards.add(i);
          await this.requestShardBatch(stream.streamId, stream.service);
        }
      }
    }
  
    // Also continue background download for remaining shards (for future seeks)
    if (!stream._backgroundDownloadStarted) {
      stream._backgroundDownloadStarted = true;
      this.gatherShards(stream);
      this.requestShardBatch(stream.streamId, stream.service);
    }
  
    return true;
  }

  // Handle range requests with concurrent shard retrieval
  async handleRangeRequest(sId, httpRes) {
   //console.log(`handleRangeRequest():: sId`,sId);
    const stream = this.dstreams.get(sId);
    if (!stream) {
     //console.log(`handleRangeRequest():: stream is not open`,this.dstreams);
      return;
    }
    const fileSize = stream.totalSize;
    const range = httpRes.req.headers.range;
  
    if (!range) {
      return this.startVideoStream(stream, httpRes);
    }

    // Parse range
    const parts = range.replace(/bytes=/, "").split("-");
    let start = parseInt(parts[0], 10);
    let end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
  
    // Clamp to valid range
    start = Math.max(0, start);
    end = Math.min(fileSize - 1, end);
  
    if (start > end || start >= fileSize) {
      return this.startVideoStream(stream, httpRes);
    }

    const startShard = Math.floor(start / stream.shardSize);
    const endShard = Math.floor(end / stream.shardSize);
  
   //console.log(`handleRangeRequest():: range ${start}-${end} (shards ${startShard}-${endShard})`);

    // Check if all required shards are available in cache
    const allCached = await this.checkShardsCached(stream, startShard, endShard);
  
    if (allCached) {
      // Stream directly from cache file
      const contentLength = end - start + 1;
      const headers = {
        "Content-Type": stream.mimeType,
        "Content-Length": contentLength,
        "ETag": `"${stream.streamId}"`,
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${fileSize}`
      };
      httpRes.writeHead(206, headers);
    
      const fileStream = fs.createReadStream(stream.tempFilePath, {
        start: start,
        end: end
      });
      fileStream.pipe(httpRes);
      return true;
    } else {
      // Need to fetch missing shards - stream as they arrive
      return this.streamRangeWithShardFetching(stream, httpRes, start, end, startShard, endShard);
    }
  }
  sendMsgCX(service,msg){

     const endPoint = service.endPoint;
     const toHost   = service.host;
     const https    = require('https');
     msg.errCount = 0;
     msg.sentTime = Date.now();
     msg.service  = service;
     const borgToken  = this.net.getBorgToken(msg);

     const pmsg = {msg : msg,borgToken : borgToken }
     const data = JSON.stringify(pmsg);

     var emitError = null;
     const options = {
       hostname : toHost,
       port     : service.port,
       path     : endPoint,
       method: 'POST',
       headers: {
         'Connection': 'close',
         'Content-Type': 'application/json',
         'Content-Length': Buffer.byteLength(data, 'utf8')
       },
       timeout: 23000
     }

     const req = https.request(options, res => {
       let chunks = [];
       res.on('data', (chunk)=>{
         chunks.push(chunk);
       });

       res.on('end',async ()=>{
         const body = Buffer.concat(chunks);

         msg.toHost = toHost;
         if (res.statusCode !== 200) {
           msg.toHost   = toHost;
           msg.endpoint = options.path;
           msg.xhrError = res.statusCode;
           msg.errCount++;
           if (msg.req === 'requestShard'){
             this.procAsShard(msg);
             return;
           }
           this.net.emit('xhrFail',msg);
         } else {
           if (msg.req === 'requestShard'){
             let shard   = msg.shard;
             shard.index = msg.sIndex;
             let reqEr = this.extractJSONIfPresent(body);
             if (reqEr){
               shard.error = reqEr;
               shard.data  = null;            
             } else {
               shard.toHost = msg.toHost;
               shard.error = false;
               shard.data  = body;
             }
             this.net.emit('requestBinShardOk',shard);
             return;
           }
           try {
             msg.res = JSON.parse(body);
             this.net.emit('xhrPostOK',msg);
           }
           catch(e) {
             msg.xhrError = 'jsonParse';
             msg.errMsg   = e;
             msg.toHost   = toHost;
             if (msg.req === 'requestShard'){
               this.procAsShard(msg);
               return;
             }
             this.net.emit('xhrFail',msg);
           }
         }
       });

     });

     req.on("timeout", () => {
       if (emitError === null){
          emitError    = true;
          msg.toHost   = toHost;
          msg.endpoint = options.path;
          msg.xhrError = 'xTime';
          msg.errCount++;
          if (msg.req === 'requestShard'){
            this.procAsShard(msg);
            return;
          }
          this.net.emit('xhrFail',msg);
       }
       req.destroy();
     });

     req.on('error', error => {
        if (emitError !== null) return;

        emitError     = true;
        msg.toHost    = toHost;
        msg.endpoint  = options.path;
        msg.xhrError  = error;
        msg.xhrErCode = error.code;
        msg.errCount++;
        if (error.code === 'ETIMEDOUT') {
          msg.xhrError = 'xTime';
        }
        if (msg.req === 'requestShard'){
          this.procAsShard(msg);
          return;
        }
        this.net.emit('xhrFail',msg);
     })

     req.write(data);
     req.end();
  }
  procAsShard(msg){
    let shard    = msg.shard;
    shard.toHost = msg.toHost;
    shard.index  = msg.sIndex;
    shard.error  = msg.xhrError;
    shard.data   = null;
    //console.log(`requestShard:: Error `,shard.error);
    this.net.emit('requestBinShardOk',shard);
  } 

  sendBinaryShardCX(service,shard){
    const https    = require('https');
    const toHost   = service.host;
    shard.sentTime = Date.now();
    shard.service  = service;
    let emitError  = null;
    const data     = shard.shard;
    const storeTokenMsg = { req: 'storeToken' };
    const storeBorgToken = this.net.getBorgToken(storeTokenMsg);

    const params = new URLSearchParams({
      hash    : shard.hash,         // canonical shard hash
      hashID  : shard.hashID,       // unique shard pointer 
      hashSig : shard.hashSig,
      opKey   : shard.opKey,
      encrypt : shard.encrypt,
      expires : shard.expires,
      nCopys  : shard.nCopys,
      pass    : shard.pass,
      fptr    : shard.fptr,
      index   : shard.shardIdx,
      from    : shard.from,
      borgToken : JSON.stringify(storeBorgToken)
    });

    const endPoint = `${service.endPoint}?${params.toString()}`;
   //console.log(`sendBinaryShardCX`,endPoint);
    const options = {
       hostname : service.host,
       port     : service.port,
       path     : endPoint,
       method: 'POST',
       headers: {
         'Connection': 'close',
         'Content-Type': 'application/octet-stream',
         'Content-Length': data.length
       },
       timeout: 30000
     }
     //console.log(`sendBinaryShardCX():: sending`,options);
     const req = https.request(options, res => {
       let chunks = [];
       res.on('data', (chunk)=>{
         chunks.push(chunk);
       });

       res.on('end',async ()=>{
         const body = Buffer.concat(chunks).toString('utf8');

         shard.toHost = toHost;
         if (res.statusCode !== 200) {
           shard.toHost   = toHost;
           shard.endpoint = options.path;
           shard.xhrError = res.statusCode;
           try {
             shard.res = JSON.parse(body);
           } catch(e){
             shard.res = {netPost:"FAIL",result:"RESC_FAIL",error:"res:NOT 200 and JSON.pars fail xhrError"};
           }
           this.net.emit('xhrBinShardFailed',shard);
          //console.log(`sendBinaryShardCX():: NOT 200`,body);
         } else {
           //console.log('bin send good',shard.shardIdx,shard.shardId);
           const res = body.toString();
           try {        
             //console.log('bin send good RES:',body);
             shard.res = JSON.parse(body);
             //console.log('bin send good JPARSE:',shard.res);
             this.net.emit('xhrBinShardOK',shard);
           }
           catch(e) {
             shard.xhrError = 'jsonParse';
             shard.errMsg   = e;
             shard.toHost   = toHost;
            //console.log('bin send JSON parse fail',shard.shardIdx,shard.shardId);
             shard.res      = {netPost:"FAIL",result:"JParseFAIL",error:"res:200 but JSON.parse failed"};
             this.net.emit('xhrBinShardFailed',shard);
           }
         }
       });
     });
     req.on("timeout", () => {
       if (emitError === null){
          emitError    = true;
          shard.toHost   = toHost;
          shard.endpoint = options.path;
          shard.xhrError = 'xTime';
          shard.errCount++;
          shard.res = {netPost:"FAIL",result:"xTimeFAIL1",error:"req.on timeout xTime"};
         //console.log(`sendBinaryShardCX():: timeout first`,shard);
          this.net.emit('xhrBinShardFailed',shard);
       }
       req.destroy();
     });

     req.on('error', error => {
        if (emitError !== null) return;

        emitError       = true;
        shard.toHost    = toHost;
        shard.endpoint  = options.path;
        shard.xhrError  = 'xError';
        shard.xhrErCode = error.code;
        if (error.code === 'ETIMEDOUT') {
          shard.xhrError = 'xTime';
        }
       shard.res = {netPost:"FAIL",result:"xTimeFAIL",error:"req.on timeout xTime"};
      //console.log(`sendBinaryShardCX():: timeout xTime`,shard);
       this.net.emit('xhrBinShardFailed',shard);
     })
     req.write(data);
     req.end();
  }
  extractJSONIfPresent(buf) {
    const prefix = Buffer.from('{"result":0,"msg":');

    if (buf.slice(0, prefix.length).equals(prefix)) {
      // Convert entire buffer to string
      return buf.toString('utf8');
    }

    return null; // not JSON, it's a real binary shard
  }
};
module.exports.BorgIOSmemoryMgr = BorgIOSmemoryMgr;
