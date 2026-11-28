# 07. Ledger and payments (stub)

**Status: out of scope for this version of the specification.**

The ledger cell (`peerPaysCell`), the exchange (`btraderOrganCell`) and the accounting
pipeline (`sFarmAccountant.js`, `mySQLTemplates/ACCOUNTING.md`) were not read in enough
depth to specify, and the core network described in 01 to 06 does not call them.

Evidence that the core does not depend on the ledger cell: the base layer
(`nodeJS/src/peerTree.js`) imports only the binary stream manager, the local database
helper and, optionally, the accountant; it sends no request to `peerPaysCell`.
[peerTree.js:5-26]

The base layer touches the accounting side at three points only. They are noted here so
that an implementer knows they exist; none of them changes what is sent on the wire.

| Touchpoint | What the base layer does | Source |
|------------|--------------------------|--------|
| Admission list | A root looks up a joiner's address in a local list before admitting it (MB-16). The list lives in the local accounting database. | [peerTree.js:3739-3759] |
| Access log | Each accepted BorgToken is written to a local log, which the accounting pipeline later reads. | [peerTree.js:5307-5334] [peerTree.js:5338-5366] |
| Accountant | A `cronoTreeCell` process may start a local accountant component. | [peerTree.js:17-25] [peerTree.js:5203-5207] |

A second implementation that does not take part in billing can provide the admission list
by any local means and may omit the access log's accounting columns, while still keeping
the record required by ID-13.

A later version of this specification should cover: the transaction format and its
signature, balance and ordering rules, the ledger cell's receptor requests, and the
invoice package format described in `mySQLTemplates/ACCOUNTING.md`.
