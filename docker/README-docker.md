# BorgIOS in Docker

Run a BorgIOS node in containers, with its own database, without installing anything on your
machine except Docker. Nothing is exposed to your network. Licence: GPL-3.0, like the rest of the
repository.

BorgIOS is alpha software. Use throwaway keys and no real funds.

## Quick start: one node on your own machine

**You need** Docker with Compose v2 (Docker Desktop on Windows or macOS, Docker Engine on Linux)
and about 5 GB of free disk space.

**Do this**, from the `docker/` folder of this repository:

```
docker compose up -d
docker compose ps
docker compose logs -f node1
```

The first start builds the images, so give it a few minutes. After that it takes about a minute.

**Is it running?** `docker compose ps` should show `db` and `node1` as `healthy`. In the node log
you should see `PtreeReceptor running on port 13397`. To ask the node for the network time:

```
docker compose exec node1 node /opt/borgios/bin/probe.js
```

It prints `http status: 200` and a time close to your clock.

**Stop it** (keeps the node's keys and database):

```
docker compose down
```

**Start over from scratch** (deletes keys, database and generated passwords):

```
docker compose down -v
```

That one node is a lone test network. It cannot reach the internet and nothing outside can reach it.

## What you can run

| Profile | Command | What starts |
|---|---|---|
| default | `docker compose up -d` | `db` and `node1`, a single time-cell node |
| `testnet` | `docker compose --profile testnet up -d` | adds `node2` and `node3`; the three nodes form one tree |
| `shardnet` | `docker compose --profile shardnet up -d` | a separate 3-node network of storage-cell nodes (`shard1` to `shard3`, each with its own database) |
| `wg` | `docker compose --profile wg up -d wg-gw db-wg node-wg` | one node that joins an existing network through a WireGuard tunnel (see below) |

The first three run on a private network that has no route out. Stop a profile with the same
`--profile` flag plus `down`.

### The test network

```
docker compose --profile testnet up -d
docker compose logs node1 | grep watchEndPoints
docker compose exec node2 node /opt/borgios/bin/probe.js 198.51.100.13
```

About 15 seconds after start, the `watchEndPoints` line lists the peers that answered. The number
after the first one (`lnode`) is the tree size and reaches 3 when all nodes are in.

### The storage test network

```
docker compose --profile shardnet up -d
docker compose exec shard2 node /opt/borgios/bin/shardclient.js test 198.51.100.22 198.51.100.23 100000
```

`shardclient.js` stores a 100 KB test shard through one node and reads it back from another. It
prints `shardOK` for the store and `identical=true` for the fetch. Shards are kept in one volume
per node. The size of that volume is capped (`BORG_STORE_CAP_GB`, default 5): at the cap the node
stops and its healthcheck turns unhealthy.

### Joining an existing network: the `wg` profile

For a node behind a home connection that wants to join a real network. It needs a small relay with
a static public address and a WireGuard tunnel to it. The steps, the settings and the checks are in
[AGENT-SETUP.md](AGENT-SETUP.md). In short:

* `wg-gw` holds the tunnel and a firewall that only lets WireGuard traffic out.
* `node-wg` shares the gateway's network, so everything it sends goes through the tunnel.
* `db-wg` is its database, on an internal network.
* The node will not start without a node list (`BORG_NODE_LIST_URL`) and without
  `BORG_I_UNDERSTAND_NO_REAL_FUNDS=yes`. It never runs as a lone root.
* If you restart or recreate `wg-gw`, recreate `node-wg` too:
  `docker compose --profile wg up -d --force-recreate wg-gw node-wg`.
* Optional second cell: `node-wg-time` runs the time cell (`cronoTreeCell`) behind the same gateway, with the same
  database and migration step, so the node is a member of the time network as well as the storage network. It has its
  own profile (`wg-time`), its own keys volume (its own node identity) and its own node list, and does not start
  unless `BORG_TIME_NODE_LIST_URL` is set. In `docker/.env` set `BORG_CELLS=shardTreeCell,cronoTreeCell` (the
  gateway then also admits port 13396) and `BORG_TIME_NODE_LIST_URL`, then
  `docker compose --profile wg --profile wg-time up -d wg-gw db-wg node-wg node-wg-time`. A root accepts a join
  only from a whitelisted address, so the maintainer needs to whitelist your address for the time cell as well.
  If you also run the storage cell, both cells forward the database through the same `127.0.0.1:3306`: the second
  process finds the port taken, shares it and takes over if the first stops. If you restart or recreate `wg-gw`,
  recreate `node-wg-time` too.

## Ports and what is published

Nothing is published on your machine. There are no `ports:` and no bind mounts; state lives in named
Docker volumes. Inside the project network:

| Port | Use |
|---|---|
| 13396 | time cell, node to node |
| 13397 | time cell receptor (also used by the node itself for network time) |
| 13350 | storage cell, node to node |
| 13355 | storage cell receptor |
| 3306 | MariaDB. Inside each node container a small forwarder listens on `127.0.0.1:3306`, because the code always connects to that address |

The monitor consoles (ports 13398 and 13340) are served by the repository's own `nodeJS/src/networkWebConsole.js`,
which the image copies like the other upstream files. The console has no authentication of its own. The compose
file does not publish the monitor ports, and the connection guard (see "Security model") drops every address that is
not loopback, the node itself, a listed peer or an address you add with `BORG_ALLOW_EXTRA`.

To look inside, use `docker compose exec`. For the monitor console, from inside the node (loopback is always allowed):

```
docker compose exec node1 node /opt/borgios/bin/console.js
docker compose exec node1 node /opt/borgios/bin/console.js 127.0.0.1 getNodeList
```

The helper offers only these two read-only questions. Publishing a monitor port is not offered: the node networks are
`internal` (Docker cannot publish from them) and the `wg` firewall admits only the peer port.

## Configuration

Defaults work. To change anything, copy `.env.example` to `.env` (git-ignored) and edit it.

| Name | Default | Meaning |
|---|---|---|
| `NODE_IMAGE`, `MARIADB_IMAGE` | pinned tags | Base images. Use `tag@sha256:<digest>` to pin by digest |
| `BORGIOS_REV` | `unknown` | Commit recorded in the image label |
| `BORG_FAKE_PING` | `1` | Test networks only. See "The `ping` shim" |
| `BORG_TEST_SKEW_MS_NODE3` | `0` | Test only: skews node3's clock by this many milliseconds |
| `BORG_STORE_CAP_GB` | `5` | Storage-cell size cap in GB |
| `BORG_CELL`, `BORG_PORT` | storage cell, 13350 | `wg` only: which cell to run and its fixed port (`cronoTreeCell` 13396, `shardTreeCell` 13350) |
| `BORG_CELLS` | empty | `wg` gateway only: several cells behind one gateway, for example `shardTreeCell,cronoTreeCell`. Opens each cell's peer port (and, with `BORG_MONITOR_IPS`, its console port). Empty means the single cell of `BORG_CELL` and `BORG_PORT`. An unknown name stops the gateway |
| `BORG_NODE_LIST_URL` | empty | `wg` only: https URL of the node list. Empty means the node will not start |
| `BORG_TIME_NODE_LIST_URL` | empty | `wg-time` profile only: https URL of the time cell's node list. Empty means `node-wg-time` will not start |
| `BORG_I_UNDERSTAND_NO_REAL_FUNDS` | empty | `wg` only: must be `yes` |
| `BORG_RETRY_S`, `BORG_JOIN_GRACE_S` | 60, 90 | `wg` only: seconds between join attempts (minimum 30), and how long a node may stay alone |
| `BORG_TRACE_PEERS` | `0` | Logs each peer request with its source address |
| `BORG_ALLOW_EXTRA` | empty | Extra addresses (comma or space separated) allowed to reach the receptor and console ports, for example the host that runs your monitor |
| `BORG_MONITOR_IPS` | empty | `wg` profile: addresses that may reach the console port only (see "Letting a monitor reach the console") |
| `BORG_RECEPTOR_PUBLIC` | empty | `1` leaves the receptor port open to any address. The console guard cannot be switched off |
| `WG_KEY_FILE`, `WG_ENDPOINT`, `WG_SERVER_PUBKEY`, `WG_ADDRESS`, `WG_MTU` | none | `wg` only: see AGENT-SETUP.md |

Database passwords are not settings. They are generated on first start into the `borg_secrets`
volume.

A node list is a JSON array of objects with an `ip` field. The node accepts at most 49 public IPv4
entries in under 64 KB and drops everything else. `node /opt/borgios/bin/nodelist.js --validate < list.net`
checks a saved list offline.

## How it differs from the installers

| Installer | Docker setup |
|---|---|
| Runs as root, installs packages, changes ssh, firewall (`ufw`), hostname, timezone and `systemctl` | Nothing is changed on the host. No root, no ssh changes, no firewall edits |
| Downloads code from several places at install time | Code is copied from your checkout when the image is built. Node and MariaDB come from pinned base images; npm packages are pinned by a lockfile and installed without install scripts |
| MariaDB installed on the host | MariaDB in its own container on an internal network. The schema is loaded only into an empty volume and never dropped |
| Password plaintext next to the code | Random passwords in a volume. `shellfarmerdbconf` is written to memory (tmpfs) at start, mode 0400 |
| `openssl` certificate | `bin/prepare.js` creates a self-signed certificate (10 years, CN = node name) once and reuses it |
| Node list downloaded | `testnet`: written from `BORG_BOOTSTRAP_IPS`, test addresses only. `wg`: fetched from `BORG_NODE_LIST_URL` and validated |
| `pm2` | Plain `node`, restarted by Docker on failure |
| `chronyc` and `date -s` | Not installed. See "The clock" |
| `sFarmAccountant.js` fetched | Not included. `peerTree.js` loads it in a `try/catch` and drops the result, so it is not used |
| Schema file loaded as is | `shellFarmer.sql` has a `;` only after its last statement, so an init script adds the missing ones. The columns of `borg_replay_log` that the shard receptor writes come from upstream's `shellAccounting.sql`, applied by the migration step on every start (see "Updating a node") |

Two small corrections keep upstream files unedited in your checkout: the image applies a one-line build-time fix to a
typo in `shardTreeObj.js` (`docker/patches/`), and `bin/preload.js` ignores a repeated `end()` on an HTTP response
that the console file makes for `req=hello`. Each is to be removed once upstream fixes it.

## The clock

`peerTree.js` tries to correct the operating-system clock with `chronyc makestep` and `date -s`. A
container must not change the host's clock, and these commands fail harmlessly: `chronyc` is not
installed and `date -s` is not permitted. The code stores its correction in a software offset first
(`peerTCorrection`), and every `Date.now()` in the process uses it. So the node keeps correct network
time without touching the system clock.

For that reason no `date` or `chronyc` stand-in is installed. A stand-in that succeeded would make the code
subtract the step from its offset and cancel the correction.

To watch it work, set `BORG_TEST_SKEW_MS_NODE3=-600000` in `.env` and recreate node3
(`docker compose --profile testnet up -d --force-recreate node3`). Its raw clock starts ten minutes
behind. After a few minutes `probe.js` on node3 should show a time close to node1's.

### The `ping` shim

The code asks "is the internet up" with `ping -c 1 8.8.8.8`, and exits when a peer goes quiet and the
answer is no. On the test networks that ping can never succeed, so `bin/entrypoint.sh` puts a shim
first on `PATH`. It answers only that exact command, sends nothing, and says it is a shim. Set
`BORG_FAKE_PING=0` to turn it off; then a node exits when it loses a peer and Docker restarts it. In
the `wg` profile the shim makes one TCP connection to 8.8.8.8:53 through the tunnel instead.

## Security properties

* **Not root.** Nodes run as uid 10001. The only root container is the one-shot `secrets-init` job, with
  no network and the single capability `CHOWN`. The MariaDB containers start as root and drop to the
  `mysql` user; they get five capabilities back for that (`CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID`,
  `SETUID`). `wg-gw` runs as root with only `NET_ADMIN`.
* **Dropped capabilities.** Every container has `cap_drop: ALL` and `no-new-privileges`. Nodes have no
  added capabilities.
* **Read-only filesystem.** The root filesystem is read-only. The only writable places are small
  in-memory tmpfs mounts and the named volumes.
* **Limits.** Nodes have process, memory and CPU limits and rotating logs.
* **Internal networks.** The `testnet` network is `internal: true`, so containers have no route out. The
  `wg` database also sits on an internal network. In the `wg` profile an `iptables` lock in the shared
  namespace allows only loopback, the tunnel, the database port and the WireGuard UDP packets to the
  relay.
* **Secrets in volumes.** Database passwords live in `borg_secrets` (root password mode 0400, app password
  0440), mounted read-only into the containers that need them. The WireGuard key is a compose secret
  that only `wg-gw` sees; it is copied to memory at mode 0400 and never printed.
* **Nothing published**, no bind mounts, no Docker socket.

Things that stay as upstream designed them:

* `peerTree.js` sets `NODE_TLS_REJECT_UNAUTHORIZED=0` and nodes use self-signed certificates. Certificates
  do not identify a peer: a peer is identified by its public IPv4 address and public-key address, only
  addresses in the tree talk to each other, and a joining address must be on the root's whitelist (protocol
  specification, TR-2a).
* The node identity key (`keys/peerTreeNet.key`) and TLS key are plain files on the node's volume.
* The cronoTree receptor (13397) accepts requests without a token and logs "Receptor Security Mode is OFF".
  Who may reach it is decided by the connection guard below.
* Docker gives an internal network a gateway address on the host (`198.51.100.1` here). If the host runs
  something sensitive on that address, block it with a host firewall.
* Containers share the host kernel.

## Security model: the connection guard

The root of the network is the trusted source of who is a peer. The node enforces that on its receptor and
monitor-console ports with `bin/guard.js`, loaded by `bin/preload.js` (no upstream file is edited).

**What it enforces.** When a TCP connection arrives on a guarded port, the guard looks at the remote address
before TLS or HTTP is read. If the address is not allowed the socket is destroyed. The refusal is logged as
`[borgios-guard] refused <address> on <console|receptor> port <n>`, once per address per minute (later refusals in that
minute are counted in the next line). Guarded ports per cell: `cronoTreeCell` receptor 13397 and console 13398;
`shardTreeCell` 13355 and 13340 (`ftreeFileMgrCell` and `peerMemoryCell` are in the table too).

| Address | Console | Receptor |
|---|---|---|
| Loopback (`127.0.0.0/8`, `::1`) and the container's own addresses | allowed | allowed |
| `BORG_ALLOW_EXTRA` | allowed | allowed |
| `BORG_MONITOR_IPS` (`wg` profile) | allowed | refused |
| **Trusted list**: the peers the root gave this node (`keys/borg-trusted-peers.json`) | allowed | allowed |
| **Observed peers**: the node's own list file and its live peer table | refused | allowed |
| Anything else, junk, no address | refused | refused (allowed for everyone if `BORG_RECEPTOR_PUBLIC=1`) |

* *Trusted list.* `bin/prepare.js` writes it at every start from the list the node was given (`wg`: the
  validated list fetched from `BORG_NODE_LIST_URL`; `testnet`: `BORG_BOOTSTRAP_IPS`). The node never writes it. The
  guard re-reads it every 5 seconds, so a changed file takes effect without a restart. A file that cannot be parsed
  (for example one caught half-written) is ignored and the previous list stays; a valid empty list clears it.
  A list entry may be IPv4, IPv6 or `::ffff:` mapped; junk entries are skipped.
* *Observed peers.* `peerTree.js` keeps its own contact list (`keys/myNodeList-<port>-<cell>.net`, at most 10
  entries) and a routing table (root, neighbours, children), and it writes them while it runs. They are read from
  memory and from that file every 5 seconds. A peer that joins the tree is therefore reachable on the receptor within
  seconds. Addresses reported by other peers are not authenticated, so the console does not use this list: it trusts
  only the root-provided trusted list and explicit extras.
* *Fail closed.* Empty or missing lists admit only loopback, the node itself and `BORG_ALLOW_EXTRA`. This holds from
  the first instant, before the list is read.
* *Addresses as the code sees them.* A dual-stack listener reports IPv4 peers as `::ffff:a.b.c.d`; the guard strips
  that prefix before comparing. In the `wg` profile the relay forwards peers' packets without changing their source
  address, so the node sees the peers' real addresses (the `[trace-in]` lines show the same values the guard
  compares).
* *Bootstrap.* A joining node needs no guarded port to join: joins and tree traffic use the peer port (13396 /
  13350), which the guard never touches. The root's address comes from the node list, so it is in the trusted list
  before the cell starts.
* *Existing connections.* The check happens when a connection is accepted. A connection that was already open when
  an address leaves the list continues until it closes.

**What it does not protect against.**

* A malicious or compromised root: whoever controls the list controls who is trusted.
* A listed peer that is hostile. A trusted peer can use the whole console and the
  receptor. There is no per-peer authentication beyond the list.
* Spoofed source addresses. The guard trusts the address the kernel reports. On a network where an attacker can
  send packets with a listed address and receive the replies (the same layer-2 segment, or a compromised router), it
  cannot tell them from the real peer. A TCP handshake from a spoofed address that the attacker cannot see fails; that
  is the only protection.
* The receptor also admits observed peers (see above), which are not authenticated.
* The peer ports (13396 / 13350) and everything `peerTree.js` serves there. They must accept unknown joiners; the
  tree protocol and the root's whitelist apply, not the guard.
* Certificates identify nobody (see above); the guard does not change that.
* Clients that are not peers. Applications that use a node's receptor from outside the network (for example a user
  program storing shards) are refused unless you add them to `BORG_ALLOW_EXTRA`, or set `BORG_RECEPTOR_PUBLIC=1` and
  accept an open receptor. In the `wg` profile the gateway firewall already admits only the peer port, so the guard is
  a second layer there.

**Letting a monitor reach the console.** In the `wg` profile a network monitor can poll the node's console without
being added to `BORG_ALLOW_EXTRA`, which would also open the receptor. Set `BORG_MONITOR_IPS` in `docker/.env` to the
monitor's address (comma or space separated, IPv4 for the firewall rule) and recreate `wg-gw` and `node-wg`. This
opens exactly one port per cell, the console port of the node's `BORG_CELL` (for example 13340 for `shardTreeCell`; with
`BORG_CELLS`, the console port of each listed cell), for new TCP
connections from those addresses through `wg0`; the guard admits them on the console and never on the receptor. The
gateway log lists the rules it added (`[wg-gw] monitor <address> may open console port <port>`), and entries that are
not IP addresses are reported and ignored. The console has no authentication, so list only monitors you trust. The
variable is empty by default, which changes nothing, and it has no effect in the other profiles, whose ports are not
published.

**Tests.** `node --test docker/tests/guard.test.js` and `docker/tests/monitor.test.js`, `gateway-cells.test.js` and `preload-forward.test.js` (no network, a few seconds). `docker/tests/e2e/run.ps1` runs
the guard against real containers on a throwaway project (see [TEST-PLAN.md](TEST-PLAN.md)).

## Troubleshooting

| What you see | What to do |
|---|---|
| Build stops at `npm ci` | Check that `package-lock.json` is present and that your machine can reach the npm registry |
| `198.51.100.0/24` or `10.213.79.0/24` is already in use | Those addresses are fixed. Free the range or stop the other network |
| `keys is not writable` | The `keys` volume belongs to root. Run `docker compose down -v` and start again |
| `/peerTree` is owned by root or `EACCES` | The tmpfs options were ignored. Use the long `tmpfs` syntax in the compose file |
| A node never becomes healthy | Read `docker compose logs <service>`. The receptor starts after the network layer is up, which takes a few seconds on a root node and longer on a joining node |
| A node restarts in a loop | `peerTree.js` calls `process.exit(1)` on an unhandled rejection or fatal database error. Read the last lines before the restart |
| `node2` or `node3` stay alone (`lnode` stays 1) | Compare `keys/myNodeList-13396-cronoTreeCell.net` with the bootstrap addresses and look for join messages |
| Node started before its database was ready and hangs | `shellFarmerDB.js` does not retry the first connection. The compose `depends_on` waits for a healthy database; start the database first if you start services by hand |
| A new password does not work with an old database | Delete `borg_secrets` and `borg_dbdata` together (`down -v` does) |

Useful commands:

```
docker compose logs -f node1
docker compose logs db
docker compose exec db sh -c 'mariadb -uroot -p"$(cat /run/borg-secrets/db_root_password)" shellFarmer -e "show tables"'
```

`cronoTreeCellNodeErrors.log` lives in memory and disappears when the container stops; the same errors
go to the container log.

## Updating a node

From the `docker/` folder:

```
git pull
docker compose up -d --build
```

Keep the same profile flags you started with (for example `--profile testnet`, `--profile shardnet`,
or `--profile wg` with the service names from AGENT-SETUP.md). `--build` rebuilds the images from the new
sources, and `up -d` recreates only the containers whose image or settings changed.

What happens to your data: the named volumes (database, generated passwords, node keys, stored shards)
are kept, so the node keeps its identity and its database rows.

On every `up`, a short one-shot container per database (`db-migrate`, and `migrate-sdb1` to `migrate-sdb3`
or `migrate-wg` for those profiles) runs `migrate/migrate.sh` before the node starts. It applies the SQL files in
`/opt/borgios/migrations` that are new or whose SHA-256 changed since they were recorded in the table
`borgios_docker_migrations` (name, sha256, applied_at) in the node's database, and skips the others
(`up to date`). Today that is one file, `mySQLTemplates/shellAccounting.sql`, which is upstream's own file,
copied unchanged. It creates the tables and columns that are missing (`IF NOT EXISTS`), converts `borg_replay_log` to the
same character set and collation as the other tables, and drops nothing, so running it again changes nothing.
The accounting tables it defines stay empty. A fresh install gets the same file on its
first `up`. If a migration fails, the step exits with a one-line message and the node stays stopped
until it is fixed. MariaDB does not roll back schema changes, so a file that fails part way can leave some of its
statements applied; every statement in the shipped file is repeatable, so fix the cause and run `up` again.

See the migration log:

```
docker compose logs db-migrate          # or migrate-sdb1, migrate-wg
```

Before an update you may want a copy of the database volume, for example:

```
docker run --rm -v borgios_borg_dbdata:/from -v "$PWD":/to alpine tar czf /to/dbdata.tgz -C /from .
```

(Stop the database first with `docker compose stop db` for a consistent copy. The volume names carry the project
prefix, `borgios_` by default.)
## Reset and cleanup

```
docker compose down                  # stop, keep state
docker compose down -v               # stop and delete keys, database and passwords
docker compose --profile testnet --profile shardnet down -v   # include the optional profiles
docker image rm borgios-node:local borgios-db:local borgios-wg:local   # remove the images
```

## Adding another cell

Copy its source files, its SQL template from `mySQLTemplates/` and a db-init script like
`db-init/20-shardtree.sh`; add its npm packages to `package.json`; add its row to `CELLS` in
`bin/prepare.js` and its receptor port to `bin/healthcheck.js`.

## Contributing

Review `bin/*`, `shims/ping`, `shims-wg/ping`, `wg/*` and `db-init/*` as code that runs inside the
containers. Run the checklist in [TEST-PLAN.md](TEST-PLAN.md) after changing them.
