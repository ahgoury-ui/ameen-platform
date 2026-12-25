# 0030 — The outbound guard for connectors

Date: 2026-12-25. Work package: WP06.

The model gateway's guard (0024) checks names against the operator's list. Connector addresses are in tenant configuration, so this guard checks where a name leads.

- **Schemes.** `https` only. Credentials in an address are refused.
- **Resolve, check all, pin.** The host is normalised the way the URL standard reads it (so `2130706433`, `0x7f.1` and `127.1` are `127.0.0.1`). Names that never mean a public host (`localhost`, `*.local`, `*.internal`, single labels and similar) are refused without a look-up. Otherwise the name is resolved once and **every** address it resolves to must be public. The first is pinned: the connection goes to that address.
- **Public** is an allow-list, not a block-list. IPv4: everything outside the special ranges (private, loopback, link-local with the metadata address, carrier-shared, documentation, benchmarking, multicast, reserved). IPv6: only `2000::/3` without its special parts; so IPv4-mapped and IPv4-compatible addresses, NAT64, 6to4, unique-local, link-local and loopback are all refused.
- **No redirects.** A 3xx answer is refused. The refusal carries the status inside (never to the caller), as the refusal of an answer over the size bound does, so that a connector can tell a write that was taken from one that was not (0029). **Bounded** size and time; the request is aborted at the bound.
- **Only what the guard checked can be sent to**: `send` takes the object `check` returned, and nothing else.
- **Operator's exceptions.** `createOutbound({ allow: [{ origin, tenants? }] })` permits an exact `scheme://host:port`, private or plain, for all tenants or the listed ones. This is how a system on an internal network is reached. The list is given once, at composition. No tenant setting, binding, connector definition or argument is read for it.
- **Databases** use the same check (`checkHost`): the connection address from the secret must be public, or listed; an unencrypted connection always needs an entry.

**`node:http` instead of `fetch`.** `fetch` cannot be told which address to connect to, so a name could resolve differently between check and connection. The transport (`createNodeTransport`) uses `node:http` and `node:https` with the look-up replaced by the pinned address; the name is still what the certificate is checked against. The boundary rules restrict `express` and `node:crypto`, not these modules. Transport and resolver are ports of the guard: tests inject both, and one test file runs against a real listener on 127.0.0.1, reached through an operator entry.

**Known limits.** The guard does not see what a public host does with a request (a public proxy that forwards inside is not caught). A system reached through an operator entry is trusted with the address it has. The model gateway and the key-set fetcher of identity still use their own guards; putting them on this one is for the composition root (WP09) to decide.
