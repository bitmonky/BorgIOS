# Checklist: does it work?

Run from the `docker/` folder. Container names assume the project name `borgios`
(`borgios-node1-1`, `borgios-db-1`, and so on). Commands work in PowerShell and bash unless noted.

## Build

- [ ] `docker compose build` finishes. Expect the images `borgios-node:local` and `borgios-db:local`.
- [ ] `docker compose config | grep -E "ports:|type: bind|privileged|docker.sock"` prints nothing
      (PowerShell: `docker compose config | Select-String "ports:|type: bind|privileged|docker.sock"`).

## Default profile: one node

- [ ] `docker compose up -d`, then `docker compose ps`. Within about 2 minutes `db` and `node1` are `healthy`
      and `secrets-init` has exited with code 0.
- [ ] `docker compose logs node1` shows `node list empty: this node starts as ROOT`,
      `Connected to shellFarmer database` and `PtreeReceptor running on port 13397`.
- [ ] `docker compose exec node1 node /opt/borgios/bin/probe.js` prints `http status: 200` and a
      `rootTime` close to your clock.
- [ ] `docker compose exec db sh -c 'mariadb -uroot -p"$(cat /run/borg-secrets/db_root_password)" shellFarmer -e "show tables"'`
      lists `tblWhiteList`, `tblFarmer` and `borg_replay_log`.

## Testnet profile: three nodes

- [ ] `docker compose --profile testnet up -d`. `node2` and `node3` become `healthy` within about 3 minutes.
- [ ] `docker compose logs node1 | grep watchEndPoints` shows `lnode` reaching 3.
- [ ] `docker compose stop node2`, wait a minute, then `docker compose start node2`. `node1` and `node3` stay up.

## Shardnet profile: storage cell

- [ ] `docker compose --profile shardnet up -d`. `shard1` to `shard3` and `sdb1` to `sdb3` become `healthy`.
- [ ] `docker compose exec shard2 node /opt/borgios/bin/shardclient.js test 198.51.100.22 198.51.100.23 100000`
      prints `shardOK` with `nStored 2`, then `identical=true` for the fetch.
- [ ] `docker compose exec shard1 ls /peerTree/ftree` lists `<hash>.srd` files.

## Isolation

- [ ] `docker inspect borgios-node1-1 --format 'user={{.Config.User}} caps_add={{.HostConfig.CapAdd}} ro={{.HostConfig.ReadonlyRootfs}} priv={{.HostConfig.Privileged}} ports={{.HostConfig.PortBindings}} binds={{.HostConfig.Binds}}'`
      shows `user=10001:10001`, `caps_add=[]`, `ro=true`, `priv=false`, `ports=map[]`, `binds=[]`.
- [ ] `docker inspect borgios-node1-1 --format '{{range .Mounts}}{{.Type}} {{.Destination}}{{"\n"}}{{end}}'`
      lists only `volume` and `tmpfs` entries, no `bind`.
- [ ] `docker network inspect borgios_testnet --format 'internal={{.Internal}}'` prints `internal=true`.
- [ ] `docker ps --format '{{.Names}} {{.Ports}}'` shows no published ports.
- [ ] `docker compose exec node1 sh -c 'touch /opt/x; echo rc=$?'` fails with `Read-only file system`.
- [ ] `docker compose exec node1 cat /run/borg-secrets/db_root_password` fails with `Permission denied`.
- [ ] Outbound connections fail. Each of these prints `fail` or `timeout`, never `connected`:
      `docker compose exec node1 node -e "require('net').connect({host:'1.1.1.1',port:443,timeout:4000}).on('connect',()=>console.log('connected')).on('error',e=>console.log('fail',e.code)).on('timeout',function(){console.log('timeout');this.destroy()})"`
      (repeat with `8.8.8.8` port 53).

## Persistence

- [ ] Note `docker compose exec node1 sh -c 'cut -c1-60 /peerTree/keys/peerTreeNet.key'`, run
      `docker compose restart node1`, and run it again. The output is the same, and the new log has
      `reusing existing TLS key pair`.
- [ ] `docker compose down` then `docker compose up -d`: passwords and database are kept
      (`secrets-init` prints `already exists, kept`).

## Updating a node (schema migration)

- [ ] After `docker compose up -d`, `docker compose logs db-migrate` shows `shellAccounting.sql: applying (new)`,
      then `applied`, and `docker compose ps -a` shows `db-migrate` exited with code 0 before `node1` started.
- [ ] A second `docker compose up -d` leaves `db`, `node1` unchanged (same container ids and start times) and
      `docker compose logs db-migrate` ends with `shellAccounting.sql: up to date`.
- [ ] `docker compose exec db sh -c 'mariadb -uroot -p"$(cat /run/borg-secrets/db_root_password)" shellFarmer -e "show columns from borg_replay_log; select name, sha256 from borgios_docker_migrations"'`
      lists `peerMUID`, `bytesIn`, `bytesOut`, `msgHash`, `logTime` and one ledger row.
- [ ] Existing volume from an older build (only `peerMUID`, or `peerMUID` and `logTime`): start the older build,
      insert a row into `borg_replay_log`, `docker compose down` (no `-v`), update and `docker compose up -d --build`.
      The five columns are present, the row is still there, the node key (`peerTreeNet.key` hash) is unchanged.
- [ ] `--profile shardnet`: after the update a store through one shard node and a fetch through another returns the
      same bytes (`docker compose exec shard3 node /opt/borgios/bin/shardclient.js test 198.51.100.22 198.51.100.21 100000`),
      and no node restarts.
- [ ] A migration that fails (a scratch copy of a SQL file with a syntax error mounted over
      `/opt/borgios/migrations`) makes `migrate-*` exit 1 with `FAILED: ... did not apply`, and the node stays in `Created`.
- [ ] `node --test docker/tests/migrate.test.js` passes (needs a POSIX `sh`; skipped without one).
## The clock

- [ ] `docker compose exec node1 date -s '@0'` fails with `Operation not permitted`; the host time does not change.
- [ ] Set `BORG_TEST_SKEW_MS_NODE3=-600000` in `.env` and run
      `docker compose --profile testnet up -d --force-recreate node3`. After about 4 minutes
      `docker compose exec node3 node /opt/borgios/bin/probe.js` shows a time within about two minutes of
      `node1`'s, and node3 is still running. Remove the setting and recreate node3 afterwards.

## wg profile

Needs the settings from [AGENT-SETUP.md](AGENT-SETUP.md).

- [ ] `docker compose --profile wg up -d wg-gw db-wg node-wg`. `wg-gw` is `healthy` once a handshake has happened.
- [ ] `docker logs borgios-wg-gw-1` shows `egress lock in place`, `wireguard mode: kernel` (or `userspace`),
      a `latest handshake` line, and the default route through `wg0`.
- [ ] From the node, `https://api.ipify.org` returns the relay's public address:
      `docker exec borgios-node-wg-1 node -e "require('https').get('https://api.ipify.org',r=>r.pipe(process.stdout))"`.
- [ ] From the node, the Docker gateway addresses and the cloud metadata address `169.254.169.254` time out,
      and the database `10.213.79.5:3306` connects.
- [ ] With `BORG_NODE_LIST_URL` empty, the node log says `BORG_NODE_LIST_URL is empty` and the container exits with code 78.
- [ ] `docker compose logs node-wg | grep trace-in` shows the peers' own addresses as the source of inbound requests.
- [ ] A node whose address is not yet whitelisted logs `UKNOWN_NO_SOUP_4U`, then `next attempt in 60 s`.
      After the address is whitelisted a later attempt joins and the log reports status `online`.

- [ ] `node --test docker/tests/gateway-cells.test.js` passes: with `BORG_CELLS` the gateway rule builder emits one peer rule
      and, with `BORG_MONITOR_IPS`, one console rule per cell and address; an unknown name or a bad `BORG_PORT` adds no
      rule and stops the gateway; empty keeps the single-cell rule.
- [ ] `node --test docker/tests/preload-forward.test.js` passes: a second process in the same namespace shares the
      `127.0.0.1:3306` forwarder and takes over when the first stops.
- [ ] `wg` with `BORG_CELLS=shardTreeCell,cronoTreeCell`: `docker logs borgios-wg-gw-1` shows `peer port 13350 open for
      shardTreeCell` and `peer port 13396 open for cronoTreeCell`, and `[wg-gw] rules` lists both `--dport` rules.
- [ ] `wg-time` profile (needs `BORG_TIME_NODE_LIST_URL`): `docker compose --profile wg --profile wg-time up -d node-wg-time`
      starts `cronoTreeCell` in the gateway's namespace; its log says `sharing it` for the database forwarder when
      `node-wg` runs, `docker compose exec node-wg-time node /opt/borgios/bin/healthcheck.js` exits 0, and its own
      `keys/peerTreeNet.key` differs from `node-wg`'s. With the variable empty it exits 78.

## Connection guard

- [ ] `node --test docker/tests/guard.test.js` (from the repository root, Node 18 or newer) passes all tests. No network or
      container is needed.
- [ ] `node --test docker/tests/preload-end.test.js` passes: with `bin/preload.js` loaded a second `end()` on a finished
      response does not throw and the client gets the first body; without it the same server exits with
      `ERR_STREAM_WRITE_AFTER_END`. (`patch.test.js` covers the build-time shard fix the same way.)
- [ ] `powershell -File docker\tests\e2e\run.ps1` ends with `all checks passed`. It builds `borgtest-node:e2e` and
      `borgtest-db:e2e`, runs the disposable project `borgtest` on 203.0.113.0/24 with no published ports, and checks:
      the monitor host given in `BORG_ALLOW_EXTRA` reaches the console; an unlisted container is dropped on console
      and receptor; a peer that only joined (observed) reaches the receptor but not the console; the seed peer reaches
      the console; adding an address to `keys/borg-trusted-peers.json` admits it within seconds without a restart and
      removing it drops it again. The script then removes the project, its volumes and network, and both image tags.
      `docker ps` before and after must list the same containers.
- [ ] In a running node, `docker compose logs node1 | grep borgios-guard` shows `on: ...` and `allow list: trusted(seed)=...`;
      a refused address shows as `refused <address> on console port 13398`, once per minute per address.
- [ ] `docker compose exec node1 node /opt/borgios/bin/console.js` prints `http status: 200` and the node's address,
      status, type and tree size. The container healthcheck stays `healthy` (it connects from loopback).
- [ ] `node --test docker/tests/monitor.test.js` passes: `BORG_MONITOR_IPS` is admitted on the console and refused on the
      receptor, junk entries are reported, and the gateway rule builder (`wg/monitor-rules.sh`, run against a fake
      `iptables`) emits one `-A INPUT -i wg0 -s <ip> -p tcp --dport <console port> ... --ctstate NEW -j ACCEPT` per valid
      address and nothing for invalid or empty input (needs a POSIX `sh`; set `BORG_TEST_SH` if it is not on PATH).
- [ ] `wg` with `BORG_MONITOR_IPS=<address>`: `docker logs borgios-wg-gw-1` shows `monitor <address> may open console port <port>`
      and one extra `--dport <console port>` rule in `[wg-gw] rules`; with the variable empty there is no such rule.
- [ ] `wg`: after a start, `docker compose exec node-wg cat /peerTree/keys/borg-trusted-peers.json` holds the addresses of the
      node list, and `docker compose logs node-wg | grep "allow list"` reports `trusted(seed)=<their number>`.

## Clean up

- [ ] `docker compose --profile testnet --profile shardnet down -v` and `docker volume ls --filter name=borgios`
      lists no `borgios_` volumes.
