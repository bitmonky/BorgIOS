# syntax=docker/dockerfile:1.7
#
# BorgIOS container images: a node (cronoTreeCell or shardTreeCell), its MariaDB,
# and the WireGuard gateway of the wg profile. See README-docker.md.
#
# Build context MUST be the repository root (compose does this: context "..").
# Every BorgIOS file in the image is COPYed from that context. Nothing is fetched
# from the network or from any branch at build time except the npm registry
# (pinned versions plus a lockfile) and the base image pulls.
#
# Targets: app (the node image, default), db (MariaDB with the schema init) and
# wg (the WireGuard gateway).

# Base images, pinned by tag. To pin by digest, set NODE_IMAGE, MARIADB_IMAGE and
# WG_IMAGE in .env to tag@sha256:<digest>.
ARG NODE_IMAGE=node:20.18.1-bookworm-slim
ARG MARIADB_IMAGE=mariadb:11.4.4
ARG WG_IMAGE=alpine:3.22.8

# ---------------------------------------------------------------------------
# deps: npm packages from a lockfile, no install scripts (no native builds)
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /build
# The build fails without package-lock.json: no lockfile means unpinned code.
COPY docker/package.json docker/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# ---------------------------------------------------------------------------
# app: the cronoTreeCell node
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS app
ARG BORGIOS_REV=unknown
LABEL org.opencontainers.image.title="borgios-node" \
      org.opencontainers.image.licenses="GPL-3.0" \
      org.opencontainers.image.revision="${BORGIOS_REV}"

# Fixed non-root identity. No apt packages are installed: no openssl CLI, no
# chrony, no ping, no sudo, no ssh. Certificates are made by bin/prepare.js.
RUN groupadd --gid 10001 borg \
 && useradd  --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent \
             --shell /usr/sbin/nologin borg

# Code lives in a root-owned read-only tree; the process cwd is /peerTree
# (tmpfs, see compose) because the code writes relative paths: keys/, DStream/,
# <title>NodeErrors.log, shellfarmerdbconf.
COPY --from=deps /build/node_modules /opt/borgios/node_modules

# The six upstream files a cronoTreeCell loads. sFarmAccountant.js is deliberately
# NOT copied: peerTree.js loads it inside a try/catch and never uses the result
# (block-scoped const).
COPY nodeJS/src/peerTree.js        /opt/borgios/app/peerTree.js
COPY nodeJS/src/cronoTreeCell.js   /opt/borgios/app/cronoTreeCell.js
COPY nodeJS/src/cronoTreeObj.js    /opt/borgios/app/cronoTreeObj.js
COPY nodeJS/src/ptreeReceptorObj.js /opt/borgios/app/ptreeReceptorObj.js
COPY nodeJS/src/DStreamMgrObj.js   /opt/borgios/app/DStreamMgrObj.js
COPY nodeJS/src/shellFarmerDB.js   /opt/borgios/app/shellFarmerDB.js
# shardTreeCell (storage cell): two more upstream files. Its other requires that are not in
# the repository (peerCrypt, mkyDatef, addslashes) are stubs below.
COPY nodeJS/src/shardTreeCell.js   /opt/borgios/app/shardTreeCell.js
COPY nodeJS/src/shardTreeObj.js    /opt/borgios/app/shardTreeObj.js
# Upstream typo in the 'sendShardHostRes' listener (receptorReqSendShardHost): it tests `host.length` but the array is
# `hosts`, so a reply throws a ReferenceError. Fixed here on the image's copy only (the repository file is not edited);
# docker/patches/shard-host-length.js patches the exact expression, notes when upstream already has it, and fails the
# build if the file changed any other way. Remove this step once upstream is fixed.
# https://github.com/bitmonky/BorgIOS/blob/main/nodeJS/src/shardTreeObj.js (search: host.length >= j.shard.maxn)
RUN --mount=type=bind,source=docker/patches,target=/patches \
    node /patches/shard-host-length.js /opt/borgios/app/shardTreeObj.js

# The monitor console, required by the cell objects.
COPY nodeJS/src/networkWebConsole.js /opt/borgios/app/networkWebConsole.js
# Stand-ins for peerCrypt, mkyDatef and addslashes, which shardTreeCell requires and the
# repository lacks. A reviewed file in docker/vendor/ overrides a stub of the same name.
COPY docker/stubs/ /opt/borgios/app/
COPY docker/vendor/                    /opt/borgios/vendor/
RUN cp -f /opt/borgios/vendor/*.js /opt/borgios/app/ 2>/dev/null || true

COPY --chmod=0555 docker/bin/    /opt/borgios/bin/
COPY --chmod=0555 docker/shims/  /opt/borgios/shims/
COPY --chmod=0555 docker/shims-wg/ /opt/borgios/shims-wg/

RUN chmod -R a-w,a+rX /opt/borgios \
 && mkdir -p /peerTree/keys /peerTree/ftree \
 && chown -R 10001:10001 /peerTree \
 && chmod 0700 /peerTree /peerTree/keys /peerTree/ftree

USER 10001:10001
WORKDIR /peerTree
ENV NODE_ENV=production
ENTRYPOINT ["/opt/borgios/bin/entrypoint.sh"]

# ---------------------------------------------------------------------------
# db: stock MariaDB plus the shellFarmer schema (first init) and the migrations (every start)
# ---------------------------------------------------------------------------
FROM ${MARIADB_IMAGE} AS db
COPY --chmod=0444 mySQLTemplates/shellFarmer.sql /opt/borgios/sql/shellFarmer.sql
# Mode 0444 (not executable) on purpose: the official entrypoint then SOURCES
# the script, which gives it the docker_process_sql helper.
COPY --chmod=0444 docker/db-init/10-borgios-schema.sh /docker-entrypoint-initdb.d/10-borgios-schema.sh
# COPY --chmod also applies to the directories it creates (0444 = not searchable),
# so the mysql user could not read the schema. Re-open the dirs.
RUN chmod 0755 /opt/borgios /opt/borgios/sql
# shardTreeCell database shardTree, created by db-init/20-shardtree.sh when BORG_SHARDTREE_DB=1.
COPY --chmod=0444 mySQLTemplates/shardTreeTpl.sql /opt/borgios/sql/shardTreeTpl.sql
COPY --chmod=0444 docker/db-init/20-shardtree.sh /docker-entrypoint-initdb.d/20-shardtree.sh

# Schema migrations, applied on EVERY `compose up` by the db-migrate services (not only at first
# init): docker/migrate/migrate.sh applies each file in /opt/borgios/migrations that is new or whose
# SHA-256 changed since it was recorded in the ledger table borgios_docker_migrations. The
# files are upstream's own, copied unchanged from the repository.
COPY --chmod=0444 mySQLTemplates/shellAccounting.sql /opt/borgios/migrations/shellAccounting.sql
COPY --chmod=0555 docker/migrate/migrate.sh /opt/borgios/bin/migrate.sh
RUN chmod 0755 /opt/borgios/migrations /opt/borgios/bin

# ---------------------------------------------------------------------------
# wg: the WireGuard gateway of the `wg` profile. The node SHARES its network namespace.
# alpine + wireguard-tools + wireguard-go (userspace fallback) + iptables + iproute2.
# The tunnel private key is NOT in this image: it arrives as a compose secret at run time.
# Runs as root with only NET_ADMIN (it must configure wg0, routes and iptables).
# ---------------------------------------------------------------------------
FROM ${WG_IMAGE} AS wg
RUN apk add --no-cache wireguard-tools wireguard-go iptables ip6tables iproute2
COPY --chmod=0555 docker/wg/ /opt/wg/
ENTRYPOINT ["/opt/wg/run-gw.sh"]