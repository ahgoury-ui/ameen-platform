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

## One machine with Compose

Needs Docker or Podman with Compose (tried with version 5.8), and 5 GB of memory.

```
cd deploy/compose
cp .env.example .env                       # the image with its digest, the hosts, the provider of the models
AMEEN_IMAGE=<image@digest> sh prepare.sh   # makes the secrets, once
```

Then put the public keys of the release into `config/pack-keys.json` and the key of the model provider into `secrets/model-key` (`chmod 0444`), look through `config/settings.json` and `config/model-routes.json`, and

```
docker compose up --detach
docker compose logs --follow server
```

`MODEL_FIRST_START` is for the first start only ([model gateway](model-gateway.md#bringing-in-a-new-model)): take it out afterwards. Caddy gets the certificates by itself; every host in `AMEEN_HOSTS` must lead to this machine, and ports 80 and 443 must be open. Tenants and staff are made in the operator's console, at `consoleHost`.

**A new release:** change `AMEEN_IMAGE`, then `docker compose up --detach`. The schema is brought up to date first; the server stops in order and requests wait meanwhile.

**Keep `secrets/` safe and apart from the data.** Without `signing-key`, new receipts are signed with another key, and without `owner-password` nobody changes the schema.

If the network `172.30.41.0/24` is taken on your machine, change it in three places of `compose.yaml`: the subnet with its range, Caddy's address and `TRUSTED_PROXIES`.

## One machine with systemd and Caddy

Needs systemd 250 or later, Node 24 and Caddy 2 from its own package.

```
npm ci && npm run typecheck && npm run build:console
node tools/assemble-image.mjs /tmp/ameen
node tools/sign-packs.mjs --release --key <private key> --root /tmp/ameen
sudo sh deploy/vm/install.sh /tmp/ameen "$(command -v node)"
```

Look through `/etc/ameen`, put `pack-keys.json` there and the key of the model provider into `/etc/ameen/secrets/model-key`. Then:

```
sudo systemctl enable --now ameen-reader ameen
sudo install -D deploy/vm/caddy-ameen.conf /etc/systemd/system/caddy.service.d/ameen.conf
sudo install deploy/caddy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl daemon-reload && sudo systemctl restart caddy
```

Data is in `/var/lib/ameen/ameen.db`. For PostgreSQL make the roles as the guide [Store](store.md#postgresql-roles) says, set `STORE=postgres`, write the two addresses into `secrets/service-url` and `secrets/owner-url`, and run `systemctl start ameen-migrate` before each new release.

**A new release:** `install.sh` again, then `systemctl restart ameen-reader ameen`. To go back, let `/opt/ameen/current` lead to the directory before, and restart; schema changes allow one release back ([store](store.md#migrations)). Old releases under `/opt/ameen/releases` are yours to remove.

## Not there yet

Scripts for backup and restore, the chart for a cluster, the modules for clouds, and a workflow that publishes a release. Until the first of them is there, make copies of the database by its own means, and do not rely on one you have not restored.

## Trying the recipes

```
node tools/test-compose.mjs --image <image> --keys <public keys>
node tools/test-vm.mjs --image <image> --keys <public keys>        # needs a privileged container
```

Both do what is written above, in a copy, and remove it.
