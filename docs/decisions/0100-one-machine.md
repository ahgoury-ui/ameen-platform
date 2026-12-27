# 0100 — One machine: Compose, and systemd with Caddy

Date: 2026-12-28. Work package: WP14, part A.

**Decision.** Two recipes. `deploy/compose` has PostgreSQL, the schema, the reader, the server and Caddy as containers. `deploy/vm` runs the server and the reader under systemd, with Caddy from its own package, and keeps its data in SQLite or in a PostgreSQL the operator has. Both use the same `deploy/caddy/Caddyfile`.

- **Secrets are files, named by reference.** `prepare.sh` and `install.sh` make them once and never write over one. For Compose each is given to the containers that need it and to no other; the directory is closed to other users of the machine, while the files in it can be read, because the user in a container is none of the machine's. systemd hands them over itself (`LoadCredential`), so not even the user of the server can read the originals. None is in an environment, on a command line or in a file of this repository.
- **The server is not the owner of its tables.** A step of its own brings the schema up to date with the right to do so and ends. The server's role has no such right, and cannot leave out row-level security.
- **The database has no way out and no port on the machine.**
- **Caddy has a fixed address**, because the server trusts a proxy by its address (`TRUSTED_PROXIES`). The other containers get theirs from another part of the network. Without that the server itself was given Caddy's address, and Caddy did not start: found by the test.
- **`/readyz` and `/livez` are not for the world.** Caddy answers 404.
- Between two starts of the server Caddy holds requests for up to 20 seconds, so that an update of one machine is a pause and not a row of errors.

**Tried** by `tools/test-compose.mjs` and `tools/test-vm.mjs`, which do what an operator does, from the preparation on. The second starts a container with systemd in it. It needs the right to a privileged container, and there one thing is done by hand that a machine does when it starts (shared mounts).

**Limits.** One machine is one machine: when it is gone, so is the service. There is no script for backup and restore yet: until there is, neither recipe is for data that must not be lost. Certificates of real hosts were not tried, only Caddy's own.
