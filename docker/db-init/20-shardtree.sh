# Applied ONCE, after 10-borgios-schema.sh, when the data volume is empty (sourced by the
# official entrypoint, so docker_process_sql exists). Only when BORG_SHARDTREE_DB=1: the
# shardTreeCell (storage cell) keeps its records in a second database `shardTree`
# (shardTreeObj.js hardcodes the name, host 127.0.0.1, and reads user/pass from ./dbconf).
# The app user (MARIADB_USER) gets ALL on shardTree.* only; the table definitions are the
# repository's mySQLTemplates/shardTreeTpl.sql, copied unchanged (a normal mysqldump).

if [ "${BORG_SHARDTREE_DB:-0}" != "1" ]; then
  mysql_note "BorgIOS: shardTree database not requested (BORG_SHARDTREE_DB != 1)"
else
  if [ ! -r /opt/borgios/sql/shardTreeTpl.sql ]; then
    echo "BorgIOS init: /opt/borgios/sql/shardTreeTpl.sql not readable" >&2
    exit 1
  fi
  mysql_note "BorgIOS: creating shardTree database and loading its schema"
  printf 'CREATE DATABASE IF NOT EXISTS shardTree; GRANT ALL PRIVILEGES ON shardTree.* TO `%s`@`%%`; FLUSH PRIVILEGES;\n' "${MARIADB_USER}" | docker_process_sql
  docker_process_sql --database shardTree < /opt/borgios/sql/shardTreeTpl.sql
  mysql_note "BorgIOS: shardTree schema loaded"
fi