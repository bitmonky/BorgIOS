# Getting a BorgIOS node running in Docker

What a Docker node needs from its environment, and how to tell it is working. This is an outline, not a
recipe: hand it to an AI agent and work out the details for your machine and your hosting.

---

## 1. What you are setting up

A BorgIOS node is a small server that other nodes talk to. The Docker setup in this folder runs one inside
containers, together with its database, so nothing is installed on the host apart from Docker.

For the network to accept a node, three things must be true: it has a **stable public address**, other nodes
can **reach it**, and its address is on the maintainer's **whitelist**. A node on a home connection can get a
stable public address from a small cloud server that passes traffic through. That server is the "relay" in
this guide. A node on a public server needs no relay.

```
other nodes  <-->  public address  <-->  (relay)  <-->  node in Docker
```

BorgIOS is alpha: use a throwaway identity and no real funds.

## 2. How to use this guide

Give it to your AI agent and say what you have (a laptop, a cloud account, neither). Ask it to explain each
step in plain words and to check with you before changing anything. You do the browser logins and make the
decisions.

Habits that keep it smooth:

* **Check before changing accounts, firewalls or security settings**, and note what changed and how to undo it.
* **Keep secrets out of chat.** Passwords, one-time codes and private keys stay out of the conversation.
* **Save the current firewall rules before replacing them.** Some clouds replace the whole list on update.
* **Open only what is needed**, to the peers that need it.
* **Read the provider's terms** before running a relay, since it forwards traffic.
* **One relay carries one node.** The network tells nodes apart by address and port.

## 3. What the network needs from a node

* A node is identified by its **public IP address and a fixed port** (13350 for the storage cell).
* A root node accepts a join only from an address on its **whitelist**. Ask the maintainer to add the public
  address for the cell being joined. With a relay, that is the relay's address, not the home address.
* Peers answer a node's questions by **connecting back to it**, one new connection each. Other nodes must be
  able to reach the node, and the node must see each peer's **real address**. If every peer appears to come
  from one address, the node ignores the replies and concludes it is alone.
* The node learns its peers from a **node list** the maintainer publishes.
* Without a list the node refuses to start, and it stops rather than becoming a lone network of its own.

## 4. What the environment must provide

1. **A stable public IPv4 address.** Traffic from the node leaves from it; traffic for the node arrives on it.
2. **Inbound TCP on the cell port from the known peers** (the addresses in the node list), delivered to the
   node **with their real source addresses** and no rewriting.
3. **Outbound traffic from the same address**, so the network sees the whitelisted address.
4. **Isolation.** The node cannot reach the cloud provider's private network or metadata service, nothing
   else is exposed, and nothing is published on the host.
5. **An encrypted tunnel** between the machine and the public address when it sits behind a home router. Its
   key stays out of images, repositories and chat. Not needed on a public server.
6. **The maintainer has whitelisted the public address.**

## 5. Routes

**A. Node on a public server.** No relay, no tunnel. Any small VM with a public address works. The compose
file has no profile for it yet, so it needs a little adapting.

**B. Home or laptop machine plus a personal relay.** A small cloud VM with a static public address runs an
encrypted tunnel. It forwards the cell port from known peers to the node and sends the node's outbound
traffic out through its own address. This needs a cloud account, a way to log in to it, and a few firewall
rules on the VM and on the provider's side. Free-tier VMs can be small or on older images, so check what the
plan provides. A relay operator can see the tunnel's traffic, so each person runs their own.

**C. Home network with a forwarded port.** If the router can forward a port and the address is stable, no
relay is needed. Many home connections change address or block inbound traffic, so check first.

## 6. Settings the Docker profile reads

Set these in a private, git-ignored settings file next to the compose file. The key file, endpoint and relay public key have no default and must be set.

| Name | What it is |
|---|---|
| `WG_KEY_FILE` | Path on the host to the node's tunnel private key. Keep it outside the repository. |
| `WG_ENDPOINT` | The relay's public address and tunnel port: `<RELAY_PUBLIC_IP>:<tunnel port>`. |
| `WG_SERVER_PUBKEY` | The relay's tunnel public key. Not secret. |
| `WG_ADDRESS` | The node's address inside the tunnel. Must match the relay's tunnel network. |
| `WG_MTU` | Tunnel packet size. The default is usually fine; lower it if large transfers stall. |
| `BORG_NODE_LIST_URL` | The maintainer's published node list for the cell, `<NODE_LIST_URL>`. Empty means the node will not start. |
| `BORG_CELL` | Which cell to run. `shardTreeCell` (storage) by default. |
| `BORG_PORT` | The cell's peer port. 13350 for storage. |
| `BORG_CELLS` | Optional. Several cells behind the one gateway, for example `shardTreeCell,cronoTreeCell`: the gateway then admits each cell's peer port. Empty means the single `BORG_CELL`. |
| `BORG_TIME_NODE_LIST_URL` | Optional second cell (profile `wg-time`, service `node-wg-time`, the time cell `cronoTreeCell`, peer port 13396). The maintainer's node list for that cell. Empty means it will not start. |
| `BORG_STORE_CAP_GB` | Soft limit on stored shards, in GB (default 5). It can overshoot briefly. |
| `BORG_I_UNDERSTAND_NO_REAL_FUNDS` | Set it to confirm that no real money is involved. |
| `BORG_RETRY_S` | Seconds between join attempts (default 60). |
| `BORG_JOIN_GRACE_S` | How long the node may sit alone before stopping (default 90). |
| `BORG_TRACE_PEERS` | Logs each peer request with its source address. Useful while checking the setup. |

## 7. How to tell it is working

* **The tunnel is up.** Both ends have completed a handshake recently.
* **The world sees the right address.** An outside service reports the node's traffic as coming from the
  public address given to the maintainer.
* **The node list is accepted.** The node's log shows the list loaded and the listed nodes reachable.
* **Replies arrive from the real peers.** With peer tracing on, inbound replies show the peers' own addresses.
* **The join result makes sense.** Early attempts usually report that the address is not whitelisted
  (`UKNOWN_NO_SOUP_4U`): ask the maintainer. Once it is added, a later attempt joins and the status becomes
  **online**.
* **Isolation holds.** From the node, private ranges and the metadata address do not answer, nothing is
  published on the host, and the key appears in no image.

## 8. If something is off

| What you see | Likely cause | Where to look |
|---|---|---|
| The node says it is alone and stops | Replies never reach it, or all peers look like one address | Is the cell port allowed through the provider's firewall? Do replies show real peer addresses? |
| Inbound counters stay at zero | Blocked at the provider's firewall | The provider-side firewall rule for the cell port |
| Peers all appear as one address | Something rewrites source addresses (a proxy or port forwarder) | Translate the destination only, not the source; no forwarding proxy |
| A firewall rule has no effect | It sits after a final "reject" rule, or was added in the wrong order | Rule order on the relay |
| Existing cloud rules disappeared | The update replaced the whole list | Restore from the copy saved first |
| Rules match on the wrong process | Owner-based matching does not work with the kernel tunnel | Use packet marks instead |
| Node broken after the gateway restarted | The node shares the gateway's network | Restart the node too |
| Other profiles vanished | `down` removes everything it manages | Bring only the needed profile down |
| The node drops now and then | The machine sleeps or restarts | Power and update settings; a start-at-sign-in task |
| A cloud login page fails | Its redirect goes to a local address | Finish the login in the same browser on the same machine |
| The relay struggles | Very small VM memory | Check memory and swap |

## 9. Keeping it running

Aim for: containers restart after a crash, Docker starts at sign-in, the node restarts when its gateway does,
and the machine does not sleep while plugged in.

## 10. Asking the maintainer to whitelist

Say which address to whitelist and for which cell, and what the log shows. For example: "Please whitelist
<RELAY_PUBLIC_IP> for the storage cell. The root answers `UKNOWN_NO_SOUP_4U`." The time cell is a separate
network with its own roots, so it needs its own request, naming the cell (`cronoTreeCell`, port 13396).

## 11. When to pause

Stop and ask if anything requests real money, keys or seed phrases; a secret would have to be pasted into
chat; a change could lock you out of your own server; or the logs show something unfamiliar.
