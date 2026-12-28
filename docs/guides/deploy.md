# Deploy

One image for every topology, two recipes for one machine, and a Helm chart for clusters. Decisions [0097](../decisions/0097-documents-are-read-where-there-is-no-network.md) to [0100](../decisions/0100-one-machine.md), and [0103](../decisions/0103-the-closed-reader-in-a-cluster.md) and [0104](../decisions/0104-the-chart.md) for clusters. What the settings mean is in the guide [Server](server.md).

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
| `tools/backup.mjs`, `tools/restore.mjs` | [backup and restore](#backup-and-restore) |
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

**Keep `secrets/` safe and apart from the data**, above all `backup-key` and `signing-key`: [what is lost without them](#backup-and-restore).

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

Data is in `/var/lib/ameen/ameen.db`. For PostgreSQL make the roles as the guide [Store](store.md#postgresql-roles) says, set `STORE=postgres` in `ameen.env`, write the addresses of its three roles into `secrets/service-url`, `secrets/owner-url` and `secrets/backup-url` (the role `ameen_backup`; without it there are no backups), and bring the schema up to date **before the first start**:

```
sudo systemctl start ameen-migrate         # with PostgreSQL only
sudo systemctl enable --now ameen-reader ameen
sudo install -D -m 0644 deploy/vm/caddy-ameen.conf /etc/systemd/system/caddy.service.d/ameen.conf
sudo install -m 0644 deploy/caddy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl daemon-reload && sudo systemctl restart caddy
sudo systemctl start ameen-backup && sudo systemctl enable --now ameen-backup.timer
```

The last line makes a first backup and says so when it cannot (`journalctl -u ameen-backup`); only then is the nightly one switched on. `install.sh` says each time it runs when nobody makes backups. Bring them [to another place](#backup-and-restore).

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

## A cluster: Kubernetes and OpenShift

The chart is `deploy/helm/ameen`. It needs Kubernetes 1.30 or later (OpenShift 4.17), Helm, nodes with x86-64 or arm64, and a PostgreSQL of yours with the roles of the guide [Store](store.md#postgresql-roles): there is none in it.

Work in an empty directory outside of the repository, and copy `deploy` into it. Copy `deploy/helm/examples/kubernetes.yaml` to `values.yaml` and fill it in. On OpenShift give `deploy/helm/examples/openshift.yaml` as a second file: `--values values.yaml --values openshift.yaml`. The chart renders nothing until the image, the secrets, the way in, the network and the reader are decided, and says everything that is missing at once.

Put the addresses of the database for its three roles into the files `service-url`, `owner-url` and `backup-url`, the key of the model provider into `model-key` (one word where it needs none), and the public keys of the release into `pack-keys.json`. Make the other secrets once, and keep a copy of them [apart from the backups](#backup-and-restore):

```
umask 077
docker run --rm "$AMEEN_IMAGE" tools/make-signing-key.mjs > signing-key
for name in api-key-pepper backup-key; do openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$name"; done
kubectl create namespace ameen
kubectl label namespace ameen pod-security.kubernetes.io/enforce=restricted
kubectl --namespace ameen create secret generic ameen-database --from-file=service-url
kubectl --namespace ameen create secret generic ameen-database-owner --from-file=owner-url
kubectl --namespace ameen create secret generic ameen-database-backup --from-file=backup-url
kubectl --namespace ameen create secret generic ameen-keys --from-file=signing-key --from-file=api-key-pepper
kubectl --namespace ameen create secret generic ameen-backup --from-file=backup-key
kubectl --namespace ameen create secret generic ameen-model --from-file=model-key
```

A secret of the cluster can be read by whoever may read secrets in this namespace. Sealed secrets or an operator that fetches them from a vault can make the same objects. Then install, with `--set model.firstStart=adopt` or `empty` at the end for the first start on an empty database ([model gateway](model-gateway.md#bringing-in-a-new-model)):

```
helm install ameen deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m
```

**A new release** is a new `image.digest` in `values.yaml`, and:

```
helm upgrade ameen deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m
```

The schema is brought up to date first, by a job that alone has the right to; when it fails, no pod is changed, and `kubectl --namespace ameen logs job/ameen-migrate` says why. It may take nine minutes (`migrate.deadlineSeconds`), and Helm waits ten: for a large database raise both, and keep `--timeout` the longer one, or Helm gives up while the job goes on.

**A second try** removes the job of the first, also one that is still running, and starts another. Migrations that were finished stay; one that was cut off is taken back by the database and done from its beginning. After a first installation that failed, `helm uninstall ameen` comes before the second try.

**Where the database moves**, the job still runs under the network policies of the release before, and cannot reach the new address: put both into `network.database.to` with one upgrade, and change the address with the next.

After the job, each new pod is ready before an old one stops taking requests. `helm rollback ameen` goes back one release; migrations stay. A changed secret is read by new pods only: `kubectl --namespace ameen rollout restart deployment/ameen-server` (and `ameen-worker`).

| Value | |
|---|---|
| `reader.mode` | `closed`: a reader in each pod, to which the kernel gives no socket for a network. `none`: every document is refused. `accept-without-walls`: `READ_WITHOUT_WALLS=accept`. Each pod needs `reader.memory` beside `server.memory` |
| `server.split` | one kind of pod for requests and one for jobs, in place of one for both |
| `server.autoscaling.mode` | `auto`: only where the cluster measures. A tool that renders without asking the cluster, as GitOps does, must say `on` |
| `expose.kind` | `ingress` with `ingress.tlsSecret`; `route` for OpenShift, with the router's certificate; `tls-elsewhere`: only the Service, and something of yours in front has the certificates. Only the paths of customers and staff are let in, and health is not among them |
| `trustedProxies` | the addresses of the ingress controller, and no more than those. Without them every customer has its address. Whoever has an address in this list and calls through the controller can choose the address that limits and records go by, if the controller adds to `X-Forwarded-For`. Where its pods have no range of their own, have it write that header anew. The Routes for OpenShift say so to the router; behind a further proxy that ends TLS, every customer then has that proxy's address |
| `network` | who may reach the server, where the database is, and `alsoTo` for private systems and for the metadata address of a cloud's own sign-in. A peer that is everybody is refused, unless its place is named in `acceptEverybody`. Everything else is refused, **if the network plugin of the cluster keeps policies**: ask, and try it |
| `authority.configMap` | certificates of your own authority |
| `environment` | limits and a few other settings of the [kernel guide](kernel.md) |

**Backups:** `backup.enabled` writes one each night into a volume you made. Try it, and [carry the files away](#backup-and-restore):

```
kubectl --namespace ameen create job backup-now --from=cronjob/ameen-backup
```

To restore, stop every pod (`kubectl --namespace ameen scale deployment --all --replicas=0`; with autoscaling remove its object first), make an empty database with its roles, and run `tools/restore.mjs` [by hand](#restore) where the database can be reached. It was not tried from inside a cluster.

**Limits.** What the closed reader has less than on one machine is in decision [0103](../decisions/0103-the-closed-reader-in-a-cluster.md). On most clusters a document that fills the reader's memory ends the whole reader; its pod takes no requests until it is back: keep two pods. Only the plugin decides whether a policy is kept. Most ingress controllers send plain HTTP to HTTPS only when an annotation says so. `helm uninstall` leaves the job of the last migration, the secrets and the volume.

## Backup and restore

A backup is one encrypted file with everything the platform keeps: conversations, configuration, ledgers, receipts and documents with their originals. The server goes on serving while it is made. Decision [0101](../decisions/0101-backup-and-restore.md).

```
docker compose run --rm backup                       # Compose: into ./backups; put it into the machine's own timer
sudo systemctl enable --now ameen-backup.timer       # systemd: into /var/backups/ameen, each night at about 02:30
sudo systemctl start ameen-backup                    # systemd: now
```

**An installation with Compose from before there were backups** has no role for them: the roles are made only with a new database. Bring `deploy/compose` up to this release, and then, once:

```
AMEEN_IMAGE=<image@digest> sh prepare.sh             # makes backup-password, backup-url and backup-key
docker compose up --detach --wait postgres           # is started anew with the new secret
docker compose exec -T --user postgres postgres psql --set=ON_ERROR_STOP=1 --username=postgres --dbname=ameen <<'SQL'
\set backup_password `cat /run/secrets/backup-password`
CREATE ROLE ameen_backup LOGIN NOSUPERUSER BYPASSRLS PASSWORD :'backup_password' IN ROLE pg_read_all_data;
GRANT CONNECT ON DATABASE ameen TO ameen_backup;
SQL
```

- **How far behind.** What was written since the last backup is lost with the machine. With one each night that is up to a day and the length of a run. If that is too much, make them more often (`systemctl edit ameen-backup.timer`).
- **Carry them away.** A copy on the machine is lost with it. Bring each new file to another place, which nobody can change from this machine. Nothing here does that. The newest 14 stay (`BACKUPS_KEPT`). What a killed backup left (`.unfinished`) is removed by the first one that begins an hour later or more.
- **Watch it.** The program ends with 1 when it failed (`systemctl status ameen-backup`). Alert when the newest file at the other place is too old: that notices every kind of failure.
- **They hold customers' data.** Only the user who makes them can read the files, and nobody can without the key. A customer who was erased is still in older copies: delete copies when the time you promise for that is over.

**Keep these apart from the backups, and not only on this machine.** None is in a backup:

| Secret | Without it |
|---|---|
| `backup-key` | **no backup can ever be opened.** Changed: old files need the old one |
| `signing-key` | the ledgers and receipts of before do not verify any more, and a restore refuses all of them |
| `api-key-pepper` | every API key that was issued is worthless |
| the settings: `settings.json`, `model-routes.json`, `pack-keys.json`, `.env` (Compose) or `ameen.env` and `caddy.env` (systemd), and what you changed in `compose.yaml` or the units; the key of the model provider, secrets of tenants' systems | the server does not start, or does not reach them; they can be made or asked for again |

The passwords of the database can be new ones.

### Restore

Into a place where there is no database. On a new machine, install the same release or a later one first, put the secrets and settings back, and **do not start the server**: it would begin with an empty database, and the restore would refuse to go over it. Where a damaged database is still there, stop the server and move it away; do not delete it before the restore has succeeded.

```
# Compose
image=$(docker compose config --images postgres) && [ -n "$image" ] &&
  { ! docker volume inspect ameen_postgres_before >/dev/null 2>&1 || { echo "stopped, nothing was done: ameen_postgres_before is there already" >&2; false; }; } &&
  docker compose down &&
  docker run --rm --volume ameen_postgres:/from:ro --volume ameen_postgres_before:/to --entrypoint sh "$image" -c 'cp -a /from/. /to/ && sync && touch /to/copy-is-whole' &&
  docker volume rm ameen_postgres &&
  docker compose up --detach --wait postgres &&
  docker compose run --rm restore /backups/<file> &&
  docker compose up --detach

# systemd with SQLite; the file of the backup belongs to the user ameen
sudo systemctl stop ameen && sudo mkdir /var/lib/ameen-before && sudo sh -c 'mv /var/lib/ameen/ameen.db* /var/lib/ameen-before/' &&
  sudo systemctl start ameen-restore@<file> &&
  sudo systemctl start ameen
sudo journalctl -u 'ameen-restore@*' -n 40
```

Each step runs only when the one before it succeeded: **the server is not started after a restore that failed**, and the old database is still in the volume `ameen_postgres_before` or the directory `ameen-before`. On a new machine leave out the lines that copy, remove or move the old one: there is none. The copy needs as much room again. Remove it when the restored server has shown that all is there; it holds everything customers wrote.

**Where the copy itself was cut off** (no room, no power), the old database has not moved: it is still in `ameen_postgres`, and nothing was removed. Remove the part that was copied (`docker volume rm ameen_postgres_before`), make room, and begin with the whole block; `docker compose up --detach` brings the old server back meanwhile.

**To try the restore again**, with another backup or after a mistake is put right, do not repeat the lines that move the old database: it has been moved, and what stands in its place is empty.

```
docker compose run --rm restore /backups/<file> && docker compose up --detach              # Compose
sudo systemctl start ameen-restore@<file> && sudo systemctl start ameen                    # systemd
```

The whole block does nothing where `ameen_postgres_before` or `ameen-before` is there already, so that an old database that was kept is never overwritten. It can also be left from an earlier restore: look at what it holds before you remove it.

**To go back to the old database** with Compose. This removes the restored one, with everything written since; it stops where the old one is missing or was not copied to its end:

```
image=$(docker compose config --images postgres) && [ -n "$image" ] &&
  docker volume inspect ameen_postgres_before >/dev/null &&
  docker run --rm --volume ameen_postgres_before:/from:ro --entrypoint ls "$image" /from/copy-is-whole &&
  docker compose down && docker volume rm ameen_postgres &&
  docker run --rm --volume ameen_postgres_before:/from:ro --volume ameen_postgres:/to --entrypoint sh "$image" -c 'cp -a /from/. /to/ && rm /to/copy-is-whole' &&
  docker compose up --detach
```

Compose then remarks that it did not make the volume itself; it uses it all the same. With systemd, move the files back into `/var/lib/ameen`.

With PostgreSQL under systemd, make an empty database and its roles ([store](store.md#postgresql-roles)) in place of moving the file, and write the addresses into `secrets/service-url`, `secrets/owner-url` and `secrets/backup-url`.

**Every node must be stopped**, on every machine that uses this database, and not only the one where you work. One that still runs keeps its connections, or the old file, and goes on writing where nobody will look. Under systemd the restore refuses to begin while the server of its own machine runs; it cannot see others.

It says how many records each ledger holds and how many files were read. Compare the numbers with what you know: a ledger without a record is right only for a tenant that was never used. When anything is wrong it ends with 1, says what, and leaves the place as empty as it was. A restore that was cut off by a power failure leaves a database no server starts on, or a file `ameen.db.restoring`: remove it and begin again.

**Before the server starts again**, make again what the copy does not know: erasures and withdrawals of consent since then. The time is in the name of the file and in the platform's ledger (`store.restored`). Actions that were carried out in outside systems after it are not known here any more; receipts of that time cannot be looked up. Every node must be started anew.

**Damage.** `<ledger>: <finding>` means that the ledger was already damaged when the copy was made. Try an older one. If there is none, `--accept-damage tenant/<id>` after the file name (systemd: `RESTORE_OPTIONS`) lets this one through as it is; the tenant is then refused until two operators [recover its ledger](control-plane.md).

**What this proves.** Each ledger is unbroken, signed by your key and as long as the database itself remembered when the copy was made; each file is what was stored; and no rows belong to a tenant that is not in the list. It does not prove that nobody shortened a ledger before the backup and removed what the database remembered of its end, or removed a tenant with all it had: such a copy is sound in itself. Records after the last signed checkpoint can also be missing unseen. Only something kept elsewhere shows that: export the ledgers now and then, keep the exports where nobody can change them from this machine, and see that a restored ledger still contains them ([trust](trust.md)). A tenant that was being erased is named and not looked at.

**Practise.** Restore a copy onto another machine now and then, and read what it says. A backup that was never restored is a hope.

By hand, for other ways to run it: `node tools/backup.mjs <directory> [--keep <n>]` and `node tools/restore.mjs <file>`, with the variables of the server and `BACKUP_KEY_REF` (32 random bytes in base64url), and for PostgreSQL `STORE_URL_REF` with the role for backups, or, for a restore, `OWNER_URL_REF` beside it. A managed database has copies of its own, which can go back to any minute: use them, and this for a copy outside that provider.

## Limits of the recipes

- **Local users of the machine.** With systemd the server listens on `127.0.0.1` and believes what comes from there about the client's address and host (`TRUSTED_PROXIES`). Every user and program of the machine can connect there and write those headers. Give nobody else an account on it, and run nothing else on it that strangers can steer.
- **Every client as one address.** An engine without root, and some with it, hand connections on under an address of their own. Caddy then sees one client, limits for each address count all of them together, and the ledger names that address. Look at the address Caddy logs or the server records for a request from outside before you rely on it; with Podman, a network mode that keeps the source address, or a run as root, helps.
- **Podman after the machine was started again.** Podman has no service that starts containers by itself. `restart: unless-stopped` needs `podman-restart.service` or units of your own, and without root also `loginctl enable-linger`. It was not tried.
- **SELinux.** Where it is on, containers may not read the directories of the recipe (`config`, `models`, `postgres`, `caddy`, `secrets`). Give the mounts of `compose.yaml` the option `z` (`:ro,z`), and label `secrets` yourself, because Compose hands secrets over in another way than mounts. The files are as they were made for a machine without it.

## Not there yet

The modules for clouds, and a workflow that publishes a release.

## Trying the recipes

```
node tools/test-compose.mjs --image <image> --keys <public keys>
node tools/test-vm.mjs --image <image> --keys <public keys>        # needs a privileged container
npm run check:chart                                                # renders the chart; HELM and KUBECONFORM name the programs, or CHART_TOOLS=container
npm run test:cluster -- --image <name:tag> --keys <public keys> --here <address> --nodes <network>   # installs it on a cluster made for it
```

Each brings its recipe up in a copy, tries it and removes it. **Tried:** Compose from `prepare.sh` to a second start, with PostgreSQL and behind Caddy, a backup, and a restore after the database was gone; systemd with `install.sh`, SQLite, Caddy in front, a second release and the way back, a backup and a restore. **Not tried:** certificates of real hosts (Caddy signs its own for `localhost`); PostgreSQL and `ameen-migrate` under systemd; Caddy's own package, of which only the program is taken; a machine that is started again; a migration that fails; a sign-in to the console.
