# 03. Transport and messages

All references are to `nodeJS/src/` at commit `288a8db`. Numbers are collected in
[08-constants-and-ports.md](08-constants-and-ports.md).

## 1. Transport

**TR-1** Node-to-node and client-to-receptor traffic MUST use HTTP/1.1 over TLS.
[peerTree.js:5647] [ptreeReceptorObj.js:24]

**TR-2** Nodes present self-signed certificates and no certificate authority is involved
(README: "Self-signed TLS" [README.md:175]). A client MUST therefore be able to connect to
a server whose certificate does not chain to a public CA. [peerTree.js:5647] [README.md:175]

**TR-2a** A node MUST NOT use a peer's certificate to identify it, and a client MUST accept
any certificate (see TR-2). The network does not use DNS. A peer is identified only by its
public IPv4 address and its public-key address (see 02). A node MUST accept traffic only
from addresses that belong to its current tree id, and a joining address MUST be on the
network's admission list (MB-16).

**TR-3** Each cell type has a fixed `netPort`, `recpPort` and `monPort`
(see 08). A node MUST listen for node-to-node traffic on its cell's `netPort`, and a
sender MUST address a peer at `https://<external IPv4>:<netPort>`. The `=><int>` suffix of
a node address is removed before connecting. [peerTree.js:5913] [peerTree.js:6581] [peerTree.js:6744-6747]

**TR-4** Each HTTP exchange carries one message. Senders set `Connection: close` and
servers answer with `Connection: close`. [peerTree.js:5668] [peerTree.js:6749-6753]

## 2. Node-to-node endpoints (on netPort)

| Method and path | Body | Purpose | Source |
|-----------------|------|---------|--------|
| `POST /netREQ` | JSON envelope | deliver a request or a broadcast | [peerTree.js:5722-5816] |
| `POST /netREPLY` | JSON envelope | deliver a reply to an earlier request | [peerTree.js:5819-5902] |
| `POST /binShard/?streamId=&index=&shardId=` | raw bytes | deliver one chunk of a binary stream | [peerTree.js:5680-5721] |
| any other | none | returns `200` with a text welcome message (not valid JSON) | [peerTree.js:5904-5910] |

Paths are matched by prefix. [peerTree.js:5680] [peerTree.js:5722] [peerTree.js:5819]

### 2.1 Envelope

**TR-5** The body of `/netREQ` and `/netREPLY` MUST be a JSON object with a single member
`msg` holding the message object: `{"msg": { ... }}`, sent with
`Content-Type: application/json` and a correct `Content-Length`.
[peerTree.js:6740-6753] [peerTree.js:5753-5754] [peerTree.js:5848-5849]

**TR-6** The HTTP response only acknowledges transport delivery. A successful delivery is
`200` with body `{"netPOST":"OK"}`. The application-level reply, if any, arrives later as
a separate `POST /netREPLY` from the peer to the requester's `netPort`.
[peerTree.js:5787-5788] [peerTree.js:5872-5873] [peerTree.js:6626-6659]

**TR-7** Requests and replies are correlated by the pair (`reqId`, `response`): a request
carries `req` (its name), `response` (the reply name it expects) and `reqId`; the reply
carries the same `reqId` and `response` equal to the expected name. A requester MUST
generate `reqId` as a UUID when the caller did not supply one.
[peerTree.js:401-412] [peerTree.js:457-470]

**TR-8** Some older messages do not use (`reqId`, `response`); their replies are recognised
by a distinguishing member name (for example `whoIsRootReply`, `addResult`,
`pingResult`). These are marked "keyed" in the catalogue. [peerTree.js:1288-1290] [peerTree.js:2294] [peerTree.js:6107]

**TR-9** On receipt, if the message has no `remIp` member the server MUST set `remIp` to
the TCP peer address with any `::ffff:` prefix removed. If the message already has a
`remIp` member, that value is used as it stands. [peerTree.js:5663-5666] [peerTree.js:5767] [peerTree.js:5864]

**TR-10** Receivers MUST ignore members they do not recognise. Senders in the reference
leave bookkeeping members in transmitted messages (`errCount`, `sentTime`, and on retries
`toHost`, `endpoint`, `xhrError`, `xhrErCode`, `retryStartTime`).
[peerTree.js:6737-6738] [peerTree.js:6758-6763] [peerTree.js:6534-6536]

### 2.2 Gating by node state

A node's routing status is one of `startup`, `startingJoin`, `waitingToJoin`, `online`,
`root`, `shutdown`, `offline` (see 04).

**TR-11** For `/netREQ`, let `ALLOW` be the request names `whoIsRoot?`, `joinReq`,
`joinWaitOK?`, `resultFromJoin`, `joinerSaysTreeSize`. A server MUST apply:

1. If the node is neither `online` nor `root`, the message has no `PNETCOREX`, its
   `ptreeId` differs from the node's and `req` is not in `ALLOW`: respond `522`.
2. If the message has `PNETCOREX`: when `ptreeId` differs from the node's and `req` is not
   in `ALLOW`, respond `523`; otherwise hand it to the core layer.
3. If the message has no `PNETCOREX`: when `ptreeId` differs from the node's, respond
   `523`; otherwise hand it to the cell layer.

[peerTree.js:5756-5786]

**TR-12** For `/netREPLY`, a node that is neither `online` nor `root` MUST respond `552`
unless the reply has a member `addResult`, `resultAddMeRight` or `whoIsRootReply`, or its
`response` is `pushingRTabToParentResult`, `joinerSaysTreeSizeResult` or
`joinWaitOKReply`. Accepted replies with `PNETCOREX` go to the core layer, others to the
cell layer. [peerTree.js:5852-5871]

### 2.3 Status codes

| Code | Endpoint | Meaning | Class | Source |
|------|----------|---------|-------|--------|
| 200 | all | delivered | ok | [peerTree.js:5787] |
| 404 | `/binShard` | unknown `streamId` | fatal | [peerTree.js:5687-5690] |
| 413 | `/netREQ`, `/netREPLY` | body larger than the maximum | fatal | [peerTree.js:5729-5736] [peerTree.js:5826-5833] |
| 500 | any | unclassified server error | fatal | [peerTree.js:5794] [peerTree.js:174] |
| 501 | any | server did not finish handling within the server response timeout | retry | [peerTree.js:5669-5673] |
| 520 | `/netREQ` | body is not valid JSON | fatal | [peerTree.js:5748-5752] |
| 521 | `/netREQ` | no `msg` member | fatal | [peerTree.js:5753-5754] |
| 522 | `/netREQ` | node is not accepting this request in its current state | retry | [peerTree.js:5764] |
| 523 | `/netREQ` | `ptreeId` mismatch | fatal | [peerTree.js:5777] [peerTree.js:5783] |
| 550 | `/netREPLY` | body is not valid JSON | fatal | [peerTree.js:5842-5846] |
| 551 | `/netREPLY` | no `msg` member | fatal | [peerTree.js:5848-5849] |
| 552 | `/netREPLY` | node is not accepting this reply in its current state | retry | [peerTree.js:5861] |

The classes "fatal" and "retry" are the reference's own grouping. [peerTree.js:154-175]

**TR-13** Error responses are JSON objects with at least
`{"netPOST":"FAIL","type":"netREQ"|"netREPLY"|"NotSet", ...}`. Clients MUST decide on the
status code, not the body. [peerTree.js:5672] [peerTree.js:5797-5802] [peerTree.js:6759-6765]

### 2.4 Limits and timeouts

**TR-14** A server MUST reject a `/netREQ` or `/netREPLY` body longer than 300 000 000
characters with `413` and close the connection. [peerTree.js:145] [peerTree.js:5729-5737]

**TR-15** A sender treats a request as failed when no HTTP response arrives within 3000 ms
(local code `xTime`) or the connection errors (local code `xError`).
[peerTree.js:6754] [peerTree.js:6774-6799]

**TR-16** A server answers `501` when it has not completed handling within 2500 ms.
[peerTree.js:5669-5673]

**TR-17** After a request has been delivered (`200`), the requester waits for the
application reply for a per-request time, default 10 000 ms, then treats the request as
timed out. Individual procedures use other values (see 08).
[peerTree.js:401] [peerTree.js:420-436]

### 2.5 Failure handling and retry

On a non-200 response, timeout or connection error the sender applies these rules in
order. [peerTree.js:4321-4369]

**TR-18** `whoIsRoot?` is never retried. [peerTree.js:4324-4327]

**TR-19** A failed `bcast` is not retried to the same peer; the sender instead delivers
the same broadcast directly to the children of the unreachable child, using the copy of
that child's routing table it holds. [peerTree.js:4340-4343] [peerTree.js:2483-2504]

**TR-20** If the peer is now classed as failing (see 04, MB-20) the failure-handling
procedure starts and the message is not retried. [peerTree.js:4348-4351]

**TR-21** Pings, ping results and `addMeToYourRight` are not retried.
[peerTree.js:4359-4367]

**TR-22** Any other message is queued and resent no sooner than 500 ms later. At most 20
messages are queued per destination; a message that cannot be queued is failed.
[peerTree.js:6505-6544] [peerTree.js:4362]

## 3. Broadcast

**TR-23** A broadcast is a core request `{"req":"bcast","msg":{...}}`. The originator adds
its `ptreeId` to the inner `msg`. [peerTree.js:2447-2453]

**TR-24** An originator that is not the root MUST send the broadcast to the root and to
each of its own children. The root sends only to its children. [peerTree.js:2455-2458]

**TR-25** A node that receives a `bcast` MUST deliver it to its cell layer, forward the
unchanged message (original stamp, see ID-7) to each of its children, and then process
the inner `msg` in the core layer. [peerTree.js:7126-7135] [peerTree.js:2463-2479]

**TR-26** A node MAY receive the same broadcast more than once and MUST tolerate it; the
reference does not carry a broadcast identifier at this layer. [peerTree.js:2455-2458] [peerTree.js:7126-7135]

**TR-27** Cell-level broadcasts are marked by the inner member `appLevelBcast: true` and
normally carry a `to` member naming the audience (for example `"shardCells"`).
[peerTree.js:5945-5948] [shardTreeObj.js:856-857]

Core broadcast kinds (members of the inner `msg`):

| Member | Other members | Sent by | Effect on receivers | Source |
|--------|---------------|---------|---------------------|--------|
| `addMe: true` | | any node at start | sender is added to the contact list | [peerTree.js:5935-5940] [peerTree.js:6985-6988] |
| `rootTabUpdate` | object `{rootIp, lastNodeIp, lastNodeNbr, nextParent, nextPNbr}` | root | update root pointers (04) | [peerTree.js:2431-2442] [peerTree.js:4273-4287] |
| `lnodeNewLastNode` | `newLastNodeNbr`, `parentNodeUpdate` (`false` or `{oldParent,newParent}`) | root, parent, or moved node | update last-node pointers (04) | [peerTree.js:3234] [peerTree.js:4225-4248] |
| `rootDeath` | `bestRootIp`, optional `reason` | root | receivers leave the tree and rejoin (04) | [peerTree.js:1215] [peerTree.js:4218-4224] |
| `checkSystemClock` | object `{rootTime, rootGeneration}` | root of `cronoTreeCell` | record root time (05) | [peerTree.js:856] [peerTree.js:4253-4257] |
| `findWhoHasChild` | object `{ip, reqId}` | root | a node whose child list contains `ip` answers with the core request `{resultWhoHasChild:<own address>, reqId}` | [peerTree.js:2099] [peerTree.js:4300-4307] |
| `peerSendIp` | value = position number | any | the node at that position answers with the core request `{responseSendIp:<own address>}` | [peerTree.js:3065] [peerTree.js:3096-3100] |

The handlers for `newNode`, `simReplaceNode`, `removeNode`, `newLastHost` and
`whoHasNodeIp` exist but no sender was found in the reference; they are treated as legacy
and not specified. [peerTree.js:4210] [peerTree.js:4249-4270] [peerTree.js:4288-4295]

## 4. Core message catalogue

All are sent to `/netREQ` with `PNETCOREX: true`; replies go to `/netREPLY` with
`PNETCOREX: true`. "std" means the (`reqId`, `response`) convention of TR-7, with reply
name given. Every reply of the std kind has `result` unless noted. Types: *addr* is a node
address string, *rtab* is a routing table object (04), *int* is a JSON number.

### 4.1 Discovery and join

| `req` | Request members | Reply | Reply members | Source |
|-------|-----------------|-------|---------------|--------|
| `whoIsRoot?` | none | keyed `whoIsRootReply` | object `{rip: addr, status, reportBy: addr, rtab, pCount: int}`, or the string `"notready"` or `"deadnode"` | [peerTree.js:1318-1322] [peerTree.js:3899-3934] |
| `joinReq` | `reqId` (required) | keyed `addResult` + `reqId` | see 04, section 3 | [peerTree.js:2248-2251] [peerTree.js:3780-3794] [peerTree.js:3213-3229] |
| `joinWaitOK?` | `ticketId` = the `reqId` of the `joinReq` | std `joinWaitOKReply` | `result: {status: "keepWaiting" or "STOP", joinState: string}` | [peerTree.js:2326-2331] [peerTree.js:3835-3874] |
| `joinerSaysTreeSize` | none | std `joinerSaysTreeSizeResult` | `result: "OK"`, `size: int` | [peerTree.js:4116-4141] |
| `resultFromJoin` | none | std `resultFromJoinResult` | `result: "OK" or "FAILED_JOIN"` | [peerTree.js:3615-3653] |
| `myHealthCheck` | none | std `myHealthCheckReply` | `status: "OK"` (from a root) or `{nodeStatus, errState}`; no `result` | [peerTree.js:3654-3669] [peerTree.js:3935-3945] |
| `sendPCount` | none | std `sendPCountReply` | `result: {pCount: int}` | [peerTree.js:3725-3738] [peerTree.js:3825-3834] |

### 4.2 Inspection

| `req` | Request members | Reply | Reply members | Source |
|-------|-----------------|-------|---------------|--------|
| `sendNodeData` | `reqId` | keyed `sendNodeDataResult` + `reqId` | object `{ip, status, err, eTime, coldStart, lastRootGen, rootGen, rtab}`, or `"offline"` | [peerTree.js:1152-1156] [peerTree.js:3875-3898] |
| `peerSaysSendData` | none | std `peerSaysSendDataResult` | `result: "OK"`, `data:` same object as above | [peerTree.js:1611-1646] |
| `whoIsYourLeft` | none | std `whoIsYourLeftResult` | `result: "OK"`, `myLeftIp: addr or null`, `myParent: addr or null` | [peerTree.js:1159-1181] |
| `sendMeYourLastChildIp` | none | std `sendMeYourLastChildIpResult` | `result: "OK" or "ZEROCHILD"`, `lastChildIp: addr or "empty"` | [peerTree.js:4659-4690] |

### 4.3 Liveness

| Message | Members | Reply | Source |
|---------|---------|-------|--------|
| ping | `ping: "hello"`, `myStatus`, optional `action: "checkMyStatus"` | keyed: `pingResult: "hello back"`, `statAction: "OK" or "doRejoinNet"`, `nodeStatus`, `rtab` | [peerTree.js:6144] [peerTree.js:7108-7125] |
| relay ping | `gping: "hello"`, `target: addr` | keyed: `pingTargResult: {ptime, pStatus: "OK", target}` or `gpingResult: {targetIP, ptime, pStatus: "targDead" or "Timeout"}` | [peerTree.js:6005] [peerTree.js:6028-6068] |

### 4.4 Tree maintenance (see 04 for the procedures)

| `req` | Request members | Reply (std) | `result` values and extra members | Source |
|-------|-----------------|-------------|-----------------------------------|--------|
| `rootSaysDoPBatch` | `children`: array of child descriptors | `rootSaysDoPBatchResult` | `OK`, `FAIL_CHILDOVERFLOW`, `FAIL_CHILDUPLICATE` | [peerTree.js:3358-3404] |
| `rootSaysAddChain` | `chainIp: addr` | `rootSaysAddChainResult` | `OK` | [peerTree.js:3306-3334] |
| `rootSaysLnUpdateRTab` | `rtab` | `rootSaysLnUpdateRTabResult` | `OK` | [peerTree.js:1647-1667] |
| `rootSaysYourLastNode` | `rootRTab: rtab` | `rootSaysYourLastNodeResult` | `OK` | [peerTree.js:1699-1737] |
| `rootSaysLastMoveTo` | `hotRtab: rtab`, `newParent: false or {oldParent,newParent}` | `rootSaysLastMoveToResult` | `OK` or a failure string | [peerTree.js:1738-1806] |
| `parentSaysLastMoveTo` | `hotRtab: rtab`, `newParent` | `parentSaysLastMoveToResult` | `OK` or a failure string; `newLnIp: addr` | [peerTree.js:4691-4746] |
| `rootSaysDropLastNode` | `lastNode: addr` | `rootSaysDropLastNodeResult` | `OK`, `FAILED_NOT_MYCHILD` | [peerTree.js:1669-1698] |
| `rootSaysDropPDropChild` | `dropIp: addr`, `case: string` | `rootSaysDropPDropChildResult` | `OK`, `FAIL_DROP_NOTMINE`, `FAILED_CASE2_LASTDROP`, `FAILED_CASE3_2NDLAST`, `FAILED_LASTPCASE` | [peerTree.js:4538-4658] |
| `parentSaysRDropNode` | `nodeIp: addr`, `parentRtab: rtab`, `myLeft`, `myRight` | `parentSaysRDropNodeResult` | `OK` | [peerTree.js:4426-4518] |
| `parentDropLastNode` | none | `parentDropLastNodeResult` | `OK` | [peerTree.js:1807-1838] |
| `peerAddMeToYourRight` | none | `peerAddMeToYourRightResult` | `OK`, `FAIL_ADDRIGHT`, `FAIL`, `ROOT_FAIL` | [peerTree.js:1839-1870] [peerTree.js:1905-1931] |
| `peerAddMeToYourLeft` | none | `peerAddMeToYourLeftResult` | `OK`, `FAIL_ADD_MELEFT`, `FAIL`, `ROOT_FAIL` | [peerTree.js:1932-1963] |
| `movedAddMeToYourLeft`, `addMeToYourLeft` | optional `ip` | `movedAddMeToYourLeftResult` | `OK` or a failure string | [peerTree.js:1871-1904] [peerTree.js:4040-4047] |
| `parentUpdateMyRTab` | `rtab`, `childIp: addr` | `parentUpdateMyRTabResult` | `OK`, `FAIL_CHILD_NOTFOUND` | [peerTree.js:1964-1998] |
| `pushingRTabToParent` | `rootRTab: rtab` | `pushingRTabToParentResult` | `OK`, `pushRTabFAILD` | [peerTree.js:4143-4170] |
| `lastNodeMoveTo` | `dropIp: addr`, `newRTab: rtab` | `lastNodeMoveToReply` | `result: {targetIP, time, status: "moveOK", "moving" or "RTAB_NA", newLastIp}` | [peerTree.js:2799-2804] [peerTree.js:2937-3030] |
| `addMeToYourRight` | `ip`, `nbr: int`, optional `reqId` | keyed `resultAddMeRight` + `reqId` | `"OK"` or `"invalid nodeNbr"` | [peerTree.js:2994] [peerTree.js:4025-4033] |
| `addMeAsYourParent` | `ip` | none | receiver sets its parent to the sender | [peerTree.js:2655] [peerTree.js:4048-4051] |
| `dropMeAsChildLastNode` | `ip: addr` | none | receiver removes `ip` from its children | [peerTree.js:2605-2610] [peerTree.js:3813-3820] |
| `rootStatusDropNode` | none | keyed `resultRootStatusDropNode` | `"OK"` or `"busy"` | [peerTree.js:3795-3808] |
| `rootStatusDropComplete` | none | none | | [peerTree.js:2005-2008] [peerTree.js:3809-3812] |
| `nextpRestoreState` | `reqId` | keyed `nextpRestoreStateReply` | `"OK"` | [peerTree.js:3692] [peerTree.js:4034-4039] |

A child descriptor in `rootSaysDoPBatch` has the members `ip`, `parent`, `left`, `right`,
`level`, `lastNode`, `lnode`, `reqId`, `nextPNbr`, `nodeNbr`, `parentNbr`, `joinPtreeId`,
`nextParentIp`, `rootRTab`; the receiver uses `ip` and `nodeNbr`.
[peerTree.js:3192-3207] [peerTree.js:3393-3395]

### 4.5 Binary stream control (see 06, section 7)

| `req` | Members | Reply | Source |
|-------|---------|-------|--------|
| `getFile` | `reqId`, `response`, `filename`, `stream` descriptor, plus caller members | std, name = the request's `response`; `result: "STREAM_META_ACK"`, `status: "readyForShards"` | [DStreamMgrObj.js:195-254] [DStreamMgrObj.js:470-527] [peerTree.js:3772-3775] |
| `sendShard` | `streamId`, `shardIdx: int`, `shardId: hex`, `shardSize: int` | none; the chunk arrives on `/binShard` | [DStreamMgrObj.js:550-558] [peerTree.js:3776-3779] |
| `TRANSFER_OK` | **not determined** (no sender or handler body found) | | [peerTree.js:3768-3771] |

## 5. Receptor (client to node)

A receptor is an HTTPS server on the cell's `recpPort`.

**TR-28** A generic receptor accepts only `POST`; other methods get `405`. The path is not
significant. [ptreeReceptorObj.js:56-60]

**TR-29** The body MUST be JSON of the form `{"msg": {"req": "<name>", ...}, "borgToken": {...}}`.
Invalid JSON gets `400`. [ptreeReceptorObj.js:71-84] [borgIOSptreeAPI.js:82-101]

**TR-30** The receptor MUST verify `borgToken` by rule ID-12 before acting. A failed check
gets status `450` and the body
`{"result":false,"error":"Invalid BorgToken Request Rejected","msg":"<reason>"}`.
The `cronoTreeCell` receptor does not require a token (see 05, TS-5). [ptreeReceptorObj.js:95-113] [shardTreeObj.js:378-393]

**TR-31** Request `selectEndPoints` (any receptor): the reply is
`{"result":"listOK","useReceptors":["https://<ip>:<recpPort>", ...]}` or
`{"result":"noEndpoints"}`. The list is a sample of nodes of the same cell, refreshed
periodically, of at most 15 entries. [ptreeReceptorObj.js:119-157] [peerTree.js:149-150]

**TR-32** A receptor body longer than 300 000 000 characters is not processed.
[ptreeReceptorObj.js:65-68] [shardTreeObj.js:276-279]

Cell-specific receptor requests: `cronoTreeCell` in 05, `shardTreeCell` in 06.

The shard receptor differs from the generic receptor in that it also dispatches on path
(`/netREQ`, `/storeShard`) and answers JSON parse errors with `200`; see 06.
[shardTreeObj.js:181-341]
