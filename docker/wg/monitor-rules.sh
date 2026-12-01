#!/bin/sh
# Sourced by run-gw.sh (and by tests/monitor.test.js). Defines monitor_rules, which opens the
# cell's monitor-console port to the addresses in BORG_MONITOR_IPS, and nothing else:
#   iptables -A INPUT -i wg0 -s <ip> -p tcp --dport <console port> -m conntrack --ctstate NEW -j ACCEPT
# Environment: BORG_CELL (selects the console port), BORG_MONITOR_IPS (comma or space separated
# IPv4 addresses; empty = no rule). Only a strict dotted quad reaches the iptables command line;
# anything else (ranges, "1.2.3.4; reboot", names) is reported and skipped.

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

monitor_rules() {
  [ -n "${BORG_MONITOR_IPS:-}" ] || return 0
  mport=$(monitor_console_port "${BORG_CELL:-shardTreeCell}") || { echo "[wg-gw] BORG_MONITOR_IPS: unknown BORG_CELL ${BORG_CELL:-}; no monitor rule"; return 0; }
  set -f
  for t in $(echo "$BORG_MONITOR_IPS" | tr ',' ' '); do
    if ip4=$(monitor_ipv4 "$t"); then
      iptables -A INPUT -i wg0 -s "$ip4" -p tcp --dport "$mport" -m conntrack --ctstate NEW -j ACCEPT
      echo "[wg-gw] monitor $ip4 may open console port $mport"
    else
      echo "[wg-gw] BORG_MONITOR_IPS: ignoring '$(printf %.40s "$t" | tr -c 'A-Za-z0-9.:_-' '?')' (not an IPv4 address)"
    fi
  done
  set +f
}
