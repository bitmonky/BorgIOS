#!/bin/sh
# One-shot job: create the database passwords on first start, in the named
# volume mounted at /secrets. Idempotent: existing files are never overwritten
# (so a restart does not break the database). No network (network_mode none).
#
#   db_root_password  root:root 0400   only the db container's entrypoint reads it
#   db_app_password   root:10001 0440  read by the db entrypoint (root) and by the
#                                      node (uid/gid 10001) to build shellfarmerdbconf
set -eu
umask 077
D=/secrets

gen() {
  node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))'
}

for n in db_root_password db_app_password; do
  if [ ! -s "$D/$n" ]; then
    gen > "$D/$n.tmp"
    mv "$D/$n.tmp" "$D/$n"
    echo "[init-secrets] created $n"
  else
    echo "[init-secrets] $n already exists, kept"
  fi
done

chmod 0755 "$D"
chown 0:0     "$D/db_root_password"; chmod 0400 "$D/db_root_password"
chown 0:10001 "$D/db_app_password";  chmod 0440 "$D/db_app_password"
echo "[init-secrets] done"
