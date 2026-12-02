#!/bin/sh
# Sourced by run-gw.sh (and by tests/monitor.test.js, tests/gateway-cells.test.js). Defines the
# gateway's per-cell rule builders:
#   peer_rules     opens each cell's peer port to NEW tcp from wg0:
#                    iptables -A INPUT -i wg0 -p tcp --dport <peer port> -m conntrack --ctstate NEW -j ACCEPT
#   monitor_rules  opens each cell's monitor-console port to the addresses in BORG_MONITOR_IPS, and nothing else:
#                    iptables -A INPUT -i wg0 -s <ip> -p tcp --dport <console port> -m conntrack --ctstate NEW -j ACCEPT
# Environment:
#   BORG_CELLS        optional, comma or space separated cell names (cronoTreeCell, shardTreeCell, ...). The peer
#                     and console ports come from the table below, so a name cannot disagree with its ports.
#   BORG_CELL, BORG_PORT   used when BORG_CELLS is empty (the single-cell setup): one cell, and its peer port.
#   BORG_MONITOR_IPS  comma or space separated IPv4 addresses; empty = no console rule.
# Only a name from the table, a plain port number, or a strict dotted quad reaches the iptables command
# line; anything else (ranges, "13396; reboot", "1.2.3.4; reboot", names) is reported and skipped, or, for the
# peer ports (a mistake there would silently leave a cell unreachable), makes peer_rules fail.

# Peer port per cell: the cell's fixed constant. Keep in step with CELL_PORTS in bin/guard.js (tests check it).
cell_peer_port() {
  case "$1" in
    cronoTreeCell)    echo 13396 ;;
    shardTreeCell)    echo 13350 ;;
    ftreeFileMgrCell) echo 13351 ;;
    peerMemoryCell)   echo 1336 ;;
    *) return 1 ;;
  esac
}

# Console port per cell. Keep in step with CELL_PORTS in bin/guard.js (tests/monitor.test.js checks it).
monitor_console_port() {
  case "$1" in
    cronoTreeCell)    echo 13398 ;;
    shardTreeCell)    echo 13340 ;;
    ftreeFileMgrCell) echo 13341 ;;
    peerMemoryCell)   echo 1339 ;;
    *) return 1 ;;
  esac
}

# Prints the cells this gateway serves, space separated, without duplicates, names unchecked:
# BORG_CELLS when it has any entry (return 1), else BORG_CELL (default shardTreeCell; return 0, the single-cell setup).
gw_cells() {
  out=""
  set -f
  for c in $(echo "${BORG_CELLS:-}" | tr ',' ' '); do
    case " $out " in *" $c "*) ;; *) out="$out $c" ;; esac
  done
  set +f
  if [ -n "$out" ]; then echo "${out# }"; return 1; fi
  echo "${BORG_CELL:-shardTreeCell}"
}

# Prints the address (IPv4-mapped prefix removed) when it is a dotted quad with octets 0 to 255 and
# no leading zeros; returns 1 otherwise.
monitor_ipv4() {
  a="${1#::ffff:}"; a="${a#::FFFF:}"
  case "$a" in *[!0-9.]*|""|.*|*.|*..*) return 1 ;; esac
  # intentional split on dots; $a holds only digits and dots here, so nothing can glob
  # shellcheck disable=SC2086
  oldifs=$IFS; IFS=.; set -- $a; IFS=$oldifs
  [ $# -eq 4 ] || return 1
  for o in "$@"; do
    case "$o" in 0) ;; 0*) return 1 ;; esac
    [ ${#o} -le 3 ] && [ "$o" -le 255 ] || return 1
  done
  echo "$a"
}

# Returns 1 (after saying why) when a name or port is not acceptable: the gateway must not start with a
# peer port it cannot explain. Single-cell setup (no BORG_CELLS): BORG_PORT as before, digits only, 1 to 65535.
peer_rules() {
  cells=$(gw_cells) && single=1 || single=0
  if [ "$single" -eq 1 ]; then
    p="${BORG_PORT:-13350}"
    case "$p" in ""|*[!0-9]*) echo "[wg-gw] FATAL: BORG_PORT must be a port number"; return 1 ;; esac
    [ ${#p} -le 5 ] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || { echo "[wg-gw] FATAL: BORG_PORT must be 1 to 65535"; return 1; }
    iptables -A INPUT -i wg0 -p tcp --dport "$p" -m conntrack --ctstate NEW -j ACCEPT
    return 0
  fi
  # check every name first, so a typo adds no rule at all
  set -f
  for c in $cells; do
    cell_peer_port "$c" >/dev/null || { set +f; echo "[wg-gw] FATAL: BORG_CELLS: unknown cell '$(printf %.40s "$c" | tr -c 'A-Za-z0-9._-' '?')' (known: cronoTreeCell shardTreeCell ftreeFileMgrCell peerMemoryCell)"; return 1; }
  done
  for c in $cells; do
    p=$(cell_peer_port "$c")
    iptables -A INPUT -i wg0 -p tcp --dport "$p" -m conntrack --ctstate NEW -j ACCEPT
    echo "[wg-gw] peer port $p open for $c"
  done
  set +f
}

monitor_rules() {
  [ -n "${BORG_MONITOR_IPS:-}" ] || return 0
  cells=$(gw_cells) || true
  set -f
  ips=""
  for t in $(echo "$BORG_MONITOR_IPS" | tr ',' ' '); do
    if ip4=$(monitor_ipv4 "$t"); then
      ips="$ips $ip4"
    else
      echo "[wg-gw] BORG_MONITOR_IPS: ignoring '$(printf %.40s "$t" | tr -c 'A-Za-z0-9.:_-' '?')' (not an IPv4 address)"
    fi
  done
  for c in $cells; do
    mport=$(monitor_console_port "$c") || { echo "[wg-gw] BORG_MONITOR_IPS: unknown BORG_CELL name $(printf %.40s "$c" | tr -c 'A-Za-z0-9._-' '?'); no monitor rule for it"; continue; }
    for ip4 in $ips; do
      iptables -A INPUT -i wg0 -s "$ip4" -p tcp --dport "$mport" -m conntrack --ctstate NEW -j ACCEPT
      echo "[wg-gw] monitor $ip4 may open console port $mport"
    done
  done
  set +f
}
