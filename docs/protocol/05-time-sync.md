# 05. Network time

All references are to `nodeJS/src/` at commit `288a8db`.

## 1. Model

Every node keeps a signed offset in milliseconds, here called `correction`.
*Network time* is `hardware_clock_ms + correction`. All protocol timestamps (`msgTime`,
`reqTime`, token window checks) use network time. [peerTree.js:39-61]

Time is distributed by a dedicated cell, `cronoTreeCell`, which runs its own PeerTree
(see 08 for its ports). Other cells on the same host read time from the local
`cronoTreeCell` receptor. [peerTree.js:795-801] [cronoTreeCell.js:30-36]

```mermaid
sequenceDiagram
    participant R as cronoTree root
    participant N as cronoTree node
    participant C as other cell on N's host
    loop every 90 s
        R->>N: bcast checkSystemClock {rootTime, rootGeneration}
        Note over N: store lastRootTime
    end
    loop every 90 s (own timer)
        Note over N: correction = lastRootTime - hardware_now
    end
    loop every 90 s
        C->>N: POST https://localhost:13397 {msg:{req:"sendCronoTime"}}
        N-->>C: {cronoTreeSystemClock:{rootTime, rootGeneration}}
        Note over C: correction = rootTime - hardware_now
    end
```

## 2. Rules for `cronoTreeCell` nodes

**TS-1** The root broadcasts, every 90 000 ms, the core broadcast
`{"checkSystemClock": {"rootTime": <its network time, ms>, "rootGeneration": <int>}}`.
[peerTree.js:851-857] [peerTree.js:793-797]

**TS-2** A node receiving `checkSystemClock` stores `rootTime` and `rootGeneration`.
It does not apply them at once. [peerTree.js:4253-4257]

**TS-3** Every 90 000 ms a non-root `online` node that has stored a root time sets
`correction = stored rootTime - hardware_clock_ms`. No allowance for propagation delay or
for the time since the value was stored is made in the reference.
[peerTree.js:858-865] [peerTree.js:927-932]

**TS-4** `rootGeneration` is carried and the highest value seen is remembered. The
reference always sends `1`. Its intended use is **not determined**.
[peerTree.js:735-736] [peerTree.js:934-938]

The reference additionally tries to adjust the host's operating-system clock when the
offset is positive and at least 20 ms. That is a property of the Node.js deployment, not
of the wire protocol, and an implementation MAY omit it. [peerTree.js:940-994]

A `cronoTreeCell` node also records per-link round-trip times from ping replies. These
values are not used in the offset calculation at this commit. [peerTree.js:6126-6128] [peerTree.js:4838-4906]

## 3. Time service for other cells

**TS-5** A `cronoTreeCell` receptor answers the request
`{"msg": {"req": "sendCronoTime"}}` with status `200` and
`{"cronoTreeSystemClock": {"rootTime": <network time, ms>, "rootGeneration": <int>}}`,
or with `{"cronoTreeSystemClock": {"rootTime": "unavailable", ...}}` when it cannot serve
time. No `borgToken` is required on this receptor. [cronoTreeObj.js:11-37] [peerTree.js:842-850] [ptreeReceptorObj.js:95-98]

**TS-6** A node of any other cell, every 90 000 ms, sends that request to
`https://localhost:13397` with a 3500 ms timeout and, when `rootTime` is a number, sets
`correction = rootTime - hardware_clock_ms`. On any failure it keeps its previous
correction. [peerTree.js:868-926]

**TS-7** A node that has never obtained network time uses `correction = 0`.
[peerTree.js:42]

## 4. Other `cronoTreeCell` messages

The cell broadcasts a greeting `{"to":"cronoAgents","token":"hello"}` every 15 s and
supports the node-selection exchange described in 06, section 4, with audience
`"cronoAgents"`. [cronoTreeObj.js:151-161] [cronoTreeObj.js:176-211]

The receptor also names a request `echo`, for which no handler body exists.
[cronoTreeObj.js:16-17]
