# 04. Membership and the broadcast tree

All references are to `nodeJS/src/peerTree.js` at commit `288a8db` unless another file is
named. Message shapes are in [03-transport-and-messages.md](03-transport-and-messages.md).

The tree-repair code in the reference is long and has several code paths that appear to be
older and newer versions of the same procedure. This document specifies the procedure that
the current failure handler reaches. Paths that could not be shown to be reachable are
listed in section 8 rather than specified.

## 1. The tree

Each cell forms one tree. Let `m` be the cell's `maxChildren` (called `maxPeers` in the
code). Nodes hold positions numbered `1..lnode`, filled left to right, level by level.

**MB-1** Position 1 is the root. The parent of position `n > 1` is position
`floor((n - 2) / m) + 1`. [peerTree.js:2054-2057] [peerTree.js:2102-2108]

**MB-2** The level of position `n` is the smallest `L >= 1` such that
`n <= 1 + m + m^2 + ... + m^(L-1)`. [peerTree.js:2109-2117]

**MB-3** Positions also form a chain: the *left* neighbour of position `n` is the node at
`n - 1` and the *right* neighbour is the node at `n + 1`. The root has no left neighbour
and the last node has no right neighbour. [peerTree.js:3182-3190] [peerTree.js:1063-1068]

**MB-4** The number of free child slots under the parent currently being filled, given
`lnode`, is `m` when `lnode = 1`; otherwise with `c = (lnode - 1) mod m` it is `0` when
`c = 0` and `m - c` otherwise. [peerTree.js:2118-2129]

### 1.1 Routing table (`rtab`)

Each node keeps this object and sends it inside several messages. [peerTree.js:760-779]

| Member | Type | Meaning |
|--------|------|---------|
| `ptreeId` | string (UUID) | identifier of this tree; created by the node that started as root, copied by joiners |
| `rootNodeIp` | addr | the root |
| `rootRTab` | rtab or `"na"` | the last node's copy of the root's table; `"na"` elsewhere |
| `myNodes` | array | children, in position order: `{ip: addr, nbr: int, pgroup: [], rtab: rtab or "na"}` |
| `lastNode` | addr | the last node |
| `lnode` | int | position number of the last node (the node count) |
| `leftNode`, `rightNode` | addr or null | chain neighbours |
| `myParent` | addr or null | parent |
| `nextParent` | addr | the node that will receive the next joining children |
| `nextPNbr` | int | position number of `nextParent` |
| `nodeNbr` | int | this node's position |
| `mylayer`, `nlayer` | int | this node's level; number of levels |
| `lnStatus` | `"OK"` or `"moving"` | set while the node is relocating |
| `rootLock` | bool | root is processing a join batch or a drop |
| `pCount` | int | root's last counted number of reachable nodes |
| `sysTime` | int ms | informational |

**MB-5** A parent keeps, for each child, a copy of that child's `rtab` with the child's own
`myNodes[].rtab` entries replaced by `"na"`. The copy is refreshed from every ping reply.
[peerTree.js:6116] [peerTree.js:6206-6244]

**MB-6** The last node keeps a copy of the root's `rtab` in `rootRTab`; the root sends it
after every join batch and every completed drop (`rootSaysLnUpdateRTab`).
[peerTree.js:1647-1667] [peerTree.js:3268]

## 2. Node states

```mermaid
stateDiagram-v2
    [*] --> startup
    startup --> root: no contact answers with a root
    startup --> startingJoin: a root was found
    startingJoin --> waitingToJoin: addResult reJoinQued or BATCH_OK
    startingJoin --> offline: sorryTryNewRoot, refusal, send failure, 3500 ms without reply
    waitingToJoin --> online: joinWaitOK? answered STOP
    waitingToJoin --> offline: root unreachable while waiting
    online --> root: last node replaces a failed root
    online --> shutdown: told to rejoin, rootDeath heard, repair failed
    root --> shutdown: larger tree found, repair failed
    shutdown --> offline: after random delay
    offline --> startup: restart
```

Sources: [peerTree.js:748] [peerTree.js:2237] [peerTree.js:2245] [peerTree.js:2304]
[peerTree.js:2265] [peerTree.js:2660] [peerTree.js:6289-6303].

**MB-7** "Restart" in the reference is a process exit after a random delay of
2250 ms plus 0 to 10 000 ms; an external supervisor starts the process again, and the node
then begins at `startup` with a new random `ptreeId`. An implementation MAY restart
in-process provided it resets all routing state and waits the same random delay.
[peerTree.js:6288-6303] [peerTree.js:764]

## 3. Discovery and join

### 3.1 Contact list

**MB-8** A node keeps a persistent list of known peers of the same cell, each
`{ip, errors, date, pKey, isRoot, lastState}`. A peer is added when a core request from it
passes verification, or when its `addMe` broadcast is received. The list is limited to the
10 most recently heard distinct addresses. [peerTree.js:6871-6922] [peerTree.js:6949-6982] [peerTree.js:7094-7097]

**MB-9** A node with an empty contact list starts as root of a new tree: `nodeNbr = 1`,
`rootNodeIp = nextParent = own address`, status `root`. [peerTree.js:5560-5564] [peerTree.js:2234-2240]

How the first contact list is provisioned is outside the protocol (the reference reads a
file named after the port and cell). [peerTree.js:5554-5555]

### 3.2 Finding the root

**MB-10** A starting node sends `whoIsRoot?` to every contact in turn, waiting up to 15 s
for each, and groups the object replies by `rip`. [peerTree.js:1240-1273] [peerTree.js:1277-1324]

**MB-11** A node answers `whoIsRoot?` only when `online` or `root`, and after checking its
own health: a non-root sends `myHealthCheck` to its root and is healthy when the reply has
`status: "OK"` and the reply's stamped `ptreeId` equals its own. A healthy node replies
with the object form, where `pCount` is `lnode` for a non-root and
`lnode + queued joins + joins in the current batch` for a root. An unhealthy node replies
`"deadnode"` and leaves the tree. Any other node replies `"notready"`.
[peerTree.js:3899-3934] [peerTree.js:3654-3669]

**MB-12** The node chooses the root with the largest tree size. The size of a candidate is
the `pCount` reported by the candidate root itself when it was among the contacts,
otherwise the `size` from `joinerSaysTreeSize` sent to it. Ties keep the first seen.
[peerTree.js:2379-2408] [peerTree.js:4116-4132]

**MB-13** If no root is found, or the best root is the node itself, the node becomes root
(MB-9). Otherwise it joins the chosen root. [peerTree.js:2214-2241]

### 3.3 Join exchange

```mermaid
sequenceDiagram
    participant J as Joiner
    participant R as Root
    participant P as nextParent
    participant L as Last node
    J->>R: joinReq {reqId}
    R-->>J: addResult reJoinQued
    Note over R: batch = queued joiners that fit under nextParent
    R-->>J: addResult BATCH_OK {position data}
    R->>P: rootSaysDoPBatch {children}
    P-->>R: rootSaysDoPBatchResult OK
    R->>L: rootSaysAddChain {chainIp = first of batch}
    L-->>R: rootSaysAddChainResult OK
    R->>R: bcast lnodeNewLastNode
    R->>J: rootSaysLnUpdateRTab {rtab} (to the new last node)
    loop every 500 ms (first after 3500 ms)
        J->>R: joinWaitOK? {ticketId}
        R-->>J: joinWaitOKReply keepWaiting / STOP
    end
    Note over J: STOP -> online
```

**MB-14** The joiner sends `joinReq` with a fresh `reqId` and waits 3500 ms for the first
`addResult` carrying that `reqId`. [peerTree.js:2244-2254] [peerTree.js:2369-2374]

**MB-15** The root answers `joinReq` as follows. [peerTree.js:3780-3794]

| `addResult` | When | Joiner action |
|-------------|------|---------------|
| `UKNOWN_NO_SOUP_4U` | the sender's address is not on the root's admission list (see MB-16) | the join attempt resolves as failed; this reply does not itself restart the node [peerTree.js:4090] |
| `sorryTryNewRoot` | the root's membership check on the joiner's address finds it already in the tree or being dropped (the member that carries the address is the subject of 09, question 21) | leave and restart [peerTree.js:4075-4081] |
| `reJoinQued` | request queued | adopt the reply's stamped `ptreeId`; wait [peerTree.js:4083-4088] |
| `BATCH_OK` | position assigned | install position data (MB-18); keep waiting [peerTree.js:4069-4073] |

**MB-16** A root MUST consult an admission list keyed by the joiner's source address
before queueing a join, and MUST refuse when the address is absent or the list cannot be
read. The storage of this list is outside the protocol. [peerTree.js:3739-3759] [peerTree.js:3781-3784]

**MB-17** The root processes queued joins in batches while holding its root lock. A batch
takes `min(open, queued)` joiners, where `open` is the value of MB-4, or `m` when that
value is 0 (the next parent is empty). All members of a batch become consecutive children
of `nextParent`. [peerTree.js:3118-3163]

**MB-18** `BATCH_OK` carries, and the joiner installs, these members:
`parent`, `left`, `right` (null for the last of the batch), `lastNode`, `lnode`,
`layer`, `nodeNbr`, `nextPNbr`, `nextParentIp`, `joinPtreeId`, `childNodes` (empty array),
`rootRTab`. The joiner sets `rootNodeIp` to the sender, `ptreeId` to `joinPtreeId`,
`myNodes` to `childNodes`. For the batch: `left` of the first member is the previous last
node; `nodeNbr` of member `i` (from 0) is `lnode_before + i + 1`; `lastNode` is the last
member; `lnode` is `lnode_before + batch size`. [peerTree.js:3165-3230] [peerTree.js:4093-4115]

**MB-19** After sending `BATCH_OK` the root MUST, in order: have `nextParent` append the
children (`rootSaysDoPBatch`, or locally when the root is `nextParent`); have the previous
last node set its right neighbour to the first member (`rootSaysAddChain`, or locally);
broadcast `lnodeNewLastNode` with the new last node and count; update `lnode` and
`lastNode`; if the parent is now full, advance `nextPNbr` by one and set `nextParent` to
the node at that position (the right neighbour of the previous `nextParent`); send its
`rtab` to the new last node (MB-6); release the lock. If either of the first two steps
fails the batch is abandoned. [peerTree.js:3232-3273] [peerTree.js:3281-3294]

**MB-20a** A parent receiving `rootSaysDoPBatch` MUST refuse with `FAIL_CHILDOVERFLOW` if
the batch would exceed `m` children and with `FAIL_CHILDUPLICATE` if any address is
already a child; otherwise it appends `{ip, nbr: nodeNbr, pgroup: [], rtab: "na"}` for
each. [peerTree.js:3375-3404]

**MB-21** While waiting, the joiner polls the root with `joinWaitOK?` (`ticketId` = its
`joinReq` `reqId`), first after 3500 ms and then every 500 ms. The root answers
`keepWaiting` while the joiner is in the current batch or still queued under that ticket,
otherwise `STOP`. On `STOP` the joiner becomes `online`. If the poll fails or times out the
joiner waits up to 15 x 250 ms to have become `online` by other means and otherwise leaves
and restarts. [peerTree.js:2321-2367] [peerTree.js:3835-3874]

**MB-22** After starting, a node broadcasts `addMe` so that others record it as a contact.
[peerTree.js:5922-5940]

## 4. Heartbeat and failure detection

**MB-23** While `online` or `root`, a node pings on every pulse: its parent (with
`action: "checkMyStatus"`), each child, its left and right neighbours, and, when it is the
last node and not the root, the root. Each peer is pinged once per pulse.
[peerTree.js:6141-6169]

**MB-24** The pulse interval starts at 5000 ms and is adapted between 350 ms and 5000 ms
from the node's own recent message rate. The adaptation rule is local and not part of the
protocol. A root with no peers uses 500 ms. [peerTree.js:5168-5170] [peerTree.js:7006-7063] [peerTree.js:6183]

**MB-25** A node answers a ping only when `online` or `root`. The reply carries its status
and its full `rtab`. When the ping has `action: "checkMyStatus"` and the sender is not one
of the receiver's children (the last node treats the root as a child for this test), the
reply has `statAction: "doRejoinNet"`. [peerTree.js:7108-7125] [peerTree.js:4818-4833]

**MB-26** A node that receives `doRejoinNet` from its parent MUST leave the tree and
restart. [peerTree.js:6109-6114]

**MB-27** A ping that fails with status `523` (tree identifier mismatch) causes the sender
to leave the tree and restart. [peerTree.js:6099-6102]

**MB-20** A peer is classed as *failing* when, over send attempts to it in the last 60 s,
the failure fraction exceeds 0.3, or the exponential moving average of failures
(`ema = 0.2 * x + 0.8 * ema`, `x = 1` for a failure) exceeds 0.5, or a failure occurred in
the last 2000 ms. [peerTree.js:597-611] [peerTree.js:634-684]

**MB-28** Only the parent of a failing node starts its removal. For this purpose the last
node counts as the parent of the root. A node that sees a non-child failing takes no tree
action. [peerTree.js:4382-4386] [peerTree.js:2537-2551]

**MB-29** Before starting a removal the node checks its own connectivity; if it has none
it leaves the tree and restarts instead. How connectivity is tested is local.
[peerTree.js:4373-4380]

## 5. Repair: replacing a failed node

The rule in every case is the README's: "Failed nodes are replaced by the last node"
[README.md:39]. The last node takes the failed node's position and routing table; the node
before it becomes the new last node.

```mermaid
flowchart TD
    F[Child classed as failing] --> Q{Who is the parent?}
    Q -->|root| A[Root repair, section 5.1]
    Q -->|last node, failed node is root| B[Last node becomes root, section 5.3]
    Q -->|other| C[parentSaysRDropNode to root, section 5.2]
```
[peerTree.js:4397-4424]

### 5.1 Parent is the root

The root takes its root lock (waiting up to 60 s; on expiry it announces `rootDeath` and
restarts) and then: [peerTree.js:1338-1374]

| Case | Condition | Action | Source |
|------|-----------|--------|--------|
| 1 | two nodes, the other failed | reset to a single-node tree | [peerTree.js:1420-1441] |
| 2 | the failed child is the last node | remove it; send `rootSaysYourLastNode` to the previous child; if more than two nodes remain broadcast `lnodeNewLastNode` with `parentNodeUpdate: false` | [peerTree.js:1445-1465] |
| 3 | `lnode <= m + 1` (all nodes are root children) | put the last child's address in the failed slot, drop the last slot, send `rootSaysLastMoveTo {hotRtab}` to the last node with the failed child's stored `rtab` | [peerTree.js:1469-1496] |
| 4 | `lnode > m + 1` | ask the last node `whoIsYourLeft`; unless the failed node is the last node's parent, send `rootSaysDropLastNode` to that parent; adjust the stored `rtab` of the failed node (`lastNode`, `lnode - 1`, `nextParent`, `nextPNbr`, remove the last node from its children if present); put the last node's address in the failed slot; send `rootSaysLastMoveTo {hotRtab, newParent}`; broadcast `rootTabUpdate` | [peerTree.js:1500-1584] |

**MB-30** Before cases 2 to 4 the root re-evaluates `nextParent`/`nextPNbr`: when the tree
shrinks so that the current `nextParent` has no children left, `nextPNbr` decreases by one
and `nextParent` becomes the left neighbour of the old `nextParent` (or the root when
`lnode = m + 1`). [peerTree.js:1390-1416]

**MB-31** If a needed stored `rtab` is `"na"`, or any step's reply is not `OK`, the root
MUST broadcast `rootDeath: "migrateToHealthyRoot"` with `bestRootIp` set to the best root
it can find (MB-10 to MB-12, itself if none) and restart. [peerTree.js:1474-1478] [peerTree.js:1588-1610]

**MB-32** After a completed drop the root sends its `rtab` to the last node (MB-6).
[peerTree.js:1367]

### 5.2 Parent is neither root nor last node

**MB-33** The parent sends `parentSaysRDropNode {nodeIp, parentRtab, myLeft, myRight}` to
the root. The root, under its lock, adjusts `nextParent`/`nextPNbr` when the reporting
parent is full and its last child is the tree's last node, then sends
`rootSaysDropPDropChild {dropIp, case}` back to the parent and relays the outcome in
`parentSaysRDropNodeResult`. [peerTree.js:4426-4518]

**MB-34** A parent receiving `rootSaysDropPDropChild` MUST answer `FAIL_DROP_NOTMINE` if
`dropIp` is not its child. Otherwise: [peerTree.js:4551-4658]

- if the failed child is the tree's last node (the parent's last child): send
  `rootSaysYourLastNode` to the failed node's left neighbour, remove the child;
- otherwise send `parentSaysLastMoveTo {hotRtab}` to the last node with the failed child's
  stored `rtab`, put the last node's address in the failed slot, and, when the last node
  was this parent's own last child, remove that last slot;
- on success set `lastNode`/`lnode` to the new values and broadcast `lnodeNewLastNode`
  with `parentNodeUpdate: {oldParent: dropIp, newParent: <old last node>}`.

### 5.3 The root fails

**MB-35** The last node, on classing the root as failing, replaces it: it tells its own
parent `dropMeAsChildLastNode`, adopts its copy of the root's `rtab` (`rootRTab`), removes
itself from that table's children if present, decrements `lnode`, sets `lastNode` to its
former left neighbour, sets `rootNodeIp` to itself, keeps its previous
`nextParent`/`nextPNbr`, sends `addMeToYourLeft` to the node at position 2 and
`addMeAsYourParent` to each child, takes status `root`, and broadcasts `rootTabUpdate`.
If it has no usable `rootRTab` it leaves the tree and restarts.
[peerTree.js:4406-4415] [peerTree.js:2591-2666]

### 5.4 The moving node

**MB-36** A node receiving `rootSaysLastMoveTo` or `parentSaysLastMoveTo` MUST: remember
its current left neighbour and `nodeNbr - 1` as the new last node and count; replace its
whole `rtab` with `hotRtab`; if the adopted table's `rightNode` is itself, become the last
node at the adopted position instead; send `peerAddMeToYourRight` to its new left
neighbour and, if it has a right neighbour, `peerAddMeToYourLeft` to it; reply with the
outcome. After `rootSaysLastMoveTo` it additionally sends `parentDropLastNode` to its new
parent and broadcasts `lnodeNewLastNode`; after `parentSaysLastMoveTo` it returns the new
last node in `newLnIp` and the parent broadcasts. [peerTree.js:1751-1806] [peerTree.js:4704-4746]

**MB-37** A node receiving `peerAddMeToYourRight` (or `...Left`) sets that neighbour to
the sender unless it already is the sender (then it fails the request), and then passes
its updated `rtab` to its parent with `parentUpdateMyRTab`; a node without a parent (the
root) instead records the `rtab` on the matching child entry. [peerTree.js:1848-1870] [peerTree.js:1905-1963] [peerTree.js:1977-1998]

### 5.5 Effects of the repair broadcasts

**MB-38** On `lnodeNewLastNode`: the named node sets `rightNode = null`,
`lastNode = itself`, `lnode = newLastNodeNbr`, `lnStatus = "OK"`; every other node sets
`lastNode` and `lnode`. Every node whose `myParent` equals `parentNodeUpdate.oldParent`
sets `myParent` to `parentNodeUpdate.newParent`. [peerTree.js:4225-4248]

**MB-39** On `rootTabUpdate`: set `rootNodeIp`, `lastNode`, `lnode`, `nextParent`,
`nextPNbr` from the message; if the node is now the last node set `rightNode = null`;
remove children whose `nbr` exceeds `lnode`. [peerTree.js:4273-4287]

**MB-40** On `rootDeath` every receiver leaves the tree and restarts, joining
`bestRootIp` when it is given. [peerTree.js:4218-4224] [peerTree.js:2209-2212]

## 6. Root duties

**MB-41** Every 3500 ms a root repeats discovery (MB-10 to MB-12). If another root has a
strictly larger tree than its own `lnode + queued joins + joins in batch`, it broadcasts
`rootDeath: "migrateToHealthyRoot"` with that root as `bestRootIp`, and itself restarts to
join it. This is how two trees merge. [peerTree.js:1188-1236]

**MB-42** About once a minute a root walks the chain from itself to the right with
`sendNodeData` (800 ms per hop) to count reachable nodes into `pCount`.
[peerTree.js:1077-1119] [peerTree.js:1120-1158]

**MB-43** A root reports `pCount` on `sendPCount` and tree size on `joinerSaysTreeSize`.
[peerTree.js:3825-3834] [peerTree.js:4133-4141]

## 7. NAT

README: "Nodes detect when they're behind a router and register as
internalIP→externalIP" [README.md:149]. In the code the node address of such a node is
`"<ext>=><int>"` (external first) and messages are always sent to the external part
(TR-3). [peerTree.js:7158-7161] [peerTree.js:6560-6564] How several nodes behind one
external address are distinguished, and how inbound connections reach them, is
**not determined** from the code read; see 09.

## 8. Not specified

These exist in the reference but were not specified, because no caller was found, or the
handler is missing, or the path appears superseded: `sendMoveRequestToLastNode` and
`lastNodeMoveTo`/`lastNodeBecome` [peerTree.js:2673-2884], `rootStatusDropNode`
[peerTree.js:3795-3808], `nextpRestoreState` [peerTree.js:3679-3724], `rootDropThisNode`
[peerTree.js:4021-4024], `dropDanglingNode` [peerTree.js:4052-4055], `groupPing`
[peerTree.js:5953-6016], `patchReturningNodeIn` [peerTree.js:3405-3496],
`pushRTabToParent` [peerTree.js:4143-4153], `resultFromJoiningNode` [peerTree.js:3615-3629].
Their message shapes are still listed in 03 so that a receiver can recognise them.
