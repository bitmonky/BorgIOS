# 08. Constants and ports

All references are to `nodeJS/src/` at commit `288a8db`. "ms" is milliseconds.
Where a constant is local tuning rather than something a peer can observe, the last column
says "local".

## 1. Ports and tree width per cell

| Cell (`netName`) | netPort | recpPort | monPort | maxChildren | Source |
|------------------|---------|----------|---------|-------------|--------|
| `shardTreeCell` | 13350 | 13355 | 13340 | 25 | [shardTreeCell.js:34-40] |
| `cronoTreeCell` | 13396 | 13397 | 13398 | 3 | [cronoTreeCell.js:30-36] |
| `ftreeFileMgrCell` | 13351 | 13381 | 13341 | 3 | [ftreeFileMgrCell.js:37-41] |
| `mailTreeCell` | 13393 | 13395 | 13394 | 25 | [mailTreeCell.js:25-29] |
| `peerPaysCell` | 13390 | 13392 | 13391 | 25 | [peerPaysCell.js:35-39] |
| `fstreamTreeCell` | 13399 | 13400 | 13401 | 25 | [fstreamTreeCell.js:27-31] |
| `peerMemoryCell` | 1336 | 1335 | 1339 | 25 | [peerMemoryCell.js:26-30] |
| `borgAgentCell` | 13550 | 1396 | 13551 | 25 | [borgAgentCell.js:47-51] |
| `borgInferenceCell` | 11410 | 11411 | 11412 | 25 | [borgInferenceCell.js:31-35] |
| `btraderOrganCell` | 11400 | 11401 | 11402 | 3 | [btraderOrganCell.js:15-19] |
| `chatOrganismCell` | 11396 | 11397 | 11398 | 3 | [chatOrganismCell.js:19-24] |

The time service address used by all other cells is `https://localhost:13397`.
[peerTree.js:888-891]

Port 1555 is used by a separate node-management service (`peerNodeMgr.js`), which is not
part of the peer protocol and is not specified. [peerNodeMgr.js:12]

## 2. Identity and tokens

| Constant | Value | Unit | Source | Note |
|----------|-------|------|--------|------|
| Curve | secp256k1 | | [peerTree.js:11] | |
| Hash | SHA-256, hex output | | [peerTree.js:6453-6456] | |
| Address version byte | 0x00 (Bitcoin mainnet P2PKH) | | [peerTree.js:5614] | |
| Network key `borgIOSkey` | `"default"` | | [peerTree.js:5166] | |
| BorgToken window, past | 175 000 | ms | [peerTree.js:5260] | |
| BorgToken window, future | 173 000 | ms | [peerTree.js:5260] | |
| Network master identifier | `1B1xrS6Xi6uhCoXcH8UzSETk81S2pmpWjQ` | | [peerTree.js:5216-5218] | use not determined |

## 3. Transport

| Constant | Value | Unit | Source | Note |
|----------|-------|------|--------|------|
| Maximum JSON body | 300 000 000 | characters | [peerTree.js:145] | |
| Client request timeout | 3000 | ms | [peerTree.js:6754] | |
| Server response timeout (501) | 2500 | ms | [peerTree.js:5673] | |
| Server socket idle timeout | 1000 | ms | [peerTree.js:5914] | local |
| Reply wait, default | 10 000 | ms | [peerTree.js:401] | |
| Multi-reply wait, default | 1250 | ms | [peerTree.js:489] | |
| Multi-reply groups, default | 3 | | [peerTree.js:489] | |
| Retry spacing | 500 | ms | [peerTree.js:6508] [peerTree.js:6527] | |
| Retry queue per destination | 20 | messages | [peerTree.js:6533] | |
| Reply send queue tick | 300 | ms | [peerTree.js:6621] | local |
| Fatal status codes | 413, 520, 521, 523, 550, 551, 500 | | [peerTree.js:174] | |
| Retry status codes | 501, 522, 552, `xTime`, `xError` | | [peerTree.js:175] | |
| Binary chunk request timeout | 3000 | ms | [peerTree.js:6680] | |
| Receptor end-point list size | 15 | | [peerTree.js:149] | |
| Receptor end-point refresh | 300 000 | ms | [peerTree.js:150] | |
| Receptor end-point first refresh | 15 000 | ms | [ptreeReceptorObj.js:17] | local |
| Shard receptor response timeout | 332 500 | ms | [shardTreeObj.js:167-171] | |
| Token rejection status | 450 | | [ptreeReceptorObj.js:107] | |

## 4. Membership and tree

| Constant | Value | Unit | Source | Note |
|----------|-------|------|--------|------|
| Pulse, default and maximum | 5000 | ms | [peerTree.js:144] [peerTree.js:5170] | |
| Pulse, minimum | 350 | ms | [peerTree.js:5169] | |
| Pulse, root alone | 500 | ms | [peerTree.js:6183] | |
| Pulse review point | 0.85 x pulse | | [peerTree.js:6132] | local |
| Pulse adaptation window | 5000 | ms | [peerTree.js:7023] | local |
| Pulse idle / busy thresholds | 1.0 / 10.0 | msg/s | [peerTree.js:7030-7031] | local |
| Pulse step down / up / drift | 50 / 100 / 20 | ms | [peerTree.js:7040-7051] | local |
| Pulse adjustment spacing | 2000 | ms | [peerTree.js:7034] | local |
| Health window | 60 000 | ms | [peerTree.js:599] | |
| Health idle cleanup | 120 000 | ms | [peerTree.js:600] | local |
| Health EMA factor | 0.2 | | [peerTree.js:602] | |
| Failing: error fraction above | 0.3 | | [peerTree.js:680] | |
| Failing: EMA above | 0.5 | | [peerTree.js:681] | |
| Failing: last failure within | 2000 | ms | [peerTree.js:682] | |
| `maxNetErrors` | 5 | | [peerTree.js:146] | |
| Contact list size | 10 | | [peerTree.js:6965] | |
| `whoIsRoot?` wait | 15 000 | ms | [peerTree.js:1286] | |
| `joinReq` first reply wait | 3500 | ms | [peerTree.js:2371] | |
| `joinWaitOK?` first poll / later polls | 3500 / 500 | ms | [peerTree.js:2322] [peerTree.js:2360] | |
| Join grace after failed poll | 15 x 250 | ms | [peerTree.js:2344-2349] | |
| `resultFromJoin` wait | 10 x 250 | ms | [peerTree.js:3631-3637] | |
| Join queue tick, first / later | 500 / 250 | ms | [peerTree.js:783] [peerTree.js:3279] | local |
| Root verification, first / later | 3000 / 3500 | ms | [peerTree.js:784] [peerTree.js:147] | |
| Root verification after becoming root | 250 | ms | [peerTree.js:2586] | local |
| Chain scan, first / later | 65 000 / 60 000 | ms | [peerTree.js:785] [peerTree.js:1118] | |
| Chain scan per-hop wait | 800 | ms | [peerTree.js:1132] | |
| `findWhoHasChild` wait | 2500 | ms | [peerTree.js:2076] | |
| Root lock maximum hold | 60 000 | ms | [peerTree.js:1340] | |
| Lock poll | 500 | ms | [peerTree.js:1351] | local |
| Restart delay | 2250 + uniform(0, 10 000) | ms | [peerTree.js:6295] | |
| `joinWaitForDropTime` | 60 000 | ms | [peerTree.js:148] | no use found |
| Move request retries / spacing | 5 / 1000 | ms | [peerTree.js:2857] [peerTree.js:2878] | unreachable path, see 04 section 8 |
| `resultAddMeRight`, `nextpRestoreState` wait | 2800 | ms | [peerTree.js:4181] [peerTree.js:3703] | |
| Position query (`peerSendIp`) wait | 4000 | ms | [peerTree.js:3070] | |
| Relay ping target wait | 3000 | ms | [peerTree.js:6064] | |
| Group ping wait | 1000 | ms | [peerTree.js:5997] | |
| Contact file touch | 5000 | ms | [peerTree.js:5490] | local |

## 5. Time

| Constant | Value | Unit | Source | Note |
|----------|-------|------|--------|------|
| Clock pulse | 90 000 | ms | [peerTree.js:793] | |
| Time request timeout | 3500 | ms | [peerTree.js:899] | |
| Initial `rootGeneration` | 1 | | [peerTree.js:736] | |
| OS clock: ignore offset below | 20 | ms | [peerTree.js:941] | local |
| OS clock: slew below / step below | 500 / 2000 | ms | [peerTree.js:953] [peerTree.js:962] | local |
| Link RTT log length | 35 | samples | [peerTree.js:4841] | local, unused |
| Link RTT maximum deviation | 1000 | ms | [peerTree.js:4842] | local, unused |
| Link RTT minimum samples | 8 | | [peerTree.js:4843] | local, unused |
| Link RTT default | 500 | ms | [peerTree.js:4844] | local, unused |
| `cronoAgents` greeting | 15 000 | ms | [cronoTreeObj.js:160] | |

## 6. Shards and streams

| Constant | Value | Unit | Source | Note |
|----------|-------|------|--------|------|
| Stream chunk size | 262 144 | bytes | [DStreamMgrObj.js:295] [DStreamMgrObj.js:322] | |
| Stream window, default | 35 | chunks | [DStreamMgrObj.js:195] | |
| Stream window, shard store | 5 | chunks | [shardTreeObj.js:1815] | |
| Stream metadata ACK wait | 5000 | ms | [DStreamMgrObj.js:216] | |
| Default copies (`nCopys`) | 3 | | [borgIOSptreeAPI.js:371] | |
| Copy cap on retry passes (`maxn`) | 3 | | [shardTreeObj.js:532] | |
| Audit target `nMin` | 3 (2 when served locally) | | [shardTreeObj.js:1544] [shardTreeObj.js:453] | |
| Audit wait | 3550 | ms | [shardTreeObj.js:1578] | |
| Proof-of-work difficulty | 2 | leading hex zeros | [shardTreeObj.js:1385] [cronoTreeObj.js:166] | |
| Proof-of-work `work` length | 20 bytes (40 hex) | | [shardTreeObj.js:1384] | |
| Proof-of-work nonce range | [0, 9 999 999 999 999) | | [peerTree.js:5058] | |
| Node list wait | 7000 | ms | [shardTreeObj.js:1375] | |
| `sendShardHost` wait | 1500 | ms | [shardTreeObj.js:1416] | |
| `sendShard` broadcast wait | 1300 | ms | [shardTreeObj.js:1445] | |
| Fetch stream wait | 1500 | ms | [shardTreeObj.js:1496] | |
| Delete broadcast wait | 750 | ms | [shardTreeObj.js:1335] | |
| Store: per-node result wait | 5000 | ms | [shardTreeObj.js:1791] | |
| Store: receiver wait for stream | 950 | ms | [shardTreeObj.js:1849] | |
| Store: receptor result polling | 25 x 300 | ms | [shardTreeObj.js:598-603] | |
| `shardCells` greeting | 50 000 | ms | [shardTreeObj.js:899] | |
| Client upload concurrency, default | 25 | requests | [borgIOSptreeAPI.js:545] | local |

## 7. Fixed strings

| String | Where | Source |
|--------|-------|--------|
| `"hello"`, `"hello back"` | ping and ping reply | [peerTree.js:6144] [peerTree.js:7122] |
| `"na"` | absent routing table copy | [peerTree.js:766] |
| `"=>"` | separator in a node address | [peerTree.js:7160] |
| `"shardCells"`, `"cronoAgents"` | broadcast audiences | [shardTreeObj.js:857] [cronoTreeObj.js:132] |
| `"STREAM_META_ACK"`, `"readyForShards"` | stream handshake | [DStreamMgrObj.js:486] |
| `"SHARD_AVAILABLE"` | holder reply | [shardTreeObj.js:1143] |
| `"migrateToHealthyRoot"`, `"rootFailure"` | `rootDeath` values | [peerTree.js:1215] [peerTree.js:3105] |
