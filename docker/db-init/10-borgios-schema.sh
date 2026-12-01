# Applied ONCE, when the MariaDB data volume is empty, by the official image's
# entrypoint, which SOURCES this file (it is deliberately not executable) so the
# helper functions mysql_note and docker_process_sql exist.
#
# The database shellFarmer and the user shellFarmerDBA (password from
# MARIADB_PASSWORD_FILE) are already created by the entrypoint from
# MARIADB_DATABASE / MARIADB_USER. This script only loads the table definitions.
#
# Why the awk: upstream mySQLTemplates/shellFarmer.sql only has a ';' after its
# LAST statement. The first two CREATE TABLEs have none, so fed to the mysql
# client verbatim the whole file is one malformed statement. The awk inserts a
# terminator before any CREATE TABLE that follows an unterminated statement. The
# file itself is copied unchanged from the repository at build time.

if ! command -v docker_process_sql >/dev/null 2>&1; then
  echo "BorgIOS init: docker_process_sql helper not found, cannot load schema" >&2
  exit 1
fi

if [ ! -r /opt/borgios/sql/shellFarmer.sql ]; then
  echo "BorgIOS init: /opt/borgios/sql/shellFarmer.sql not readable, cannot load schema" >&2
  exit 1
fi

mysql_note "BorgIOS: loading shellFarmer schema into ${MARIADB_DATABASE}"

awk '
  /^[[:space:]]*CREATE TABLE/ { if (started && last !~ /;[[:space:]]*$/) print ";" }
  NF { last = $0; started = 1 }
  { print }
  END { if (started && last !~ /;[[:space:]]*$/) print ";" }
' /opt/borgios/sql/shellFarmer.sql | docker_process_sql --database "${MARIADB_DATABASE}"

mysql_note "BorgIOS: schema loaded"

# A node that serves a request carrying a borgToken (the shard cell's receptor does)
# runs verifyLogin -> writeReplayToDB, which INSERTs peerMUID and logTime columns. The repository's
# shellFarmer.sql lacks both (shellAccounting.sql adds peerMUID). writeReplayToDB has a fallback
# for that, but it never fires: `await this.db.execute(...)` on a callback-style mysql2
# connection does not reject, the error is emitted instead and the process dies with
# UNCAUGHT_exception (seen on the first shard fetch). So add the two columns (peerMUID with the
# exact definition used by shellAccounting.sql; logTime is the cell clock at logging).
printf '%s\n' 'ALTER TABLE borg_replay_log ADD COLUMN IF NOT EXISTS peerMUID VARCHAR(100) NULL AFTER borgHUID, ADD COLUMN IF NOT EXISTS logTime BIGINT NULL;' | docker_process_sql --database "${MARIADB_DATABASE}"
mysql_note "BorgIOS: borg_replay_log.peerMUID and logTime added"

# The root only accepts a joinReq from an address listed in tblWhiteList
# (peerTree.js notInWhiteList, handleReq joinReq); otherwise it answers
# "UKNOWN_NO_SOUP_4U" and the joiner reports sorryTryNewRoot. Upstream fills the
# table by hand. Here the test-network node addresses are seeded.
_wl_sql=""
_old_ifs="$IFS"; IFS=','
for _ip in ${BORG_WHITELIST_IPS:-}; do
  # BORG_TESTNET_PREFIX (default 198.51.100.) is only changed by the end-to-end guard test.
  case "$_ip" in
    "${BORG_TESTNET_PREFIX:-198.51.100.}"[0-9]|"${BORG_TESTNET_PREFIX:-198.51.100.}"[0-9][0-9]|"${BORG_TESTNET_PREFIX:-198.51.100.}"[0-9][0-9][0-9])
      _wl_sql="${_wl_sql}INSERT IGNORE INTO tblWhiteList (nodeIP) VALUES ('${_ip}'); " ;;
    *) echo "BorgIOS init: ignoring whitelist entry '${_ip}' (testnet 198.51.100.x only)" >&2 ;;
  esac
done
IFS="$_old_ifs"
if [ -n "$_wl_sql" ]; then
  printf '%s\n' "$_wl_sql" | docker_process_sql --database "${MARIADB_DATABASE}"
  mysql_note "BorgIOS: whitelisted ${BORG_WHITELIST_IPS}"
fi
