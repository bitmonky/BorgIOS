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
file does not publish the monitor ports; reach them only from the compose network.

To look inside, use `docker compose exec`.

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
| `BORG_NODE_LIST_URL` | empty | `wg` only: https URL of the node list. Empty means the node will not start |
| `BORG_I_UNDERSTAND_NO_REAL_FUNDS` | empty | `wg` only: must be `yes` |
| `BORG_RETRY_S`, `BORG_JOIN_GRACE_S` | 60, 90 | `wg` only: seconds between join attempts (minimum 30), and how long a node may stay alone |
| `BORG_TRACE_PEERS` | `1` in `wg` | Logs each peer request with its source address |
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
| Schema file loaded as is | `shellFarmer.sql` has a `;` only after its last statement, so an init script adds the missing ones. It also adds the `peerMUID` column of `borg_replay_log`, which the shard receptor writes |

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
  It is reachable only inside the project network.
* Docker gives an internal network a gateway address on the host (`198.51.100.1` here). If the host runs
  something sensitive on that address, block it with a host firewall.
* Containers share the host kernel.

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
