#!/bin/sh
# wg-gw (profile wg): the WireGuard gateway whose network namespace the node SHARES
# (compose: node-wg has network_mode "service:wg-gw"). It is the only thing that holds
# the laptop-side private key and the only thing allowed to talk to the uplink.
#
# Order matters: (1) key to tmpfs 0400, (2) EGRESS LOCK first, (3) wg0 up, (4) routes.
#  - OUTPUT default DROP. Allowed: lo, wg0, TCP to the db on the internal net, replies
#    (ESTABLISHED), and UDP to the relay endpoint on the uplink ONLY for packets carrying
#    wireguard's fwmark (wg set fwmark; both the kernel module and wireguard-go set it, and the
#    node cannot set a socket mark without CAP_NET_ADMIN). Matching on uid does not work with the
#    kernel module: its encapsulated packets keep the node's TCP socket as owner.
#  - Anything the node's uid sends towards the uplink interface is dropped explicitly.
#  - INPUT default DROP. Allowed: lo, replies, and NEW tcp to the peer-tree port of each cell from wg0, plus
#    (only when BORG_MONITOR_IPS is set) NEW tcp from wg0 to each cell's console port from those addresses.
#  - FORWARD DROP; IPv6 disabled (sysctl) and dropped.
# The node has no capabilities, so it cannot change any of this or add a route.
#
# Environment: WG_ENDPOINT host:port, WG_SERVER_PUBKEY, WG_ADDRESS (10.99.0.2/24), WG_MTU,
#   WG_INTERNAL_PREFIX (e.g. 10.213.79.), WG_DB_IP, BORG_PORT, NODE_UID, WG_DNS (info only);
#   optional BORG_CELL, BORG_CELLS (several cells on one gateway) and BORG_MONITOR_IPS (see monitor-rules.sh)
set -eu
umask 077
: "${WG_ENDPOINT:?}" "${WG_SERVER_PUBKEY:?}" "${WG_ADDRESS:?}" "${WG_INTERNAL_PREFIX:?}" "${WG_DB_IP:?}"
EP_IP="${WG_ENDPOINT%:*}"; EP_PORT="${WG_ENDPOINT##*:}"
MTU="${WG_MTU:-1380}"
NODE_UID="${NODE_UID:-10001}"
FWMARK=0x1ce51820   # wireguard marks its own encapsulated packets; the node (no CAP_NET_ADMIN) cannot set a socket mark
D=/run/wg
mkdir -p "$D"

# ---- 1. the private key: normalised copy (BOM/CRLF/blank removed) in tmpfs, mode 0400 ----
if [ "$(head -c3 /run/secrets/wg_key | od -An -tx1 | tr -d ' \n')" = efbbbf ]; then tail -c +4 /run/secrets/wg_key; else cat /run/secrets/wg_key; fi \
  | tr -d '\r\n\t ' > "$D/key"
chmod 0400 "$D/key"
[ "$(wc -c < "$D/key")" -eq 44 ] || { echo "[wg-gw] FATAL: WG_KEY_FILE is not a 44-character WireGuard key (set WG_KEY_FILE in .env)"; exit 78; }
echo "[wg-gw] key mode $(stat -c %a "$D/key") uid $(stat -c %u "$D/key") (value never printed)"

# ---- interfaces ----
UP_DEV=$(ip -o -4 route show default | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')
UP_GW=$(ip -o -4 route show default | awk '{for(i=1;i<=NF;i++) if($i=="via"){print $(i+1); exit}}')
INT_DEV=$(ip -o -4 addr show | awk -v p="$WG_INTERNAL_PREFIX" 'index($4,p)==1 {print $2; exit}')
[ -n "$UP_DEV" ] && [ -n "$UP_GW" ] || { echo "[wg-gw] FATAL: no uplink default route"; exit 78; }
[ -n "$INT_DEV" ] || { echo "[wg-gw] FATAL: no interface in ${WG_INTERNAL_PREFIX}0/24"; exit 78; }
[ "$UP_DEV" != "$INT_DEV" ] || { echo "[wg-gw] FATAL: uplink and internal interface are the same"; exit 78; }
echo "[wg-gw] uplink $UP_DEV via $UP_GW, internal $INT_DEV, endpoint $EP_IP:$EP_PORT"

# ---- 2. egress lock (before any tunnel exists) ----
ipt() { iptables "$@"; }
ipt -P INPUT DROP; ipt -P OUTPUT DROP; ipt -P FORWARD DROP
ipt -F; ipt -X 2>/dev/null || true
# OUTPUT
ipt -A OUTPUT -o "$UP_DEV" -p udp -d "$EP_IP" --dport "$EP_PORT" -m mark --mark "$FWMARK" -j ACCEPT
ipt -A OUTPUT -o "$UP_DEV" -m owner --uid-owner "$NODE_UID" -j DROP
ipt -A OUTPUT -o lo -j ACCEPT
ipt -A OUTPUT -o wg0 -j ACCEPT
ipt -A OUTPUT -o "$INT_DEV" -p tcp -d "$WG_DB_IP" --dport 3306 -j ACCEPT
ipt -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
# INPUT
ipt -A INPUT -i lo -j ACCEPT
ipt -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
# the peer port of each cell (BORG_CELLS, or BORG_CELL + BORG_PORT) and, optionally, its console port from the
# addresses in BORG_MONITOR_IPS only (monitor-rules.sh)
. "$(dirname "$0")/monitor-rules.sh"
peer_rules || exit 78
monitor_rules
# IPv6: disabled by sysctl in compose; belt and braces
ip6tables -P INPUT DROP 2>/dev/null && ip6tables -P OUTPUT DROP && ip6tables -P FORWARD DROP || echo "[wg-gw] note: ip6tables not available (IPv6 is disabled by sysctl)"
echo "[wg-gw] egress lock in place"

# ---- 3. wg0: kernel module if the host has it, else userspace wireguard-go ----
if [ "${WG_FORCE_USERSPACE:-0}" != 1 ] && ip link add wg0 type wireguard 2>/dev/null; then
  MODE=kernel
else
  [ -c /dev/net/tun ] || { echo "[wg-gw] FATAL: no wireguard kernel module and no /dev/net/tun"; exit 78; }
  wireguard-go wg0 >/dev/null 2>&1 || { echo "[wg-gw] FATAL: wireguard-go failed"; exit 1; }
  MODE=userspace
  i=0; while ! ip link show wg0 >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 50 ] || { echo "[wg-gw] FATAL: wg0 did not appear"; exit 1; }; sleep 0.2; done
fi
echo "[wg-gw] wireguard mode: $MODE"
wg set wg0 private-key "$D/key" fwmark "$FWMARK" peer "$WG_SERVER_PUBKEY" endpoint "$WG_ENDPOINT" allowed-ips 0.0.0.0/0 persistent-keepalive 25
ip addr add "$WG_ADDRESS" dev wg0
ip link set wg0 mtu "$MTU" up

# ---- 4. routes: endpoint via the uplink, everything else via wg0; the internal subnet stays connected ----
ip route replace "$EP_IP/32" via "$UP_GW" dev "$UP_DEV"
ip route replace default dev wg0
echo "[wg-gw] routes:"; ip route show | sed 's/^/[wg-gw]   /'
echo "[wg-gw] rules:";  iptables -S | sed 's/^/[wg-gw]   /'
wg show wg0 | grep -v -i 'private' | sed 's/^/[wg-gw]   /'

trap 'exit 0' TERM INT
# stay up; leave (and let Docker restart us) if the interface disappears
while :; do
  sleep 20 & wait $!
  ip link show wg0 >/dev/null 2>&1 || { echo "[wg-gw] wg0 vanished, exiting"; exit 1; }
done
