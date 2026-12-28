# 0108 — A lost question for a name

Date: 2026-12-28. Work package: WP14, part B2.

**What was seen.** In the cluster test a customer sometimes waited a little over five seconds for an answer during an update. A run made to find out why (eight clusters of kind at once, six updates in each, the packets written down) had one such wait in 48 updates: 5.3 seconds, of which 5.0 were a new connection to the database that asked for the database's name. The server asks for the addresses of both kinds (A and AAAA) in the same moment. The packets show the second question entering the node from the pod and never leaving it. DNS did not hear it, and the resolver of the system asks again after five seconds; then all went well.

It happens where a NetworkPolicy holds. Of 18,432 lookups by fresh pods of each kind:

| Pods | Lost |
| --- | --- |
| under the policies of the chart | 14, five seconds each |
| under no policy | 0 |
| only addresses of version 4 asked for | 21, five seconds each |
| `single-request-reopen` | 37, five seconds each |
| `single-request` | 22, five seconds each |
| `timeout:1`, `attempts:5` | 22, one second each |

So nothing that was tried prevents the loss, and the differences between the numbers mean little. kind's network plugin hands the first packets of pods under a policy to a program of its own; its counters name no dropped packet, so the exact place inside the node is not known.

**Decision.** Every pod of the chart has `dnsConfig` with `timeout:1` and `attempts:5`. A lost question then costs one second, and two in a row two.

- **Why five times.** The resolver hears a late answer to an earlier question for as long as it still asks. Five times one second is as long as its first wait was before, so a DNS that is slow but healthy is still heard; CoreDNS itself gives up asking others after five seconds. Tried in the image with a DNS that is late on purpose: answers after 1.5, 3.5 and 4.8 seconds all arrive, and with `attempts:2` the last two fail. The resolver takes no number above five.
- **What it costs.** An answer that takes between five and ten seconds was heard before and is now an error (seven seconds was tried). A slow DNS is asked up to five times in place of twice.
- **No switch, and no `single-request`:** it helped nothing.
- **The policies stay.** Without them nothing was lost, and nothing would be closed either.

**Not done: asking less often.** Each new connection of the pool asks for the name anew, and a pod that has just started opens several. The server could remember the address, but a managed database moves to another machine by changing what its name means, and a remembered address would keep the server at the old one. A lost question therefore still costs a customer a second now and then.

**Not known.** All of this was measured in kind, with its plugin only. Other network plugins and clusters of cloud providers were not tried; there the setting does no harm that we know of, but whether it is needed is open. Compose and the one machine have no such policies and are left as they are; that is reasoned and was not measured.
