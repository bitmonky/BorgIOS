#!/bin/sh
# One-shot schema migration, run by the db-migrate services on every `docker compose up`.
#
# Applies every *.sql file in MIGRATE_DIR (sorted by name) to MIGRATE_DB over the network,
# as the app user, and records each one in the ledger table borgios_docker_migrations
# (name, sha256, applied_at). A file is applied when it is new or its SHA-256 changed;
# otherwise it is skipped ("up to date"). The files are written to be repeatable
# (CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS), so a half-applied file is
# simply applied again on the next start. Nothing is dropped or truncated here.
#
# A failure exits non-zero with one summary line; compose then does not start the node.
#
# Environment (set by docker-compose.yml, no secrets in it):
#   MIGRATE_HOST       database host (service name)
#   MIGRATE_USER       database user (the app user)
#   MIGRATE_PASS_FILE  file holding that user's password (read here, never printed)
#   MIGRATE_DB         database name (default shellFarmer)
#   MIGRATE_DIR        directory of *.sql files (default /opt/borgios/migrations)
set -eu
umask 077

DB="${MIGRATE_DB:-shellFarmer}"
DIR="${MIGRATE_DIR:-/opt/borgios/migrations}"
TAG="[borgios-migrate]"

die() { echo "$TAG FAILED: $*" >&2; exit 1; }

[ -n "${MIGRATE_HOST:-}" ] && [ -n "${MIGRATE_USER:-}" ] && [ -r "${MIGRATE_PASS_FILE:-/nonexistent}" ] \
  || die "MIGRATE_HOST, MIGRATE_USER and a readable MIGRATE_PASS_FILE are required"

# The password goes into a private option file on tmpfs, not onto a command line or into the environment.
CNF="$(mktemp "${TMPDIR:-/tmp}/migrate.XXXXXX")"
trap 'rm -f "$CNF"' EXIT
printf '[client]\nhost=%s\nuser=%s\npassword="%s"\n' \
  "$MIGRATE_HOST" "$MIGRATE_USER" "$(cat "$MIGRATE_PASS_FILE")" > "$CNF"

sql() { mariadb --defaults-extra-file="$CNF" --batch --skip-column-names "$@" "$DB"; }

# The server is healthy when compose starts this, but be tolerant of a slow start.
i=0
until sql -e 'SELECT 1' >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -le 30 ] || die "cannot connect to $MIGRATE_HOST as $MIGRATE_USER (database $DB)"
  sleep 2
done

sql -e 'CREATE TABLE IF NOT EXISTS borgios_docker_migrations (
  name VARCHAR(190) NOT NULL PRIMARY KEY,
  sha256 CHAR(64) NOT NULL,
  applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB' || die "cannot create the ledger table borgios_docker_migrations"

n=0
for f in "$DIR"/*.sql; do
  [ -e "$f" ] || break
  name="$(basename "$f")"
  case "$name" in *[!A-Za-z0-9._-]*) die "unsupported migration file name $name" ;; esac
  sum="$(sha256sum < "$f" | cut -d' ' -f1)"
  [ -n "$sum" ] || die "cannot compute the SHA-256 of $name"
  old="$(sql -e "SELECT sha256 FROM borgios_docker_migrations WHERE name='$name'")" \
    || die "cannot read the ledger"
  n=$((n + 1))
  if [ "$old" = "$sum" ]; then
    echo "$TAG $name: up to date"
    continue
  fi
  if [ -z "$old" ]; then why=new; else why=changed; fi
  echo "$TAG $name: applying ($why)"
  sql < "$f" || die "$name did not apply (database error above); the node will not start until it does"
  sql -e "REPLACE INTO borgios_docker_migrations (name, sha256) VALUES ('$name', '$sum')" \
    || die "$name applied but could not be recorded in the ledger"
  echo "$TAG $name: applied"
done
echo "$TAG done ($n file(s) checked)"
