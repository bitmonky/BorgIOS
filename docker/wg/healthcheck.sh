#!/bin/sh
# healthy = the egress lock is in place and a WireGuard handshake happened in the last 4 minutes
iptables -S OUTPUT | grep -q -- '-P OUTPUT DROP' || exit 1
hs=$(wg show wg0 latest-handshakes 2>/dev/null | awk '{print $2; exit}')
[ -n "$hs" ] && [ "$hs" -gt 0 ] && [ $(( $(date +%s) - hs )) -lt 240 ]
