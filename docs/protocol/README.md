# BorgIOS Protocol Specification (draft)

**Status:** draft, derived from the reference implementation at commit
`288a8dbe57823e2b42e043240b73588d3518b55a` (branch `main`), to be corrected by the maintainer.
Nothing here is authoritative until the maintainer confirms it.

## Purpose

BorgIOS is implemented today as a set of Node.js programs. This directory describes the
*wire protocol* those programs speak, separately from the code, so that a compatible node
could be written in any language and on any platform.

The goal is to separate the idea from the implementation: what must be true on the wire
is written down as rules; how the Node.js code achieves it is left out.

## Scope

In scope:

- The PeerTree base layer: identity, message stamping, HTTPS transport, joining, the
  broadcast tree, heartbeat, failure repair (`peerTree.js`).
- Network time (`cronoTreeCell`).
- Shard storage (`shardTreeCell`) and the binary stream transfer it uses (`DStreamMgrObj.js`).
- The receptor (client-facing) envelope and access token.

Out of scope (not specified here): the ledger and exchange, mail, file manager, memory
search, media streaming, AI agent cells, the PHP gateway, installers, the node manager
service, and the monitoring console (its source is not in this repository).

## Documents

| File | Content |
|------|---------|
| [01-overview-and-roles.md](01-overview-and-roles.md) | Cells, the network model, tree positions, what a node does |
| [02-identity-and-tokens.md](02-identity-and-tokens.md) | Keys, addresses, signatures, the message stamp, the access token |
| [03-transport-and-messages.md](03-transport-and-messages.md) | Endpoints, envelopes, message catalogue, status codes, retries |
| [04-membership-and-tree.md](04-membership-and-tree.md) | Discovery, join, heartbeat, tree maintenance and repair |
| [05-time-sync.md](05-time-sync.md) | Network time |
| [06-shards.md](06-shards.md) | Shard store, fetch, locate, delete, audit, replicate |
| [07-ledger-and-payments.md](07-ledger-and-payments.md) | Stub: out of scope |
| [08-constants-and-ports.md](08-constants-and-ports.md) | Every protocol constant and port |
| [09-open-questions.md](09-open-questions.md) | Ambiguities and README/code differences, as questions |
| [10-conformance.md](10-conformance.md) | Minimal conformant node, checklist, test plan |

## Conventions

- **MUST**, **MUST NOT**, **SHOULD**, **MAY** are used as in RFC 2119.
  - **MUST** is used where the reference implementation depends on the behaviour to interoperate.
  - **SHOULD** is used for recommendations that follow the project README's stated intent;
    the README sentence is cited, and the maintainer is asked to confirm each one.
- Every normative rule has an identifier (for example **TR-4**) and a source reference of the
  form `[file:line]`. File names are relative to `nodeJS/src/` unless a path is given.
  Line numbers refer to the commit named above. References of the form `README.md:N` mean
  the README at the root of the repository, not `nodeJS/src/README.md`.
- "The reference" means the Node.js implementation at that commit.
- Where the code and the README disagree, the code's behaviour is specified and the
  difference is listed in [09-open-questions.md](09-open-questions.md).
- Where something could not be determined from the code, the text says
  **Not determined** instead of guessing.
- All JSON is UTF-8. Times are integer milliseconds since the Unix epoch unless stated.
- Hex strings are lowercase. Field names are case-sensitive and are spelled exactly as in
  the reference, including unusual spellings (`nCopys`, `joinWaitOK?`, `reJoinQued`).

## Terminology

| Term | Meaning |
|------|---------|
| Cell | One process type with its own independent PeerTree network (for example `shardTreeCell`). |
| Node | One running instance of a cell on one host. |
| netPort | The cell's node-to-node HTTPS port. |
| recpPort (receptor) | The cell's client-facing HTTPS port. |
| monPort | The cell's monitoring port. Not specified here. |
| MUID | A node or user address derived from a public key (see 02). |
| Node address | The string a node is known by: `"<externalIPv4>"` or `"<externalIPv4>=><internalIPv4>"`. |
| rtab | A node's routing table object (see 04). |
| Root | The node holding position 1 of a cell's tree. |
| Last node | The node holding the highest position number. |
| Stamp | The identity fields added to every node-to-node message (see 02). |
| BorgToken | The signed access token a client sends to a receptor (see 02). |
| Shard | An opaque block of bytes identified by the SHA-256 of its content. |
| Core message | A node-to-node message handled by the PeerTree base layer (flag `PNETCOREX`). |
| Cell message | A node-to-node message handled by the cell's own logic (no `PNETCOREX` flag). |

## How to read this specification

Start with 01 for the model, then 02 and 03, which every implementation needs.
04 is required for any node that joins a tree. 05 and 06 are per-cell.
08 is the single place for numbers; other documents repeat a value only where it helps reading.

## Status and corrections welcome

This specification was derived by reading the reference implementation at the commit cited
above. It has not yet been reviewed by the maintainer. Corrections and clarifications are
invited, and the questions in [09-open-questions.md](09-open-questions.md) are the best
place to start.

## Licence

The reference implementation is licensed under GPL-3.0. This specification is offered to the
project under the licence of this repository.
