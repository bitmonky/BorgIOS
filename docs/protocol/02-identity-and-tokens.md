# 02. Identity, signatures and tokens

All references are to `nodeJS/src/` at commit `288a8db`.

## 1. Primitives

| Primitive | Definition | Source |
|-----------|------------|--------|
| Curve | secp256k1 | [peerTree.js:10-11] |
| Hash `H(s)` | SHA-256 of the UTF-8 bytes of string `s`, output as 64 lowercase hex characters | [peerTree.js:6453-6456] |
| Private key | 32-byte scalar, serialised as hex | [peerTree.js:5611-5613] |
| Public key | EC point, serialised as hex. The reference emits the uncompressed form (`04` + X + Y, 130 hex characters) | [peerTree.js:5612] |
| Signature | ECDSA `(r, s)`, DER encoded (`SEQUENCE { INTEGER r, INTEGER s }`), serialised as hex | [peerTree.js:6457-6460] |
| Address (MUID) | Bitcoin mainnet P2PKH address of the public key bytes: `Base58Check(0x00 || RIPEMD160(SHA256(pubkey_bytes)))` | [peerTree.js:5614-5615] |

Encodings: hex is used for keys, hashes and signatures; Base58Check only for addresses.
Base64 is **not** used on the wire (the string `'base64'` passed to the signing call in the
reference is an argument of the library, not an output encoding) [peerTree.js:6458-6459].

**ID-1** An address MUST be computed over the public key bytes exactly as transmitted
(the hex string decoded to bytes). A verifier MUST NOT re-encode the key (for example
compress it) before hashing. [peerTree.js:6486]

**ID-2** The message signed by ECDSA is the SHA-256 digest of a text string. The reference
passes the 64-character hex digest to its ECDSA library, which interprets a string as a
hexadecimal integer; the effect is that the 32-byte digest is signed as a big-endian
integer. An implementation MUST sign the 32 digest bytes, not the 64 ASCII characters.
[peerTree.js:6457-6460] The reference takes its signature scheme from the `elliptic` library
[peerTree.js:10]; the behaviour described here is that library's, and is to be confirmed by
test vectors, which are still needed (section 7).

**ID-3** Signatures MUST be DER encoded and hex serialised. [peerTree.js:6459]

**ID-4** A verifier MUST accept any valid `(r, s)`; the reference does not request low-S
normalisation when signing. [peerTree.js:6458]

**ID-5** Signing SHOULD be deterministic (RFC 6979 style nonce), so that the same key and
message always give the same signature bytes. The `delAuth` member of the shard delete
request (06, SH-33) is defined as the owner's signature over `hashID`, and relies on this.
[borgIOSptreeAPI.js:622] [shardTreeObj.js:1025] (the nonce algorithm is the library's: **not determined** from the repository)

## 2. Node identity

A node has one key pair per cell process, created at first start and persisted.
[peerTree.js:5588-5624]

| Item | Value |
|------|-------|
| `publicKey` | hex public key |
| `peerMUID` | address of `publicKey` |
| Node address | `"<ext>"` when the host has a public IPv4 address, otherwise `"<ext>=><int>"` where `<int>` is a private IPv4 address of the host [peerTree.js:7139-7163] |

Private ranges recognised by the reference are `10.0.0.0/8`, `192.168.0.0/16`,
`172.16.0.0/12`. [peerTree.js:7203-7212]

How a node learns its external address is an implementation matter (the reference queries
an external web service [peerTree.js:7165-7177]).

## 3. The message stamp (node to node)

Every node-to-node message is a JSON object. Before sending, a node adds these fields:

| Field | Type | Meaning | Source |
|-------|------|---------|--------|
| `signature` | hex string | see 3.1 | [peerTree.js:6601] |
| `msgTime` | integer ms | sender's network time when stamped | [peerTree.js:6600-6603] |
| `remPublicKey` | hex string | sender public key | [peerTree.js:6604] |
| `remMUID` | string | sender address | [peerTree.js:6605] |
| `ptreeId` | string (UUID) | identifier of the tree the sender believes it is in | [peerTree.js:6606] |
| `borgIOSkey` | string | network key, constant `"default"` | [peerTree.js:5166] [peerTree.js:6588] |
| `INTERNIP` | string or null | internal part of the sender's node address; requests only | [peerTree.js:6580] |
| `PNETCOREX` | `true` | present on core messages only | [peerTree.js:6589-6591] |

**ID-6** A sender MUST add `signature`, `msgTime`, `remPublicKey`, `remMUID`, `ptreeId`
and `borgIOSkey` to a message that does not already carry a `signature`.
[peerTree.js:6588] [peerTree.js:6599-6607] [peerTree.js:6649-6657]

**ID-7** A message that already carries a `signature` (a forwarded broadcast, or a queued
retry) MUST be sent with its `signature`, `msgTime`, `remPublicKey`, `remMUID` and `ptreeId`
unchanged. The reference sets `INTERNIP` and `borgIOSkey` on every send, signed or not (see
09, question 9). [peerTree.js:6580] [peerTree.js:6588] [peerTree.js:6599] [peerTree.js:6649]

### 3.1 Signature input

```
signed_text = sender_node_address + decimal(msgTime)
signature   = hex(DER(ECDSA_sign(node_private_key, SHA256(utf8(signed_text)))))
```

`sender_node_address` is the full node address, including `=><int>` when present.
`decimal(msgTime)` is the base-10 integer with no separator, sign or padding.
[peerTree.js:6457-6460]

### 3.2 Verification

A receiver reconstructs the signed text from the message:

```
rip = msg.remIp                       # see TR-9 in 03 for how remIp is set
if msg.INTERNIP is present and non-empty:
    rip = rip + "=>" + msg.INTERNIP
signed_text = rip + decimal(msg.msgTime)
```

**ID-8** A receiver MUST reject a core message when any of the following holds:
`remPublicKey` is absent or empty; `borgIOSkey` is absent or differs from the receiver's
network key; `signature` is absent or empty; `address(remPublicKey) != remMUID`;
the signature does not verify over `SHA256(signed_text)` with `remPublicKey`.
[peerTree.js:6462-6498]

**ID-9** A rejected core *request* is answered with the core reply
`{"response":"400"}`; a rejected core *reply* is dropped silently.
[peerTree.js:7087-7092] [peerTree.js:7072-7075]

**ID-10** Receivers SHOULD reject messages whose `msgTime` is outside an acceptable window.
README: "Replay protection — old messages are rejected" [README.md:70]. The window is a
parameter for the maintainer to specify (09).

**ID-11** Cell messages SHOULD be verified by the same rule as core messages (ID-8).
README: "One verification function. No exceptions." [README.md:74].

## 4. The BorgToken (client to receptor)

A client request to a receptor carries a `borgToken` object. [peerTree.js:5431-5445]

| Field | Type | Meaning |
|-------|------|---------|
| `reqId` | string (UUID) | unique per request |
| `reqTime` | integer ms | client time |
| `Address` | string | client address |
| `sesTok` | string | exactly `Address + "-" + reqTime + "-" + reqId` |
| `pubKey` | hex string | client public key |
| `sesSig` | hex string | DER ECDSA signature over `SHA256(utf8(sesTok))` |

**ID-12** A receptor MUST reject a request, in this order of checks, when:
`borgToken` is absent; `reqTime` is not a number; `reqTime < now - 175000` or
`reqTime > now + 173000` (ms); `pubKey` is absent; `sesSig` is absent or empty;
the pair `Address + ":" + reqId` has already been accepted by this node;
`address(pubKey) != Address`; `sesTok` differs from the string defined above;
the signature does not verify. [peerTree.js:5222-5305]

**ID-13** After a successful verification the receptor MUST record
`Address + ":" + reqId` for at least the validity window of ID-12, and consult that record
in the duplicate check of ID-12. The reference keeps the records in a table in memory that a
60-second timer prunes. [peerTree.js:5274-5278] [peerTree.js:5307-5320] [peerTree.js:5367-5394]

**ID-14** `now` in ID-12 is network time (see 05), not the raw hardware clock.
[peerTree.js:5259] [peerTree.js:45-61]

A node acting as a client of another cell builds the token with its node key; `Address`
is then the node's `peerMUID`. [peerTree.js:5431-5450]

## 5. Shard ownership signature

Shard operations use a third signed object (details in 06):

| Field | Meaning |
|-------|---------|
| `ownMUID` | owner address |
| `token` | the signed text (for shards: the shard pointer `hashID`) |
| `pubKey` | owner public key |
| `signature` | DER hex ECDSA signature over `SHA256(utf8(token))` |

**ID-15** A verifier MUST reject the object when `pubKey` is absent or empty, `signature`
is absent or empty, `address(pubKey) != ownMUID`, or the signature does not verify over
`SHA256(utf8(token))`. [shardTreeObj.js:901-919]

## 6. Worked example (pseudocode)

```
# Key generation
priv      = random scalar in [1, n-1] on secp256k1
pub_bytes = uncompressed_point(priv * G)            # 65 bytes, first byte 0x04
publicKey = hex(pub_bytes)                          # 130 hex chars
peerMUID  = base58check(0x00 || ripemd160(sha256(pub_bytes)))

# Stamping an outgoing node message
addr     = "203.0.113.7"                            # or "203.0.113.7=>192.168.1.20"
msgTime  = network_now_ms()                         # e.g. 1760000000000
text     = addr + str(msgTime)                      # "203.0.113.71760000000000"
digest   = sha256(utf8(text))                       # 32 bytes
(r, s)   = ecdsa_sign(priv, int_be(digest))
msg.signature    = hex(der(r, s))
msg.msgTime      = msgTime
msg.remPublicKey = publicKey
msg.remMUID      = peerMUID
msg.ptreeId      = my_tree_id
msg.borgIOSkey   = "default"
msg.INTERNIP     = internal_part(addr) or null      # requests only

# Verifying an incoming core message
require msg.remPublicKey and msg.signature
require msg.borgIOSkey == "default"
require base58check(0x00 || ripemd160(sha256(unhex(msg.remPublicKey)))) == msg.remMUID
rip  = msg.remIp
if msg.INTERNIP: rip = rip + "=>" + msg.INTERNIP
require ecdsa_verify(unhex(msg.remPublicKey),
                     int_be(sha256(utf8(rip + str(msg.msgTime)))),
                     der_decode(unhex(msg.signature)))

# Building a BorgToken
reqId   = uuid4()
reqTime = now_ms()
sesTok  = Address + "-" + str(reqTime) + "-" + reqId
sesSig  = hex(der(ecdsa_sign(priv, int_be(sha256(utf8(sesTok))))))
borgToken = { reqId, reqTime, Address, sesTok, pubKey: publicKey, sesSig }
```

The addresses in the example are documentation addresses, not test data.

## 7. Test vectors

**TO BE PRODUCED** by running the reference implementation. No vectors are given here
because none were generated; invented values would be worse than none. The vectors needed
are listed in [10-conformance.md](10-conformance.md), section 3.
