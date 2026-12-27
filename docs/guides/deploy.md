# Deploy

One image for every topology, and two recipes for one machine. Decisions [0097](../decisions/0097-documents-are-read-where-there-is-no-network.md) to [0100](../decisions/0100-one-machine.md). What the settings mean is in the guide [Server](server.md).

## The image

```
docker build -f deploy/docker/Dockerfile -t ameen .                    # packs with the development key: no production
docker build -f deploy/docker/Dockerfile --build-arg PACKS=release --build-arg PACK_KEY_ID=<id> --secret id=pack_key,src=<private key> -t ameen .
npm run test:image                                                     # builds one and tries it, with podman or docker
```

It runs as a user without rights (`65532:0`, or any other of group 0), with a file system that is only read. `ROLE=all|edge|worker` says what it does. Give it `--read-only --cap-drop ALL --security-opt no-new-privileges`.

| Command | |
|---|---|
| `tools/serve.mjs` | the server; what the image does by itself |
| `tools/serve-reader.mjs` | reads documents, where there is no network |
| `tools/migrate.mjs` | brings the schema up to date, as the owner of the tables ([store](store.md#migrations)) |
| `tools/probe.mjs /readyz` | ready or not, by its exit code; also `/livez` |
| `tools/make-signing-key.mjs` | makes the key that receipts are signed with |
| `tools/verify-ledger.mjs` | checks an exported ledger |

**Health:** `/livez` for liveness, `/readyz` for readiness. **Stopping:** `SIGTERM`, and then more time than `SHUTDOWN_GRACE_MS` and what follows it: with the default of 25 seconds, 60.

## The key of a release

Once, on a machine of the owner's:

```
npm run make:pack-key -- --private <file outside the repository> --public pack-keys.json
```

Neither file may be there before, and either both are made or none. The private one can be read by you alone (on Windows, by whoever may read its directory) and is never printed: put it into the secret store of whoever builds releases, and delete it. Do not make it by sending the output of a command into a file. `pack-keys.json` begins with the `id` of the key, which is `PACK_KEY_ID` of the build: a build does not notice by itself that a secret is another one. Publish `pack-keys.json` with the release. Each operator names it in `PACKS_TRUSTED_KEYS`. An image without a key of its own does not start in production, and one that is signed with the development key is never made to.

For a new key, add its public half to the list `keys` in the file of trusted keys on every node, bring the release that is signed with it, and then take the old one out.

## The reader of documents

Documents and pages are written by strangers. `tools/serve-reader.mjs` reads them where there is no network, no secret and a limit on memory, and the server speaks with it over a socket that is a file:

| Variable | |
|---|---|
| `READER_SOCKET` | the path, the same for the server and the reader |
| `READER_MODELS` | the reader's directory with the files pictures are read with (`npm run models:fetch`). The operator's setting `knowledge.pictures.models` must name something and is not looked at |
| `READER_AT_ONCE` | how many it reads at the same time, 3 by default. Leave memory for each: `knowledge.reading.memoryMb`, and 1 GB for a picture |

It does not start where there is a network or no limit on memory, and says which. When it is not there, documents wait or are refused with `reader_unavailable`; customers are answered as before. With it, web addresses are read by default; `"knowledge": { "addresses": false }` says no.

In production the server does not start without it, unless `READ_WITHOUT_WALLS=accept` takes the risk by name ([server](server.md)).

## One machine with Compose

Needs Docker with Compose, or Podman (see below), and 5 GB of memory.

```
cd deploy/compose
cp .env.example .env                       # the image with its digest, the hosts, the provider of the models
AMEEN_IMAGE=<image@digest> sh prepare.sh   # makes the secrets, once
install -m 0644 <public keys of the release> config/pack-keys.json
```

Then write the key of the model provider into `secrets/model-key` (`chmod 0444`), look through `config/model-routes.json`, and fill in `config/settings.json`: `consoleHost`, and **`platformIssuers`, which is empty**. Until it names where the operator's staff sign in, nobody can sign in to the operator's console and no tenant can be made: [control plane, "Set it up"](control-plane.md#set-it-up). Then:

```
docker compose up --detach
docker compose logs --follow server
```

`MODEL_FIRST_START` is for the first start only ([model gateway](model-gateway.md#bringing-in-a-new-model)): take it out afterwards. Caddy gets the certificates by itself; every host in `AMEEN_HOSTS` must lead to this machine, and ports 80 and 443 must be open. Tenants and staff are made in the operator's console, at `consoleHost`.

**With Podman** give `ENGINE=podman` to `prepare.sh`, and write `podman compose` where `docker compose` stands here. That command starts a Compose program that has to be installed beside Podman. The recipe was tried with Docker's Compose against the socket of Podman, and not with `podman-compose`.

**A first start that was cut off** while the database was being made leaves a directory that is neither empty nor complete, and the roles of the database are missing: `migrate` ends with a refused password or an unknown role. As long as nothing was ever kept in it, make it again. This deletes the database:

```
docker compose down
docker volume rm ameen_postgres
docker compose up --detach
```

**A new release:** change `AMEEN_IMAGE`, then `docker compose up --detach`. The schema is brought up to date first; the server stops in order and requests wait meanwhile. If `migrate` fails, the new server is not started: put the image before back into `AMEEN_IMAGE` and run `docker compose up --detach --no-deps reader server`. What was applied stays, and the next attempt goes on from there; the release before runs with it ([store](store.md#migrations)).

**Keep `secrets/` safe and apart from the data.** Without `signing-key`, new receipts are signed with another key, and without `owner-password` nobody changes the schema.

If the network `172.30.41.0/24` is taken on your machine, change it in three places of `compose.yaml`: the subnet with its range, Caddy's address and `TRUSTED_PROXIES`.

## One machine with systemd and Caddy

Needs systemd 251 or later (`systemctl --version`; the units name the directory of their secrets with `%d`, which came with it), Node 24 and Caddy 2 from its own package.

```
npm ci && npm run typecheck && npm run build:console
release=$(mktemp -d)                       # an empty directory, each time
node tools/assemble-image.mjs "$release"
node tools/sign-packs.mjs --release --key <private key> --key-id <its id> --root "$release"
sudo sh deploy/vm/install.sh "$release" "$(command -v node)"
sudo install -m 0644 <public keys of the release> /etc/ameen/pack-keys.json
```

Look through `/etc/ameen`: the key of the model provider goes into `secrets/model-key`, the hosts into `caddy.env`, and `settings.json` needs `consoleHost` and **`platformIssuers`, which is empty**: until it is filled in nobody can sign in to make a tenant ([control plane, "Set it up"](control-plane.md#set-it-up)).

Data is in `/var/lib/ameen/ameen.db`. For PostgreSQL make the roles as the guide [Store](store.md#postgresql-roles) says, set `STORE=postgres` in `ameen.env`, write the two addresses into `secrets/service-url` and `secrets/owner-url`, and bring the schema up to date **before the first start**:

```
sudo systemctl start ameen-migrate         # with PostgreSQL only
sudo systemctl enable --now ameen-reader ameen
sudo install -D -m 0644 deploy/vm/caddy-ameen.conf /etc/systemd/system/caddy.service.d/ameen.conf
sudo install -m 0644 deploy/caddy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl daemon-reload && sudo systemctl restart caddy
```

**A new release** is built, installed, then migrated, then started, in this order. Fetch its source first, and build it into a directory of its own: `$release` of the first install still names the old one.

```
npm ci && npm run typecheck && npm run build:console
release=$(mktemp -d)                       # a new one, not that of the last release
node tools/assemble-image.mjs "$release"
node tools/sign-packs.mjs --release --key <private key> --key-id <its id> --root "$release"
sudo sh deploy/vm/install.sh "$release" "$(command -v node)"
sudo systemctl start ameen-migrate         # with PostgreSQL only
sudo systemctl restart ameen-reader ameen
```

`install.sh` lets `/opt/ameen/current` lead to the new release and `/opt/ameen/previous` to the one before. The server that runs is still the old one until the restart.

**When the migration fails, or to go back:** do not restart yet, because `current` leads to the new release already, and a restart of the machine would start it. Let it lead back first:

```
sudo ln -sfn "$(readlink /opt/ameen/previous)" /opt/ameen/current
sudo systemctl restart ameen-reader ameen  # only where the new release was started
```

Migrations that were applied stay, and the release before runs with them ([store](store.md#migrations)): one release back, and no further. `journalctl -u ameen-migrate` names the statement that failed. When the cause is gone, install the release again and go on with the migration. With SQLite the server changes the schema itself when it starts.

`previous` is the release installed before, whether it worked or not: after installing two faulty ones in a row, name the last good one under `/opt/ameen/releases` yourself. Going back changes neither the Node program nor the units, which stay those of the newer release.

Old releases under `/opt/ameen/releases` are yours to remove, except the two that are named.

## Limits of the recipes

- **Local users of the machine.** With systemd the server listens on `127.0.0.1` and believes what comes from there about the client's address and host (`TRUSTED_PROXIES`). Every user and program of the machine can connect there and write those headers. Give nobody else an account on it, and run nothing else on it that strangers can steer.
- **Every client as one address.** An engine without root, and some with it, hand connections on under an address of their own. Caddy then sees one client, limits for each address count all of them together, and the ledger names that address. Look at the address Caddy logs or the server records for a request from outside before you rely on it; with Podman, a network mode that keeps the source address, or a run as root, helps.
- **Podman after the machine was started again.** Podman has no service that starts containers by itself. `restart: unless-stopped` needs `podman-restart.service` or units of your own, and without root also `loginctl enable-linger`. It was not tried.
- **SELinux.** Where it is on, containers may not read the directories of the recipe (`config`, `models`, `postgres`, `caddy`, `secrets`). Give the mounts of `compose.yaml` the option `z` (`:ro,z`), and label `secrets` yourself, because Compose hands secrets over in another way than mounts. The files are as they were made for a machine without it.

## Not there yet

Scripts for backup and restore, the chart for a cluster, the modules for clouds, and a workflow that publishes a release. Until the first of them is there, make copies of the database by its own means, and do not rely on one you have not restored.

## Trying the recipes

```
node tools/test-compose.mjs --image <image> --keys <public keys>
node tools/test-vm.mjs --image <image> --keys <public keys>        # needs a privileged container
```

Each brings its recipe up in a copy, tries it and removes it. **Tried:** Compose from `prepare.sh` to a second start, with PostgreSQL and behind Caddy; systemd with `install.sh`, SQLite, Caddy in front, a second release and the way back. **Not tried:** certificates of real hosts (Caddy signs its own for `localhost`); PostgreSQL and `ameen-migrate` under systemd; Caddy's own package, of which only the program is taken; a machine that is started again; a migration that fails; a sign-in to the console.
