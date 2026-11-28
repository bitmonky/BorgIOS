# 01. Overview and roles

All references are to `nodeJS/src/` at commit `288a8db` unless a path is given.

## 1. The model in one page

BorgIOS is a set of independent peer-to-peer networks, one per *cell type*. Every node of
a cell type runs the same logic and listens on the same ports
(README: "Each cell's DNA (name, ports, maxChildren) is baked in at definition time"
[README.md:105]).

Within one cell type the nodes arrange themselves into a shallow, wide tree. The tree has
one job: to let any node send a message to all the others in few hops. Requests and
replies between two nodes go directly, not through the tree.

```
            client (holds a key pair)
                 |  HTTPS, JSON + BorgToken
                 v
        +------------------+
        | receptor (recpPort)           one node
        | cell logic                    of one cell
        | PeerTree base (netPort) <---- HTTPS, signed JSON ----> other nodes of the same cell
        +------------------+
```

A node therefore has three faces: [shardTreeCell.js:34-40] [README.md:80-84]

| Face | Port | Peer | Authentication |
|------|------|------|----------------|
| Network | `netPort` | other nodes of the same cell | message stamp (02, section 3) |
| Receptor | `recpPort` | clients, and nodes of other cells acting as clients | BorgToken (02, section 4), or the ownership signature for shard upload |
| Monitor | `monPort` | operator | not specified |

**OV-1** Cells of different types do not share a tree. A node MUST reject node-to-node
messages whose `ptreeId` is not its own, apart from the discovery and join requests listed
in TR-11. [peerTree.js:5756-5786]

**OV-2** A cell that needs a service of another cell MUST use that cell's receptor, as a
client. (README: "Cells communicate only through receptors" [README.md:86].)
[borgIOSptreeAPI.js:82-101] [peerTree.js:884-900]

## 2. Layers inside a cell

| Layer | Responsibility | Specified in |
|-------|----------------|--------------|
| PeerTree base | identity, transport, join, tree, heartbeat, repair, broadcast, binary stream | 02, 03, 04 |
| Cell logic | the cell's own requests, replies and broadcasts carried by the base | 05 (time), 06 (shards) |
| Receptor | the client-facing API | 03 section 5, 05, 06 |

**OV-3** The base layer marks its own messages with `PNETCOREX: true`. A message without
that member belongs to the cell logic. Broadcasts always travel as core messages; a
cell-level broadcast is recognised by `appLevelBcast: true` inside it.
[peerTree.js:6551-6559] [peerTree.js:5945-5948] [peerTree.js:5770-5786]

## 3. Cell types

Taken from the cell start files. The README table [README.md:90-103] lists some names that
have no start file in this repository (`peerTreeNet`, `serviceMgrCell`); those are not
covered.

| Cell | Role (README wording) | Specified here |
|------|------------------------|----------------|
| `cronoTreeCell` | Network time unification | yes, 05 |
| `shardTreeCell` | Distributed shard storage | yes, 06 |
| `peerPaysCell` | Borg Shell ledger | no, 07 |
| `ftreeFileMgrCell` | File management | no |
| `mailTreeCell` | Distributed messaging | no |
| `peerMemoryCell` | Natural language memory search | no |
| `fstreamTreeCell` | Adaptive media streaming | no |
| `btraderOrganCell` | Borg Shells exchange | no |
| `borgAgentCell`, `borgInferenceCell`, `chatOrganismCell` | AI agent and chat cells | no |

Ports and tree widths for all of them are in 08, because the base layer is the same.

## 4. The broadcast tree

Positions are numbered from 1 (the root), filled left to right, each node having up to
`maxChildren` children (04, section 1).

README: "New nodes fill positions left to right", "Failed nodes are replaced by the last
node (... at every level ...)", "Root is just whoever currently holds position 1 (...)"
[README.md:38-40]. The code agrees
with these three statements; 04 gives the exact procedures.

A broadcast is handed to the root and flows down: each node passes it to its children
(03, section 3). With width `m` a broadcast reaches `m^k` nodes at hop `k`.

Besides parent and children, every node knows its left and right neighbours in position
order, the root, and the last node. The last node keeps a copy of the root's routing
table so that it can take the root's place.

## 5. Roles

Roles are positions, not node types. Any node may hold any of them.

| Role | Extra duties | Source |
|------|--------------|--------|
| Root (position 1) | admit joiners, assign positions, coordinate repairs, look for larger trees and merge into them, count nodes; in `cronoTreeCell`, broadcast time | [peerTree.js:3118-3280] [peerTree.js:1188-1223] [peerTree.js:851-857] |
| Parent (any node with children) | ping children, hold a copy of each child's routing table, start the removal of a failed child | [peerTree.js:6146-6151] [peerTree.js:4370-4425] |
| Last node (highest position) | ping the root, hold a copy of the root's routing table, replace a failed node or the root | [peerTree.js:6153-6158] [peerTree.js:2591-2666] |
| Next parent | receive the next batch of joiners as children | [peerTree.js:3335-3404] |

## 6. What a conformant node does

In outline; the checklist is in 10.

1. Holds a secp256k1 key pair and derives its address (02).
2. Listens on its cell's `netPort` over HTTPS and serves `/netREQ`, `/netREPLY`,
   `/binShard` (03).
3. Stamps every outgoing node message and verifies every incoming core message (02).
4. At start, asks its contacts who the root is, joins the largest tree, or becomes root
   when it finds none (04).
5. Keeps its routing table current from join data, ping replies, and repair messages and
   broadcasts (04).
6. Pings its parent, children and neighbours, and when it is the parent of a node that
   stops answering, starts that node's replacement (04).
7. Forwards broadcasts to its children and delivers cell-level broadcasts to its cell
   logic (03).
8. Uses network time for every timestamp (05).
9. Implements its cell's requests and receptor (05 or 06).
