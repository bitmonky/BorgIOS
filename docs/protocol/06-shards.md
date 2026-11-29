# 06. Shards

All references are to `nodeJS/src/` at commit `288a8db`. The cell is `shardTreeCell`
(ports and tree width in 08). Its cell-level broadcast audience is `"shardCells"`.

This document specifies the interface between nodes and between a client and a receptor.
How a node persists shards is its own business, subject to section 9.

## 1. Identity of a shard

| Name | Definition | Source |
|------|------------|--------|
| `hash` (also `shardId`, `shardID`) | SHA-256 of the shard bytes as submitted by the client, 64 lowercase hex characters | [shardTreeObj.js:222-238] |
| `hashID` (also `shardHID`) | the owner's pointer to the shard: a 64-hex string chosen by the client. The node client computes `H(hash + "-" + ownerMUID)` | [borgIOSmemoryMgr.js:592] |
| `from` / `ownerID` | owner address (MUID) | [shardTreeObj.js:242] |
| `opKey` / `pubKey` | owner public key, hex | [shardTreeObj.js:248] |
| `hashSig` | owner's signature over `hashID` (see 02, section 5) | [borgIOSmemoryMgr.js:593] [shardTreeObj.js:518-523] |

**SH-1** A shard record is identified by the pair (`hash`, `hashID`). Several owners may
hold records for the same `hash`. [shardTreeObj.js:2064] [shardTreeObj.js:1280-1288]

**SH-2** The ownership object for a shard is
`{ownMUID: from, token: hashID, pubKey: opKey, signature: hashSig}` and is verified by
rule ID-15. [shardTreeObj.js:518-527] [shardTreeObj.js:901-919]

The size of a shard is chosen by the client. No per-shard size limit other than the
transport limits was found. The 262 144-byte figure in section 7 is the chunk size of the
node-to-node stream, not a shard size limit. [DStreamMgrObj.js:295]

## 2. Receptor interface (client to node, on recpPort)

### 2.1 Store: `POST /storeShard/`

Query parameters: [shardTreeObj.js:191-211]

| Parameter | Type | Required | Meaning |
|-----------|------|----------|---------|
| `hash` | hex | yes | SHA-256 of the body |
| `hashID` | hex | yes | owner's pointer |
| `hashSig` | hex | yes | owner signature over `hashID` |
| `opKey` | hex | yes | owner public key |
| `from` | string | yes | owner address |
| `index` | int | yes | client's index of this shard in its file |
| `encrypt` | `1` or other | no | see section 8 |
| `expires` | int | no | carried; not acted on at this commit [shardTreeObj.js:1889] |
| `nCopys` | int | yes | number of nodes to store on |
| `pass` | int | no | attempt number, default 1 |
| `fptr` | int | no | client's byte offset; carried only |
| `xIP` | string, repeatable | no | addresses to exclude from selection |

Body: the raw shard bytes (`Content-Type: application/octet-stream`).

**SH-3** The receptor MUST answer `400` with `{"error":"missing hashID or index"}` when
`hashID` is absent or `index` is not a number, and `401` when the SHA-256 of the body
differs from `hash`. [shardTreeObj.js:214-238]

**SH-4** The receptor MUST verify the ownership object (SH-2) and answer
`{"result":"FAILED","nStored":0,"shardID":<hash>,"hosts":[],"msg":"signature not valid"}`
when it fails. [shardTreeObj.js:518-527]

**SH-5** When `pass > 1` the receptor first asks the network which nodes already hold the
shard (section 3, `sendShardHost`), adds them to the exclusion list, and sets the
number of new copies to `maxn - (h + x)`, where `maxn` is 3 unless the request gives one, `h`
is the number of holders found and `x` is the number of addresses in the request's `xIP`.
If that is below 1 it answers `shardOK` at once with the holders. [shardTreeObj.js:530-545]

**SH-6** The receptor selects `nCopys` nodes (section 4), sends the shard to each
(section 5) and answers when all have responded or after 25 checks at 300 ms intervals:

```
{"result":"shardOK","nStored":<int>,"msg":"all complete","shardID":<hash>,
 "hosts":[{"host":<node MUID>,"ip":<node address>}, ...]}
{"result":"FAILED","nStored":<int>,"shardID":<hash>,"hosts":[...]}
{"result":"FAILED","nRecs":0,"shard":"No Nodes Available"}
```
[shardTreeObj.js:547-603]

`shardOK` is returned whenever every selected node responded, whatever `nStored` is; a
client MUST read `nStored` and retry with a higher `pass` if it is too low.
[shardTreeObj.js:585-595] [borgIOSptreeAPI.js:553-555]

**SH-7** A receptor processes one store request at a time. [shardTreeObj.js:514-516] [shardTreeObj.js:604-606]

This endpoint is authorised by the ownership signature, not by a `borgToken`.
[shardTreeObj.js:191-260]

### 2.2 JSON requests: `POST /netREQ`

Envelope and token as in 03, section 5 (TR-29, TR-30). [shardTreeObj.js:269-299]

| `req` | `msg` members | Response | Source |
|-------|---------------|----------|--------|
| `requestShard` | `shard: {ownerID, hash, hashID, encrypted?, isMemory?}` | on success `200`, `Content-Type: application/octet-stream`, body = shard bytes; otherwise `200` JSON `{"result":0,"msg":"no results found"}` or `{"result":0,"msg":"decrypt failed"}` | [shardTreeObj.js:308-312] [shardTreeObj.js:416-455] |
| `deleteShard` | `shard: {ownerID, hash, hashID, nCopys, delAuth?}` | `{"result":1,"shardID":<hash>,"nDeleted":<int>,"hosts":[{host,ip}]}` or `{"result":0,"msg":"no shards deleted"}` | [shardTreeObj.js:313-318] [shardTreeObj.js:394-405] |
| `storeShard` | `shard: {from, hash, hashID, data, token, opKey, signature, encrypt, expires, nCopys}` | as SH-6 | [shardTreeObj.js:301-307] |
| `selectEndPoints` | any | as TR-31 | [shardTreeObj.js:325-330] |
| `openBinStream` | any | `{"result":"STREAM_META_ACK"}` | [shardTreeObj.js:319-324] [shardTreeObj.js:499-501] |
| other | | `{"netReq":"action <req> not found"}` | [shardTreeObj.js:331-333] |

**SH-8** For `requestShard` the receptor first looks in its own store for a record
matching (`hash`, `hashID`) whose stored bytes hash to `hash`; if none, it locates and
fetches the shard from another node (section 6). With `isMemory: true` the lookup is by
`hash` alone. [shardTreeObj.js:416-430] [shardTreeObj.js:1055-1110]

**SH-9** After serving a shard the serving path starts an audit (section 10).
[shardTreeObj.js:451-454] [shardTreeObj.js:1482-1484]

**SH-10** For `deleteShard` the receptor sets `shard.pubKey` to the `pubKey` of the
verified `borgToken`, deletes its own copy when `delAuth` matches the ownership signature held with
the record (SH-33), then broadcasts the delete (section 3) and reports the total.
[shardTreeObj.js:394-405] [shardTreeObj.js:997-1054]

## 3. Cell broadcasts (audience `shardCells`)

All are cell-level broadcasts (TR-27) with `to: "shardCells"`. Replies are cell messages
sent to the originator's `/netREPLY`. A node does not act on its own broadcast.
[shardTreeObj.js:850-889]

| `req` | Members | Who replies | Reply (cell message) | Originator wait | Source |
|-------|---------|-------------|----------------------|-----------------|--------|
| (none) | `token` | nobody | greeting sent every 50 s; receivers note the sender as a live shard node | | [shardTreeObj.js:890-900] |
| `sendNodeList` | `reqId`, `nodes: int`, `xnodes: [addr]`, `work: hex`, `difficulty: int` | nodes not in `xnodes` | `pNodeListGenIP` proof, section 4 | 7000 ms | [shardTreeObj.js:1366-1406] |
| `stopNodeGenIP` | `work` | nobody | stops proof generation | | [shardTreeObj.js:1358-1365] |
| `sendShardHost` | `shard`, `xIPs: [addr]` | holders of the shard not in `xIPs` | `{req:"sendShardHostRes", ip, hostname}` | 1500 ms | [shardTreeObj.js:1407-1437] [shardTreeObj.js:920-955] |
| `sendShard` | `shard: {hash, hashID, isMemory?}` | holders with the stored bytes present | `{req:"pShardDataResult", status:"SHARD_AVAILABLE", sownId, shardId: hash, shardHID: hashID}` | 1300 ms | [shardTreeObj.js:1438-1466] [shardTreeObj.js:1111-1151] |
| `shardAudit` | `response:"shardAuditResult"`, `reqId`, `hash`, `hashID` | holders with the stored bytes present | `{response:"shardAuditResult", reqId, status:"SHARD_AVAILABLE", shardId, shardHID}` | 3550 ms | [shardTreeObj.js:1544-1588] [shardTreeObj.js:956-996] |
| `deleteShard` | `shard: {ownerID, pubKey, hash, hashID, nCopys}` | holders, after SH-17 | `{req:"pShardDeleteResult", result:1, ip, hostname, hash}` | 750 ms or `nCopys` replies | [shardTreeObj.js:1326-1357] [shardTreeObj.js:1242-1325] |

## 4. Selecting storage nodes (proof-of-work placement)

README: "Shards are distributed randomly across the network via proof-of-work placement —
non-blocking, tiny difficulty" [README.md:112].

**SH-11** The requester broadcasts `sendNodeList` with a fresh `reqId`, `nodes` = the
number wanted, `xnodes` = addresses to exclude, `work` = 20 random bytes as 40 hex
characters, and `difficulty` = 2. [shardTreeObj.js:1377-1388]

**SH-12** A node not listed in `xnodes` searches for an integer `nonce` such that
`hash = SHA256hex(wIP + work + decimal(nonce))` begins with `difficulty` characters `"0"`,
where `wIP` is the node's own node address. The reference draws `nonce` uniformly from
`[0, 9999999999999)`. [shardTreeObj.js:1184-1189] [peerTree.js:5051-5059]

**SH-13** On success the node sends the cell reply (to `/netREPLY`):

```
{ "req":"pNodeListGenIP", "reqId":<reqId>, "peerID":<node MUID>, "work":<work>,
  "wIP":<node address>, "nonce":<int>, "hash":<hex>,
  "sig": { "pubKey":<node public key>, "token":<string>, "sig":<DER hex> } }
```

`sig.token` MUST be the JSON text of an object with exactly the members `req`, `reqId`,
`peerID`, `work`, `wIP`, `nonce`, `hash`, in that order, with no insignificant whitespace,
and `sig.sig` is the node's signature over `SHA256(utf8(sig.token))`.
[peerTree.js:5067-5085] [peerTree.js:5046-5050]

**SH-14** A proof is valid when: `hash` begins with `difficulty`
zeros; `SHA256hex(wIP + work + decimal(nonce)) == hash`; `sig.sig` verifies over
`SHA256(utf8(sig.token))` with `sig.pubKey`; and `sig.token` equals the JSON text rebuilt
from the reply's own members as in SH-13. A requester SHOULD choose storage nodes from
valid proofs. README: "proof-of-work placement"
[README.md:112]. [peerTree.js:4991-5018] [shardTreeObj.js:1391-1393]

**SH-15** The requester takes the senders of the first `nodes` replies with distinct
addresses, then broadcasts `stopNodeGenIP`, and gives up waiting after 7000 ms with
whatever it has. [shardTreeObj.js:1371-1403]

## 5. Storing on a selected node (node to node)

```mermaid
sequenceDiagram
    participant A as Receptor node
    participant B as Selected node
    A->>B: waitForShard {shardId, sownId} (cell request)
    B-->>A: waitForShardResult OK
    A->>B: getFile {filename:{req:"storeShard", shard}, stream} (core request)
    B-->>A: getFileResult STREAM_META_ACK
    loop until all chunks received
        B->>A: sendShard {streamId, shardIdx, shardId}
        A->>B: POST /binShard/ (chunk bytes)
    end
    Note over B: verify ownership signature, persist
    B-->>A: {shardStoreRes:true, shardStorHash:hash} (cell reply)
```

**SH-16** Sequence: [shardTreeObj.js:1783-1830] [shardTreeObj.js:1831-1862]

1. A sends the cell request `waitForShard {shardId: hash, sownId: from}` expecting
   `waitForShardResult`; B replies `result: "OK"` and waits up to 950 ms for the stream.
2. A opens a binary stream to B (section 7) of type `memFile`, window 5, with
   `filename = {req: "storeShard", shard: <shard metadata>}`. The shard metadata is the
   `shard` object of the client request without `data`, with `signature` replaced by the
   ownership object of SH-2.
3. When the stream completes, B checks the ownership object (ID-15). On failure it replies
   `{"shardStoreRes":false,"shardID":<hash>,"error":"Invalid Signature For Request"}`.
4. If B already holds a record for (`hash`, `hashID`) and its stored bytes hash to `hash`,
   it replies success without writing. [shardTreeObj.js:2060-2102]
5. Otherwise B persists the bytes and a record (section 9) and replies
   `{"shardStoreRes":true,"shardStorHash":<hash>}`. [shardTreeObj.js:2104-2112]
6. A waits up to 5000 ms for a reply with `shardStoreRes` set, `shardStorHash == hash` and
   sender B. [shardTreeObj.js:1786-1791] [shardTreeObj.js:1822-1828]

**SH-16a** A storing node SHOULD check that the SHA-256 of the complete received bytes
equals the `hash` in the metadata before persisting. README: "Each shard validated by
SHA-256 before write" [README.md:134]. (Section 8 describes the one case in which the
stored bytes are not expected to hash to `hash`.)

## 6. Fetching from another node

**SH-18** The requester broadcasts `sendShard` and takes the first `pShardDataResult`
whose `shardId` equals the wanted `hash` and whose `status` is `SHARD_AVAILABLE`,
within 1300 ms. [shardTreeObj.js:1438-1466]

**SH-19** It then sends that node the cell request
`sendByBinShard {shardId, sownId}` expecting `sendByBinShardResult`. The holder opens a
binary stream back to the requester (section 7) with
`{req:"getFile", response:"getFileResult", filename:<holder's storage name>, shardId}` and
replies `{result:"OK", strReqId:<the stream's reqId>}`, or `result:"SEND_BIN_FAILED"`.
[shardTreeObj.js:1467-1488] [shardTreeObj.js:1513-1543]

**SH-20** The requester waits up to 1500 ms for the completed stream whose `reqId` equals
`strReqId` and uses its bytes. [shardTreeObj.js:1489-1509]

## 7. Binary stream (node to node)

Used for both directions above. The sender is the node that has the bytes.
[DStreamMgrObj.js:124-254] [DStreamMgrObj.js:470-609]

**SH-21** The sender splits the data into chunks of 262 144 bytes (the last may be
shorter), and sends a core request `getFile` containing the caller's members plus:

```
"reqId": <uuid>,
"stream": { "streamId": <SHA-256 hex of the whole data>, "shardSize": 262144,
            "shardHashes": [<SHA-256 hex of each chunk, in order>],
            "count": <number of chunks>, "totalSize": <bytes>,
            "type": "file" | "memFile" | "dsBuffer", "winSize": <int>,
            "filename": <same as the request's filename> }
```
[DStreamMgrObj.js:124-190] [DStreamMgrObj.js:295-321]

**SH-22** The receiver replies with the core reply
`{reqId, response:<request's response>, result:"STREAM_META_ACK", status:"readyForShards"}`
and requests chunks with `sendShard {streamId, shardIdx, shardId: shardHashes[shardIdx], shardSize}`,
keeping at most `winSize` requests outstanding. [DStreamMgrObj.js:512-563]

**SH-23** The sender answers each `sendShard` with
`POST /binShard/?streamId=<id>&index=<shardIdx>&shardId=<hex>` on the receiver's
`netPort`, body = the chunk bytes, `Content-Type: application/octet-stream`.
The receiver answers `200 {"OK":true}`, or `404` for an unknown `streamId`.
[peerTree.js:6661-6681] [peerTree.js:5680-5714]

**SH-24** The receiver MUST accept a chunk only if it was requested and outstanding, its
length is exactly `shardSize` (or, for the final chunk, not more than the remaining
bytes). A rejected chunk is requested again. [DStreamMgrObj.js:78-99] [DStreamMgrObj.js:564-592]
The receiver requests each chunk by its entry in `shardHashes` (SH-22), and the README
states that data is hashed in chunks and validated by SHA-256 before it is written
[README.md:111] [README.md:134]. How the receiver is expected to check a chunk's hash is
open question 48 in 09.

**SH-25** When every chunk is accepted the receiver delivers to its cell layer a local
request `{req, reqId, remIp, response, fileInfo: <filename member>, buffer | file}`.
No completion message to the sender was found. [DStreamMgrObj.js:430-469]

The sender waits 5000 ms for `STREAM_META_ACK`. [DStreamMgrObj.js:212-216]

## 8. The `encrypt` flag, as coded

**SH-26** When a store request has `encrypt` equal to `1`, the receptor node that received
the client request transforms the shard bytes with a symmetric cipher before sending them
to the selected nodes, using a key of that receptor node (see 09, question 41).
`hash` remains the SHA-256 of the bytes the client submitted. [shardTreeObj.js:551-554] [shardTreeObj.js:91-109]

**SH-27** When a `requestShard` has `shard.encrypted` set, the receptor that serves the
request applies the inverse transform with *its own* key before returning the bytes, and
returns `{"result":0,"msg":"decrypt failed"}` if that fails. [shardTreeObj.js:432-441]

For an implementer: a shard stored with `encrypt` is read back through the receptor that
holds the key, and the bytes held by storage nodes for such a shard are the transformed
bytes, not the bytes that hash to `hash`. The cipher itself is not specified in this
document; see 09.

**SH-26a** Shard bytes are opaque to the network. A client that needs confidentiality MUST
encrypt its data before submitting it and decrypt it after retrieval. A node MUST NOT
depend on the content of a shard.

## 9. What a storage node must hold

**SH-28** For each stored shard a node MUST be able to answer, from its own state:
whether it holds a record for (`hash`, `hashID`); the bytes; the date stored; the
`hashID`; and the stored ownership proof `{token: hashID, sig: hashSig}`.
[shardTreeObj.js:1879-1898] [mySQLTemplates/shardTreeTpl.sql:80-94]

| Record member | Content |
|---------------|---------|
| `shardHash` | `hash` |
| `shardHashID` | `hashID` |
| `shardDate` | time stored, `YYYY-MM-DD HH:MM:SS` |
| `shardExpire` | null at this commit |
| `shardOwnSignature` | JSON text `{"token":<hashID>,"sig":<hashSig>}` |
| `shardOwnerID` | null at this commit (owner table no longer written) [shardTreeObj.js:2036] |

These member names appear on the wire in `sendShardMetaResult.tRec` (section 10).

## 10. Audit, replicate, prune

README: "Each retrieval response includes a confirmation count — if copies fall below a
safe threshold, the network self-heals" [README.md:115].

**SH-29** After a fetch, the node that obtained the bytes broadcasts `shardAudit` and
counts distinct responders for 3550 ms. Let `nMin` be 3 when the bytes came from another
node, and 2 when they came from the auditor's own store (the auditor does not answer its
own broadcast). [shardTreeObj.js:1544-1588] [shardTreeObj.js:451-454] [shardTreeObj.js:1484]

| Responders `n` | Outcome | Action |
|----------------|---------|--------|
| `n == nMin` | healthy | none |
| `0 < n < nMin` | replicating | SH-30 |
| `n > nMin` | pruning | SH-32 |
| `n == 0` | deadShard | none |

**SH-30** Replicate: select one node excluding the responders (section 4), send it
`waitForShard {shardId, sownId, repair: true}`, then stream the bytes with
`filename = {req:"storeShard", repair:true, hosts:[responders], shard:{hash, hashID, nCopys:1}}`.
[shardTreeObj.js:1690-1782]

**SH-31** A node receiving a repair store asks one of `hosts`, chosen at random, for the
record with the cell request `sendShardMeta {shard}` expecting
`sendShardMetaResult {result:"OK", tRec}`; `tRec` has the members of section 9. With a
record it stores record and bytes and replies `{"shardStoreRes":true,"shardId":<hash>}`;
without one it replies `shardStoreRes:false`. [shardTreeObj.js:1994-2029] [shardTreeObj.js:1899-1943]

**SH-32** Prune: the auditor picks one responder at random and sends it the cell request
`deleteShard {response:"deleteShardResult", shard:{hash, hashID}}`. The receiver removes
its record and replies `{req:"shardDeleteResult", result:"OK"}` or a `FAIL_...` code
(`FAIL_DB_ERR`, `FAIL_DB_EMPTYSET`, `FAIL_DB_ERR02`, `FAIL_DB_ERR03`, `FAIL_NOTFOUND`).
The reply naming is under question; see 09.
[shardTreeObj.js:1589-1612] [shardTreeObj.js:1613-1689]

## 11. Delete by owner

**SH-17** A holder receiving the `deleteShard` broadcast MUST ignore it when `shard.pubKey`
is absent or it has no record for (`hash`, `hashID`). Otherwise it checks the ownership
object for the record, `{ownMUID: shard.ownerID, pubKey: shard.pubKey, token: <stored token>,
signature: <stored sig>}`, by ID-15, and MUST ignore the request unless that succeeds. It then removes the record,
removes the stored bytes when this was the last record for `hash`, and replies
`pShardDeleteResult`. [shardTreeObj.js:1242-1325]

**SH-33** The `delAuth` member, when used, is the owner's signature over `hashID`
(`sign(hashID)`), the same value as the record's `sig` (see ID-5).
[borgIOSptreeAPI.js:614-624] [shardTreeObj.js:1016-1029]

**SH-33a** The node that receives a store request from a client MAY be a node that does not
store the data. It submits the request to other nodes, selected by the proof-of-work
placement in section 4, and a client MUST NOT assume that the node it contacted holds a
copy.

## 12. Copies

The default number of copies is 3: the client default for `nCopys`, the cap used on
retry passes, and the audit target. [borgIOSptreeAPI.js:371] [shardTreeObj.js:532] [shardTreeObj.js:1544]
