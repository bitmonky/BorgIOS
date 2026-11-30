# 10. Conformance

Rule identifiers refer to documents 01 to 06. Source references for each rule are given
where the rule is defined; this document adds none of its own except where marked.

## 1. Conformance levels

| Level | What it can do | Required rules |
|-------|----------------|----------------|
| **L0 Client** | call a receptor | ID-1 to ID-5, the token of 02 section 4, TR-1, TR-2, TR-29 |
| **L1 Leaf node** | join a tree, stay in it, receive and forward broadcasts, be replaced when it fails | L0 plus ID-6 to ID-9, TR-3 to TR-27, OV-1 to OV-3, MB-1 to MB-5, MB-7 to MB-15, MB-18, MB-21 to MB-27, MB-20a, MB-36 to MB-40, TS-6, TS-7 |
| **L2 Full node** | hold any position: parent, last node, root | L1 plus MB-6, MB-16, MB-17, MB-19, MB-20, MB-28 to MB-35, MB-41 to MB-43 |
| **L3 Cell** | L2 plus one cell's logic and receptor | time: TS-1 to TS-5; shards: SH-1 to SH-33, ID-12 to ID-15, TR-28 to TR-32 |

A node cannot choose its position: a joiner can become a parent as soon as later nodes
join, and the last node can become root. An L1 node is therefore only safe in a tree
where it is known to stay a childless non-last node, which the protocol does not
guarantee. **L2 is the minimum for a node that joins a real network.** L1 is useful as a
development milestone.

## 2. Minimal conformant node: checklist

Identity and stamp
- [ ] Generates and persists a secp256k1 key pair; derives the address by ID-1.
- [ ] Signs the 32-byte SHA-256 digest; DER, hex (ID-2, ID-3).
- [ ] Builds its node address, with `=><int>` when it has no public address.
- [ ] Stamps every unsigned outgoing message (ID-6); never re-stamps a signed one (ID-7).
- [ ] Verifies every incoming core message (ID-8) and answers failures as in ID-9.

Transport
- [ ] HTTPS server on the cell `netPort` with `/netREQ`, `/netREPLY`, `/binShard` (TR-3).
- [ ] `{"msg":{...}}` envelope in both directions (TR-5); `{"netPOST":"OK"}` on success (TR-6).
- [ ] Sets `remIp` from the connection when absent (TR-9); ignores unknown members (TR-10).
- [ ] State gating with 522, 523, 552 (TR-11, TR-12); 413, 520, 521, 550, 551 as specified.
- [ ] Request/reply correlation by (`reqId`, `response`) and by keyed members (TR-7, TR-8).
- [ ] Timeouts and retry rules (TR-15 to TR-22).

Tree
- [ ] Position arithmetic (MB-1 to MB-4) with the cell's `maxChildren`.
- [ ] Routing table with every member of 04 section 1.1; sends it in ping replies.
- [ ] Contact list (MB-8); discovery and choice of root (MB-10 to MB-13).
- [ ] Join exchange as joiner (MB-14, MB-15, MB-18, MB-21) and as root (MB-16, MB-17, MB-19).
- [ ] Accepts a child batch (MB-20a) and a chain extension (`rootSaysAddChain`).
- [ ] Heartbeat to parent, children, neighbours, and root when last (MB-23); answers pings (MB-25).
- [ ] Failure classification (MB-20) and parent-only removal (MB-28).
- [ ] All three repair paths (04 sections 5.1 to 5.3) and the moving-node procedure (MB-36, MB-37).
- [ ] Applies `lnodeNewLastNode`, `rootTabUpdate`, `rootDeath` (MB-38 to MB-40).
- [ ] As root: periodic search for a larger tree and migration (MB-41); node count (MB-42).
- [ ] As last node: keeps the root's table (MB-6).

Broadcast
- [ ] Originates to root and own children (TR-24); forwards unchanged to children (TR-25).
- [ ] Tolerates duplicates (TR-26); routes past an unreachable child (TR-19).

Time
- [ ] Uses network time for all timestamps; obtains it by TS-6, or by TS-1 to TS-3 in the time cell.

## 3. Test vectors: plan

**No test vectors exist yet.** They are to be produced by running the reference
implementation in an isolated environment, with fixed inputs, and recording inputs and
outputs. Each vector is a JSON file with `inputs`, `expected`, and the reference commit.

| Id | Subject | Fixed inputs | Recorded outputs | Rule |
|----|---------|--------------|------------------|------|
| V-01 | Address | private key | public key hex, address | ID-1 |
| V-02 | Hash | text strings, including non-ASCII | `H(s)` | 02 section 1 |
| V-03 | Signature | private key, text | digest, DER hex signature | ID-2, ID-3, ID-5 |
| V-04 | Signature verification | public key, text, good and bad signatures, high-S and low-S forms | accept or reject | ID-4, ID-8 |
| V-05 | Message stamp, public address | key, address, `msgTime`, message | stamped message | ID-6, 02 section 3.1 |
| V-06 | Message stamp, `=>` address | as V-05 with an internal part | stamped message, verification input | 02 section 3.2 |
| V-07 | BorgToken | key, `reqId`, `reqTime` | token object | 02 section 4 |
| V-08 | BorgToken rejection | tokens failing each check of ID-12 in turn, and edge times at both window limits | result and reason | ID-12 |
| V-09 | Ownership object | key, `hashID` | `hashSig`; accept or reject | ID-15, SH-2 |
| V-10 | Position arithmetic | `m` in {1, 2, 3, 25}, `n` in 1..200 | parent, level, open slots | MB-1, MB-2, MB-4 |
| V-11 | Join batch | `m`, `lnode`, queue of k addresses | every `BATCH_OK` and the `rootSaysDoPBatch` | MB-17, MB-18 |
| V-12 | Proof of work | `wIP`, `work`, `nonce` | `hash`; `sig.token` text; accept or reject | SH-12 to SH-14 |
| V-13 | Stream descriptor | byte strings of 0, 1, 262 143, 262 144, 262 145 and 600 000 bytes | `streamId`, `shardHashes`, `count`, `totalSize` | SH-21 |
| V-14 | Chunk acceptance | descriptor, chunks with wrong size, wrong hash, unexpected index | accept or reject | SH-24 |
| V-15 | Health classification | sequences of send results with times | failing or not | MB-20 |
| V-16 | Envelope errors | invalid JSON, missing `msg`, oversize, wrong `ptreeId` in each node state | status code | TR-11 to TR-14 |

V-03 depends on question A.2 of 09: if signatures are not deterministic, the vector can
only fix the verification side.

## 4. Interoperability tests with the reference implementation

To be run on an isolated network of reference nodes plus the implementation under test
(IUT). The reference needs a local database for its admission list and logs; the test
harness provides it. Tests are listed in dependency order.

| Id | Scenario | Pass condition |
|----|----------|----------------|
| I-01 | IUT sends `whoIsRoot?` to a reference root | object reply received and parsed |
| I-02 | IUT joins a 1-node reference tree | IUT `online` at position 2; reference root lists it as child |
| I-03 | Reference node joins a tree whose root is the IUT | reference node `online`; IUT `lnode` = 2 |
| I-04 | Mixed tree of `m + 2` nodes, IUT as an inner parent | all nodes agree on `lnode`, `lastNode`, `rootNodeIp` |
| I-05 | Broadcast from every position | every node delivers it at least once |
| I-06 | Heartbeat for 10 minutes | no node leaves; child table copies stay current |
| I-07 | Stop a leaf whose parent is the IUT | last node takes the position; tree consistent |
| I-08 | Stop a leaf whose parent is the reference root, IUT is last node | IUT moves to the position |
| I-09 | Stop the root while the IUT is last node | IUT becomes root; others follow |
| I-10 | Stop the root while a reference node is last node | IUT follows the new root |
| I-11 | Two separate trees are made aware of each other | the smaller tree's nodes migrate to the larger |
| I-12 | Join burst of `3m` nodes, mixed | every node gets a distinct position; chain is complete |
| I-13 | Time: IUT as a non-time cell reads time from a reference time node | IUT network time within one pulse of the reference |
| I-14 | Time: IUT as time-cell node in a reference time tree | IUT stores and applies root time |
| I-15 | Shard store through a reference receptor with IUT storage nodes | `nStored` as requested; IUT holds valid records |
| I-16 | Shard store through an IUT receptor with reference storage nodes | reference nodes hold valid records |
| I-17 | Fetch through each kind of receptor of a shard held by the other kind | bytes equal the original |
| I-18 | Audit after removing one copy | a new copy appears on another node |
| I-19 | Owner delete | all holders remove the record |
| I-20 | Binary stream of a multi-chunk object in both directions | receiver's bytes hash to `streamId` |

A tree is "consistent" when a walk of the chain from the root visits `lnode` nodes, the
last one is `lastNode`, every node's parent pointer matches MB-1, and the last node's copy
of the root table equals the root's table apart from time members (the check the reference
itself performs [peerTree.js:1049-1076]).

## 5. Before a second implementation is attempted

The open questions in 09 that block interoperability, in order of importance:
A.1 and A.2 (signature definition), B.8 and B.9 (nodes with internal addresses),
C.17 (reply correlation), D.21 and D.25 (join member, retired messages),
F.35, F.37 and F.41 (shard pointer, store reply, `encrypt`).
