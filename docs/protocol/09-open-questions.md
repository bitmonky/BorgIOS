# 09. Open questions for the maintainer

These are places where the specification could not be completed from the code, or where
the README and the code say different things. They are questions, not findings. In each
case the specification currently follows the code. All references are to `nodeJS/src/` at
commit `288a8db`.

## A. Identity and encodings

1. **Digest form.** The signing call passes the 64-character hex digest to the ECDSA
   library [peerTree.js:6458]. The specification assumes the library signs the 32 digest
   bytes (ID-2). Is that the intended definition, so that it can be fixed in the protocol
   independently of the library?
2. **Deterministic signatures.** `delAuth` is defined as a signature over `hashID`
   [shardTreeObj.js:1025]. Should the protocol require RFC 6979 so that
   every implementation produces the same bytes (ID-5)?
3. **Public key form.** The reference emits uncompressed keys [peerTree.js:5612]. Should
   compressed keys be allowed? They give a different address for the same key.
4. **Field spelling.** Requests set both `borgIOSkey` and `borgOISkey`
   [peerTree.js:6588] [peerTree.js:6602]. Please confirm the intended name, and whether
   implementations need to send the other spelling.
5. **Network master identifier.** `getBorgMasterID()` returns a fixed address
   [peerTree.js:5216-5218]. What is it used for in the protocol?
6. **README token shape.** The README shows the token as `{ip, timestamp, signature}`
   [README.md:60-64]; the code uses the member names in 02. Should the README be read as
   illustrative?

## B. Node addresses and NAT

7. **Order.** README: `internalIP→externalIP` [README.md:149]. Code: `"<ext>=><int>"`
   [peerTree.js:7160]. Which is the intended form?
8. **Replies from a node with an internal address.** Requests carry `INTERNIP`
   [peerTree.js:6580]; replies do not set it [peerTree.js:6626-6659], while the signature
   of both covers the full node address [peerTree.js:6458]. How should a receiver verify a
   reply from such a node?
9. **Forwarded broadcasts.** When a node forwards a broadcast it overwrites `INTERNIP` with
   its own value [peerTree.js:6580] but keeps the originator's stamp
   [peerTree.js:6599]. Should a forwarder leave `INTERNIP` untouched?
10. **Several nodes behind one address.** README: "Only one node per network needs a port
    forwarded. All others route through it" [README.md:149]. No relay step was found in the
    code read; messages go to the external address on the cell port
    [peerTree.js:6581]. Where is the routing-through step defined?

## C. Transport

11. **Duplicate broadcasts.** A non-root originator sends to the root and to its own
    children [peerTree.js:2455-2458], so its subtree can receive a broadcast twice. The
    self-check on receipt reads `j.req.remIp` [peerTree.js:7127]. Should broadcasts carry
    an identifier for de-duplication, or is at-least-once delivery the contract?
12. **Cell-level broadcast flag.** `sendMsgCX` tests `appLevelBcast` on the outer message
    [peerTree.js:6553], but the flag is set on the inner one [peerTree.js:5946]. The effect
    is that all broadcasts are core messages. Is that intended?
13. **Retry limit.** The handler stops after `errCount >= 5` [peerTree.js:4353], but
    `errCount` is set to 0 on every send [peerTree.js:6737]. What is the intended maximum
    number of attempts?
14. **Status 451.** The receptor returns 451 when the reason equals `"Token expired"`
    [ptreeReceptorObj.js:108], but the reason text is longer [peerTree.js:5261], so 450 is
    always returned. Should 451 be part of the protocol?
15. **Token window.** The comment says 30 seconds; the code uses 175 s back and 173 s
    forward [peerTree.js:5258-5260]. Which values are normative?
16. **Malformed replies.** Two replies are built as text and are not valid JSON:
    the offline `sendNodeDataResult` [peerTree.js:3895] and the `invalid nodeNbr`
    `resultAddMeRight` [peerTree.js:4027]. What should they contain?
17. **Reply correlation.** `joinerSaysTreeSizeResult` sets `reqId` to the requester's
    address [peerTree.js:4135]; `lastNodeMoveToReply` has no `reqId`
    [peerTree.js:2944-2951] [peerTree.js:3015-3023]. Should both echo the request's `reqId`?
18. **Missing handlers.** `rootDropThisNode` [peerTree.js:4021-4024] and `TRANSFER_OK`
    (`doCloseStream`) [peerTree.js:3768-3771] call methods that are not defined in the
    files read. What should they do?
19. **Fallback portal.** When no receptor of a cell is reachable the client falls back to
    a fixed host [peerTree.js:333], and to `localhost:80` for an unknown cell
    [peerTree.js:306]. Is a fallback host part of the protocol?
20. **Monitor port.** The monitor console source (`networkWebConsole.js`) and three other
    required modules (`peerCrypt`, `mkyDatef`, `addslashes`) are not in the repository
    [shardTreeObj.js:8-21]. Can they be added, or the monitor protocol described?

## D. Membership and tree

21. **`joinReq` member.** The root reads `j.nodeIp` [peerTree.js:3786]; the joiner sends
    only `reqId` [peerTree.js:2248-2251]. Should the joiner send its address, or should the
    root use the sender address?
22. **`whoIsRoot?` double reply.** An unhealthy node sends `"deadnode"` and then also
    `"notready"` [peerTree.js:3924-3933]. Which is intended?
23. **Level member names.** The table uses `mylayer`/`nlayer` [peerTree.js:773-775]; the
    joiner writes `myLayer`/`nLayer` [peerTree.js:4100-4101]. Which spelling is on the wire?
24. **Losing every peer.** When all pings fail, the actions are commented out
    [peerTree.js:6261-6275] [peerTree.js:6171-6185]. README: "Smaller branch detects loss,
    resigns" [README.md:246]. What should an isolated non-root node do?
25. **Two generations of repair code.** `sendMoveRequestToLastNode`/`lastNodeMoveTo`
    [peerTree.js:2673-3030] and `procJoinQueOld` [peerTree.js:3530-3585] appear superseded
    by the `rootSays...`/`parentSays...` procedures. Can the older set be declared retired
    so that implementations need not accept those messages?
26. **Returning node.** `patchReturningNodeIn` [peerTree.js:3405-3496] refers to several
    names that are not defined in its scope. What is the intended behaviour when a node
    that is still listed as a child sends `joinReq` again?
27. **Restart.** Leaving the tree ends the process [peerTree.js:6303]; the code after that
    line describes an in-process rejoin. Which is the intended behaviour (MB-7)?
28. **First contact list.** How should a new node obtain its first contacts, in a way that
    does not depend on one host?
29. **README cell list.** `peerTreeNet` and `serviceMgrCell` are listed
    [README.md:92] [README.md:101] but have no start file here. Are they planned?

## E. Time

30. **Latency.** README: "Each hop logs propagation latency. Each leaf calculates its exact
    offset" [README.md:123]. The offset is `rootTime - local time` with no latency term
    [peerTree.js:930-932], and the per-link timings are not used
    [peerTree.js:4838-4906]. Is the compensation planned, and what is its formula?
31. **`rootGeneration`.** It starts at 1 and is never changed [peerTree.js:736]. When should
    a root increase it, and what should a node do on seeing a new generation?
32. **Availability test.** The condition in `getCronoTreeTime` contains a quoted
    expression and is therefore always true [peerTree.js:844]. When should a node answer
    `"unavailable"`?
33. **Time request path.** Cells post to `/netReq` [peerTree.js:890]; elsewhere the path is
    `/netREQ`. The generic receptor ignores the path. Should one spelling be fixed?
34. **Accountant start.** The import inside the block declares a new name
    [peerTree.js:19-25], so the outer variable stays null and the accountant is not
    created [peerTree.js:5162]. Is that intended at this commit?

## F. Shards

35. **`hashID` definition.** Three formulas exist: `H(hash + "-" + muid)`
    [borgIOSmemoryMgr.js:592], `H(hash + muid + now)` [borgIOSptreeAPI.js:375], and the
    PHP gateway's `hash('sha256', hash . muid . time())`
    [borgApache/peerReceptorAccess.php:296]. Which is normative, or is `hashID` any
    owner-chosen unique string?
36. **Storage name.** Bytes are written under `<hash>` [shardTreeObj.js:2061], looked up
    under `<ownerId>-<hash>` when an owner id is present [shardTreeObj.js:1079-1081], and
    removed under `<hashID>` [shardTreeObj.js:1291] [shardTreeObj.js:1656]. At the
    interface level: is delete meant to remove the bytes when the last record goes?
37. **Store reply member.** A fresh store replies with `shardStorHash`
    [shardTreeObj.js:2112]; the already-stored and repair paths reply with `shardId`
    [shardTreeObj.js:2089] [shardTreeObj.js:2021]; the requester matches only
    `shardStorHash` [shardTreeObj.js:1823]. Should all three use the same member?
38. **Prune reply.** The pruner expects `response: "deleteShardResult"`
    [shardTreeObj.js:1599]; the holder replies with `req: "shardDeleteResult"` and reads
    `j.reqID` [shardTreeObj.js:1616-1620]; the pruner then treats `"OK"` as failure
    [shardTreeObj.js:1607-1610]. What are the intended names and meaning?
39. **Node list completion.** The collector returns when the reply *after* the last
    wanted one arrives, or at the 7 s timeout [shardTreeObj.js:1394-1402]. Should it
    return as soon as it has `nodes` addresses?
40. **Stopping proof work.** `stopNodeGenIP` leads to `doStop(remIp)` without the request
    identifier, which the job table is keyed by [shardTreeObj.js:1181-1183]
    [peerTree.js:5034-5045]. Should the stop message carry `reqId`?
41. **`encrypt`.** Where should the key come from: the owner's seed (README: "Restores
    keypair and data encryption cypher" [README.md:167-168]) or the receptor node
    (code [shardTreeObj.js:551-554])? Should `hash` describe the bytes before or after the
    transform? Which cipher and parameters should the specification name?
42. **`shardOK` with no copies.** The receptor answers `shardOK` when all selected nodes
    responded, even with `nStored: 0` [shardTreeObj.js:585-595]. Is that intended?
43. **`expires`.** It is accepted and carried but stored as null
    [shardTreeObj.js:1889]. What are its unit and effect?
44. **Confirmation count.** README: "Each retrieval response includes a confirmation
    count" [README.md:115]. The response to the client is the raw bytes only
    [shardTreeObj.js:443-450]. Should the count be returned, and how?
45. **Stream completion.** No message tells the sender that a stream completed
    [DStreamMgrObj.js:430-469]. When should a sender release a stream?
46. **JSON `storeShard`.** The JSON form of store [shardTreeObj.js:301-307] needs
    `token`, `opKey` and `signature`, which the node client does not send
    [borgIOSptreeAPI.js:371-385]. Is the JSON form retired in favour of `/storeShard/`?
47. **Shard size.** README: "Data is split into fixed-size chunks" [README.md:111]. What
    is the fixed size, and should a storage node enforce a maximum?
48. **Chunk hash verification.** The sender announces `shardHashes` and the receiver
    requests each chunk by its entry [DStreamMgrObj.js:554]. How is the chunk hash expected
    to be verified by the receiver, and against which value (README: "Each shard validated by SHA-256 before
    write" [README.md:134])?
