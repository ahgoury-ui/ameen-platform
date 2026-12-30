# Deploy

One image for every topology, two recipes for one machine, and a Helm chart for clusters. Decisions [0097](../decisions/0097-documents-are-read-where-there-is-no-network.md) to [0100](../decisions/0100-one-machine.md), and [0103](../decisions/0103-the-closed-reader-in-a-cluster.md) and [0104](../decisions/0104-the-chart.md) for clusters, [0105](../decisions/0105-how-a-release-is-made.md) for releases and [0106](../decisions/0106-blue-and-green.md) for blue and green. What the settings mean is in the guide [Server](server.md).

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
| `tools/make-signing-key.mjs` | makes the key that receipts are signed with, and changes it: [signing](signing.md) |
| `tools/check-edge.mjs` | asks an edge whether it agrees keys with the hybrid group: [edge](edge.md) |
| `tools/make-wrapping-key.mjs` | makes the key that the keys of tenants are sealed under ([keys](keys.md)) |
| `tools/make-roles.mjs`, `tools/place-files.mjs` | make the roles of a managed database, and write files where none can be mounted ([clouds](clouds.md)) |
| `tools/verify-ledger.mjs` | checks an exported ledger |

**Health:** `/livez` for liveness, `/readyz` for readiness. **Stopping:** `SIGTERM`, and then more time than `SHUTDOWN_GRACE_MS` and what follows it: with the default of 25 seconds, 60.

## The key of a release

Once, on a machine of the owner's:

```
npm run make:pack-key -- --private <file outside the repository> --public pack-keys.json
```

Neither file may be there before, and either both are made or none. The private one can be read by you alone (on Windows, by whoever may read its directory) and is never printed: put it into the secret store of whoever builds releases, and delete it. Do not make it by sending the output of a command into a file. `pack-keys.json` begins with the `id` of the key, which is `PACK_KEY_ID` of the build: a build does not notice by itself that a secret is another one. `pack-keys.json` is published with the release ([below](#making-a-release)). Each operator names it in `PACKS_TRUSTED_KEYS`. An image without a key of its own does not start in production, and one that is signed with the development key is never made to.

For a new key, add its public half to the list `keys` in the file of trusted keys on every node, bring the release that is signed with it, and then take the old one out.

## Checking a release

A release is an image for x86-64 and arm64, a chart, and the files on its page. Everything is signed by the workflow of this repository at the tag of the version, and by nobody else. Check it before you install it, with `cosign` (3 or later), `helm`, `curl` and `sha256sum`. Say which release:

```
version=1.2.3
repository=<owner>/<repository>
```

Fetch its files into a directory of its own:

```
mkdir "ameen-$version" && cd "ameen-$version" &&
curl --fail --location --remote-name-all "https://github.com/$repository/releases/download/v$version/{SHA256SUMS,SHA256SUMS.sigstore.json,IMAGE,CHART,NOTES.md,pack-keys.json,sbom-linux-amd64.cdx.json,sbom-linux-arm64.cdx.json}"
```

Check them, the image and the chart. It ends at the first thing that does not hold, and the last line is there only when all of it does:

```
(
  set -eu
  check() { what=$1; shift; cosign "$what" --certificate-identity "https://github.com/$repository/.github/workflows/release.yml@refs/tags/v$version" --certificate-oidc-issuer https://token.actions.githubusercontent.com "$@" > /dev/null; }
  check verify-blob --bundle SHA256SUMS.sigstore.json SHA256SUMS
  sha256sum --check --strict SHA256SUMS
  at() { if [ -n "${own:-}" ]; then echo "$own$2@${1#*@}"; else echo "$1"; fi; }
  image=$(at "$(cat IMAGE)" "")
  chart=$(at "$(cat CHART)" /ameen)
  check verify "$image"
  check verify-attestation --type cyclonedx "$image"
  check verify-attestation --type slsaprovenance1 "$image"
  check verify "$chart"
  echo "$repository $version is whole and signed: $image"
)
```

Take the chart. It names the image by its digest:

```
helm pull "oci://$(cat CHART)" --untar --untardir deploy/helm
```

`IMAGE` is what Compose and the steps for a cluster call `<image@digest>`, `pack-keys.json` are the public keys of the release, and `sbom-….cdx.json` lists the parts of the image (CycloneDX). Compare `pack-keys.json` with that of the release before: when it is another key, the notes or the owner must say why. Read `NOTES.md` for the changes of the schema.

**A registry of your own.** Bring the image and the chart there with their signatures (`oras` 1.2 or later):

```
own=<your registry>/ameen
oras cp --recursive "$(cat IMAGE)" "$own" && oras cp --recursive "$(cat CHART)" "$own/ameen"
```

In the shell where `own` is said, the block above checks what is there now. Name it in `values.yaml` as `image: { name: <your registry>/ameen }`: the chart keeps the digest, and refuses another.

Your cluster can do this for each pod with a policy for signatures (Sigstore's policy controller, Kyverno). None is in the chart.

## Making a release

For the owner of the repository. Once, in the settings of the repository, and without them no release is made:

1. **Environment `release`:** "Required reviewers" with at least one person, and "Deployment branches and tags" with the one pattern `v*` for tags.
2. **The key of the packs** ([below](#the-key-of-a-release)): the private file as the secret `PACK_KEY` **of that environment**, and not of the repository, where every branch could read it. The public one as `deploy/release/pack-keys.json`, by a pull request.
3. **Rules** (Settings, Rules, Rulesets): nobody pushes to `main` past a pull request with green checks; and, active, for tags `v*`, "Restrict creations", "Restrict updates" and "Restrict deletions". **What customers check rests on the rule for tags:** whoever can make such a tag can have anything signed in the name of this repository, without anybody being asked. No release is made without it. Look yourself at its bypass list, which the workflow cannot see: you, and nobody who need not be there.
4. **The registry**, where it is not `ghcr.io/<owner>/<repository>`: the variables `RELEASE_IMAGE` and `REGISTRY_USERNAME`, and the secret `REGISTRY_PASSWORD` of the environment. The chart goes to `<image>/ameen`, so not Docker Hub, whose names have two parts. GitHub keeps a new package private: make the image and `ameen` below it public after the first release, or customers sign in.

Try it at any time with "Run workflow" of `release` on a branch: a rehearsal, which publishes nothing. With `sign_with: github` it signs as a release does, and Sigstore's public log keeps that for ever.

Then a tag on `main`:

```
git tag v1.2.3 <commit on main> && git push origin v1.2.3
```

You are asked twice: before the packs are signed, when the tests have passed, and before anything is published, when it was built, tried, scanned and signed. Look at the summary of the run before you agree the second time. Do it within five days. After that the scan is too old and what was signed is deleted: "Re-run all jobs" builds, scans and signs anew. Until then any signed-in user of GitHub can download it from the run (`signed`), because this repository is public.

- **A known weakness stops it** when it is high or critical and there is a corrected version. Bring that version; new bases are a new digest in the `Dockerfile`. To accept one for a while, add to `deploy/release/accepted-weaknesses.json` an entry with `id`, `package`, `reason` and `until` (at most 90 days ahead). When that day is over, no release is made until the entry is gone or decided anew.
- **It failed half-way:** "Re-run failed jobs" goes on with the same image. A complete run anew builds another image, and one that has its version already is never changed: make the next version.
- **A release that was wrong** is not taken back but followed by the next one.

### Letting GitHub deploy

For whoever wants that. The workflow `deploy`, started by hand on `main`, checks a release as above and then does one of two things. Both need the environment `production`, with a person who must agree, for the branch `main` alone.

- `cluster`: "A new release" [below](#a-cluster-kubernetes-and-openshift) for the release that serves, which it asks the cluster, with the front first where there is one, and nothing while two colours are there. With the variable `VALUES` (your `values.yaml`, without `image`) and the secret `KUBECONFIG` of the environment. Give it an account that may change this one namespace and nothing else, and reach the cluster from GitHub's machines. The first installation is yours.
- `gitops`, for a rolling update only and not for [blue and green](#blue-and-green), so without `front` in the values: a pull request to the repository Argo CD or Flux follows, which replaces one directory in it with the chart of the release. The chart names the image by its digest and holds the public keys of its packs, so the three always belong together. Your values stay in a file of your own beside that directory, without `image` (but for `image.name`) and without `packKeys`. Where that directory is not there yet, the first request makes it; it is never changed by hand. Variables `GITOPS_REPOSITORY`, `GITOPS_PATH` (the directory) and `GITOPS_BASE` (the branch, where it is not `main`), secret `GITOPS_TOKEN` with the right to push a branch and open a pull request there. It never writes to the branch the clusters follow. By hand, for any Git server, from a checkout of this repository:

```
node tools/release/gitops.mjs --repository <address> --path <directory in it> --base <branch> --release <directory of the release> --version <version>
```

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

**Traces, metrics and logs** for a collector of yours: guide [Telemetry](telemetry.md#switch-it-on).

**Keep `secrets/` safe and apart from the data**, above all `backup-key`, `wrapping-key` and `signing-key`: [what is lost without them](#backup-and-restore).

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

Traces, metrics and logs can go to [a collector](telemetry.md#switch-it-on). Data is in `/var/lib/ameen/ameen.db`. For PostgreSQL make the roles as the guide [Store](store.md#postgresql-roles) says, set `STORE=postgres` in `ameen.env`, write the addresses of its three roles into `secrets/service-url`, `secrets/owner-url` and `secrets/backup-url` (the role `ameen_backup`; without it there are no backups), and bring the schema up to date **before the first start**:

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

The chart is `deploy/helm/ameen`. It needs Kubernetes 1.30 or later (OpenShift 4.17), Helm 4, nodes with x86-64 or arm64, on your machine `kubectl`, `openssl` and Docker or Podman, and a PostgreSQL of yours with the roles of the guide [Store](store.md#postgresql-roles): there is none in it.

Work in the directory of a release that you [checked](#checking-a-release), with its chart in `deploy/helm/ameen` and its `pack-keys.json`; or, for an image of your own, in an empty one with a copy of `deploy`. Copy `deploy/helm/examples/kubernetes.yaml` of the repository to `values.yaml` and fill it in. **With the chart of a release take the block `image` out:** the chart names its image and refuses another. Only a registry of your own is named, `image.name`. On OpenShift give `deploy/helm/examples/openshift.yaml` as a second file: `--values values.yaml --values openshift.yaml`. The chart renders nothing until the image, the secrets, the way in, the network and the reader are decided, and says everything that is missing at once.

Put the addresses of the database for its three roles into the files `service-url`, `owner-url` and `backup-url`, the key of the model provider into `model-key` (one word where it needs none), and the public keys of the release into `pack-keys.json`. Name the image of the release, `export AMEEN_IMAGE=<image@digest>` (and `export ENGINE=podman` in place of Docker). Then make the other secrets, and keep a copy of them [apart from the backups](#backup-and-restore). Paste each block as a whole: it ends at the first step that fails. This one leaves nothing half made, and what is there already is kept:

```
(
  set -eu
  umask 077
  : "${AMEEN_IMAGE:?name the image of the release with its digest}"
  make() {
    name=$1; shift
    if [ -s "$name" ]; then return 0; fi
    "$@" > "$name.new" && [ -s "$name.new" ] || { rm -f "$name.new"; echo "$name could not be made" >&2; exit 1; }
    mv "$name.new" "$name"
  }
  random() { openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'; }
  make signing-key "${ENGINE:-docker}" run --rm "$AMEEN_IMAGE" tools/make-signing-key.mjs
  make wrapping-key "${ENGINE:-docker}" run --rm "$AMEEN_IMAGE" tools/make-wrapping-key.mjs
  make api-key-pepper random
  make backup-key random
)
```

Bring them into the cluster. Nothing is made when a file is missing or empty; if a later line fails, go on from that one:

```
(
  set -eu
  for name in service-url owner-url backup-url model-key signing-key wrapping-key api-key-pepper backup-key; do
    [ -s "$name" ] || { echo "$name is missing or empty: nothing was made" >&2; exit 1; }
  done
  kubectl create namespace ameen
  kubectl label namespace ameen pod-security.kubernetes.io/enforce=restricted
  kubectl --namespace ameen create secret generic ameen-database --from-file=service-url
  kubectl --namespace ameen create secret generic ameen-database-owner --from-file=owner-url
  kubectl --namespace ameen create secret generic ameen-database-backup --from-file=backup-url
  kubectl --namespace ameen create secret generic ameen-keys --from-file=signing-key --from-file=wrapping-key --from-file=api-key-pepper
  kubectl --namespace ameen create secret generic ameen-backup --from-file=backup-key
  kubectl --namespace ameen create secret generic ameen-model --from-file=model-key
)
```

Make the volume the backups go into, with room for fourteen of them; without it no backup is ever made. On another storage than the cluster's usual one, add `storageClassName`:

```
kubectl --namespace ameen apply --filename - <<'YAML'
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: ameen-backups }
spec: { accessModes: [ReadWriteOnce], resources: { requests: { storage: 20Gi } } }
YAML
```

A secret of the cluster can be read by whoever may read secrets in this namespace. Sealed secrets or an operator that fetches them from a vault can make the same objects. Then install, with `--set model.firstStart=adopt` or `empty` at the end for the first start on an empty database ([model gateway](model-gateway.md#bringing-in-a-new-model)):

```
helm install ameen deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m
```

From here on the commands name the release that serves. It is `ameen` until you change colours ([blue and green](#blue-and-green)); say it once in each shell:

```
serves=ameen
```

**A new release** is its own directory with its chart and `pack-keys.json`, and your `values.yaml` copied into it (or a new `image.digest` in `values.yaml`), and then a rolling update. Where the release notes say that the new version signs in a form the one before cannot check, read [versions side by side](#versions-side-by-side) first:

```
helm upgrade "$serves" deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m
```

**With a front** ([blue and green](#blue-and-green)) the way in and the scaling are the front's, and an upgrade of `$serves` changes neither: a new host, a certificate or `server.autoscaling` would do nothing. Bring the front along first, with the same directory and `values.yaml`, also when only the values have changed. It goes on leading where it leads:

```
(
  set -eu
  leads=$(kubectl --namespace ameen get service ameen-front --output 'jsonpath={.spec.selector.app\.kubernetes\.io/instance}')
  helm upgrade ameen-front deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 5m --set "front.to=$leads"
)
```

When the upgrade of `$serves` ends with a conflict about `.spec.replicas`, the autoscaler of the front changed the number of pods while the migration ran. Migrations that were applied stay: run the same command again.

The schema is brought up to date first, by a job that alone has the right to; when it fails, no pod is changed, and `kubectl --namespace ameen logs "job/$serves-migrate"` says why. It may take nine minutes (`migrate.deadlineSeconds`), and Helm waits ten: for a large database raise both, and keep `--timeout` the longer one, or Helm gives up while the job goes on.

**A second try** removes the job of the first, also one that is still running, and starts another. Migrations that were finished stay; one that was cut off is taken back by the database and done from its beginning. After a first installation that failed, `helm uninstall ameen --namespace ameen` comes before the second try.

**Where the database moves**, the job still runs under the network policies of the release before, and cannot reach the new address: put both into `network.database.to` with one upgrade, and change the address with the next.

After the job, each new pod is ready before an old one stops taking requests. `helm rollback "$serves" --namespace ameen` goes back one release; migrations stay, and so does everything the newer version signed, which an older one may not be able to check ([versions side by side](#versions-side-by-side)). With a front, do not roll back, because that asks for the number of pods of that time: upgrade again, from the directory of the release before. After a restore it would go back to the release in which everything was stopped: name one from `helm history "$serves" --namespace ameen` that served. A changed secret is read by new pods only: `kubectl --namespace ameen rollout restart "deployment/$serves-server"` (and `$serves-worker`).

| Value | |
|---|---|
| `reader.mode` | `closed`: a reader in each pod, to which the kernel gives no socket for a network. `none`: every document is refused. `accept-without-walls`: `READ_WITHOUT_WALLS=accept`. Each pod needs `reader.memory` beside `server.memory` |
| `server.split` | one kind of pod for requests and one for jobs, in place of one for both |
| `reader.modelsClaim` | a volume claim of yours with the files pictures are read with (`npm run models:fetch`); only with `reader.mode: closed`. Every pod of the server mounts it: with `ReadWriteOnce` pods on a second node do not start, so give it `ReadOnlyMany` or `ReadWriteMany` |
| `server.autoscaling.mode` | `auto`: only where the cluster measures. Switched on in a release that runs, the cluster can go down to one pod for a moment: do it when little is asked. A tool that renders without asking the cluster, as GitOps does, must say `on` |
| `expose.kind` | `ingress` with `ingress.tlsSecret`; `route` for OpenShift, with the router's certificate; `tls-elsewhere`: only the Service, and something of yours in front has the certificates. Only the paths of customers and staff are let in, and health is not among them |
| `trustedProxies` | the addresses of the ingress controller, and no more than those. Without them every customer has its address. Whoever has an address in this list and calls through the controller can choose the address that limits and records go by, if the controller adds to `X-Forwarded-For`. Where its pods have no range of their own, have it write that header anew. The Routes for OpenShift say so to the router; behind a further proxy that ends TLS, every customer then has that proxy's address |
| `telemetry` | [the collector](telemetry.md#switch-it-on) of traces, metrics and logs. One in the cluster needs `network.collector` as well |
| `network` | who may reach the server, where the database is, and `alsoTo` for private systems and for the metadata address of a cloud's own sign-in. A peer that is everybody is refused, unless its place is named in `acceptEverybody`. Everything else is refused, **if the network plugin of the cluster keeps policies**: ask, and try it |
| `authority.configMap` | certificates of your own authority. After a change of them start the pods anew yourself, as after a changed secret |
| `environment` | limits and a few other settings of the [kernel guide](kernel.md) |

**Backups:** `backup.enabled` writes one each night into that volume. One that has not ended after three hours is ended (`backup.deadlineSeconds`). Try it now, and see that it says `holds everything`:

```
kubectl --namespace ameen create job backup-now --from="cronjob/$serves-backup"
```

**Carry them out** of the cluster. The image has no shell, so `kubectl cp` does not work; `backup.helper` starts a pod the files can be fetched from, until the next `helm upgrade` without it. Do not leave it on: with `ReadWriteOnce` it keeps the volume on its node, and a backup that runs on another waits until it is ended. This brings the newest one into the directory where you are, and compares it:

```
helm upgrade "$serves" deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m --set backup.helper=true
(
  set -eu
  umask 077
  inside() { kubectl --namespace ameen exec "deployment/$serves-backup-files" -- /nodejs/bin/node -e "$@"; }
  file=$(inside 'console.log(require("node:fs").readdirSync("/backups").filter((name) => name.endsWith(".backup")).sort().at(-1) ?? "")')
  [ -n "$file" ] || { echo "there is no backup" >&2; exit 1; }
  inside 'require("node:fs").createReadStream(process.argv[1]).pipe(process.stdout)' "/backups/$file" > "$file.new"
  there=$(inside 'require("node:fs").createReadStream(process.argv[1]).pipe(require("node:crypto").createHash("sha256").setEncoding("hex")).pipe(process.stdout)' "/backups/$file")
  here=$(openssl dgst -sha256 -r "$file.new" | cut -d ' ' -f 1)
  [ "$there" = "$here" ] || { rm -f "$file.new"; echo "$file did not arrive whole" >&2; exit 1; }
  mv "$file.new" "$file"
  echo "$file"
)
```

**Restore.** Read [Restore](#restore) first; it holds here as well. **Not while two colours are there:** the other one would go on writing. Remove it first. Every pod is stopped by the chart and not by `kubectl scale`, which a later `helm upgrade` would undo or refuse. No backup begins meanwhile, and the schema is left alone:

```
helm upgrade "$serves" deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m --set stopped=true --set backup.helper=true --force-conflicts
kubectl --namespace ameen wait --for=delete pod --selector 'app.kubernetes.io/component in (server,worker)' --timeout=120s
```

A backup that was running goes on: wait until `kubectl --namespace ameen get jobs` shows it ended, or its connection keeps the database from being renamed. Until you come back, every `helm upgrade` needs `--set stopped=true`: one without it starts servers on the empty database, and the restore then refuses that place.

On a new cluster this is `helm install` with the same words, and the file goes into the volume:

```
kubectl --namespace ameen exec --stdin "deployment/$serves-backup-files" -- /nodejs/bin/node -e 'process.stdin.pipe(require("node:fs").createWriteStream(process.argv[1], { flags: "wx", mode: 0o600 }))' "/backups/<file>" < "<file>"
```

Put an empty database in the place of the old one, as the administrator of PostgreSQL. The old one is kept under another name; on a new server make the [roles](store.md#postgresql-roles) in place of the first line:

```sql
ALTER DATABASE ameen RENAME TO ameen_before;
CREATE DATABASE ameen OWNER ameen_owner;
REVOKE ALL ON DATABASE ameen FROM PUBLIC;
GRANT CONNECT ON DATABASE ameen TO ameen_app, ameen_backup;
\connect ameen
CREATE EXTENSION IF NOT EXISTS vector;
```

```
helm upgrade "$serves" deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 60m --set stopped=true --set restore.file=<file>
kubectl --namespace ameen logs "job/$serves-restore"
```

When that failed, the pods stay stopped and `kubectl --namespace ameen logs "job/$serves-restore"` says why. It leaves the database empty, and the same command tries again. Only where it was cut off (its pod killed, its time over) a part can be left: then, as the administrator, `DROP DATABASE ameen;`, **never `ameen_before`**, and go on from `CREATE DATABASE`. When what it says is right, the `helm upgrade` of a new release, without `stopped` and `restore.file`, starts the pods and the nightly backups again; with autoscaling it can begin with one pod. Remove `ameen_before` when all is there. To go back, stop again and give the two databases each other's names.

**Limits.** What the closed reader has less than on one machine is in decision [0103](../decisions/0103-the-closed-reader-in-a-cluster.md). On most clusters a document that fills the reader's memory ends the whole reader; its pod takes no requests until it is back: keep two pods. Only the plugin decides whether a policy is kept. A question for a name can be lost on its way, and whoever waits for a new connection then waits a second longer (measured with kind's network plugin only: decision [0108](../decisions/0108-a-lost-question-for-a-name.md)). Most ingress controllers send plain HTTP to HTTPS only when an annotation says so. `helm uninstall ameen --namespace ameen` leaves the jobs of the last migration and the last restore, the secrets and the volume.

## Blue and green

In place of a rolling update: the new release starts beside the one that serves, you look at it, and one change sends everybody there. One change brings them back. It takes twice the pods and connections to the database for that time. Decision [0106](../decisions/0106-blue-and-green.md). Both colours write to the same ledgers: see [versions side by side](#versions-side-by-side) before the two are of versions that sign differently.

Three releases of the chart, all with the same `values.yaml`: the one that serves (`ameen` here), the new one (`ameen-green`), and `ameen-front`, which is the way in and has no pods.

**Once**, to bring in the front, put its name into `values.yaml`, and leave it there. From then on no other release has a way in of its own, whatever is done with it:

```yaml
front: { name: ameen-front }
```

Then, **in the directory of the release that serves**. In another one `sameRelease` refuses, and nothing is changed. Between the two commands nobody is let in for some seconds: do it at a quiet hour. With `expose.kind: tls-elsewhere` let what stands before the cluster lead to the Service `ameen-front` from now on.

```
helm upgrade ameen deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m --set sameRelease=true &&
helm install ameen-front deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 5m --set front.to=ameen
```

**The new release**, in its own directory with this `values.yaml`, and there you stay. While it waits (`standby`) it takes no jobs, makes no backup, and its migration only adds to the schema. If one would remove something, nothing is applied, `kubectl --namespace ameen logs job/ameen-green-migrate` says which, and the release has to come by a rolling update.

```
helm install ameen-green deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m --set standby=true
```

Look at it. Tenants are told apart by their host, so name one of theirs; what you do there is done, because it works on the real database:

```
(
  set -eu
  host='<host of a tenant>'
  kubectl --namespace ameen port-forward service/ameen-green 8080 > /dev/null & forward=$!
  trap 'kill "$forward"' EXIT
  curl --retry 10 --retry-connrefused --fail --silent --show-error --header "Host: $host" --header 'Content-Type: application/json' --data '{}' http://127.0.0.1:8080/v1/disclosure
)
```

It answers with the first words of that tenant. The console cannot be tried this way: its sign-in leads back to the address everybody uses. If the release did not come up, or you do not want it, remove it before you try another. This refuses while the front leads there:

```
(
  set -eu
  leads=$(kubectl --namespace ameen get service ameen-front --output 'jsonpath={.spec.selector.app\.kubernetes\.io/instance}')
  [ -n "$leads" ] && [ "$leads" != ameen-green ] || { echo "everybody is at ${leads:-nobody knows}: nothing was removed" >&2; exit 1; }
  helm uninstall ameen-green --namespace ameen --wait
)
```

**The switch.** The new one first gets as many pods as the one that serves has now, and nothing is changed when they do not get ready:

```
(
  set -eu
  from=ameen
  to=ameen-green
  count() { kubectl --namespace ameen get "deployment/$1-server" --output "jsonpath={$2}"; }
  here=$(count "$from" .status.readyReplicas)
  here=${here:-1}
  wanted=$(count "$to" .spec.replicas)
  if [ "${wanted:-0}" -lt "$here" ]; then
    kubectl --namespace ameen scale "deployment/$to-server" --replicas="$here"
    kubectl --namespace ameen rollout status "deployment/$to-server" --timeout=5m
  fi
  there=$(count "$to" .status.readyReplicas)
  [ "${there:-0}" -ge "$here" ] || { echo "$to has ${there:-0} pods ready and needs $here: nothing was changed" >&2; exit 1; }
  helm upgrade ameen-front deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 5m --set "front.to=$to"
)
```

**The way back** is the same block with the two names the other way round. The front scales only the release that serves, so the other one keeps the pods it had when it was left. Where the load has grown since, the block starts what is missing first, in about a minute. **When you cannot wait for that**, this alone sends everybody back at once, to the pods that are there, and more are started as they are needed. Once `ameen` was removed it does nothing:

```
kubectl --namespace ameen get deployment/ameen-server &&
helm upgrade ameen-front deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --set front.to=ameen
```

Conversations and open questions go on at either: both have one database.

**When you stay**, give the new one the jobs and the backups, and then remove the old one. This refuses, and changes nothing, while the front leads elsewhere, as after a way back, and in the directory of the old one. There is no way back after that but the one of [a new release](#a-cluster-kubernetes-and-openshift):

```
(
  set -eu
  leads=$(kubectl --namespace ameen get service ameen-front --output 'jsonpath={.spec.selector.app\.kubernetes\.io/instance}')
  [ "$leads" = ameen-green ] || { echo "everybody is at ${leads:-nobody knows} and not at ameen-green: nothing was changed" >&2; exit 1; }
  helm upgrade ameen-green deploy/helm/ameen --namespace ameen --values values.yaml --set-file packKeys=pack-keys.json --wait --timeout 10m --set sameRelease=true
  helm uninstall ameen --namespace ameen --wait
)
```

From now on `serves=ameen-green`, for every command [above](#a-cluster-kubernetes-and-openshift); the cluster says it as well:

```
serves=$(kubectl --namespace ameen get service ameen-front --output 'jsonpath={.spec.selector.app\.kubernetes\.io/instance}')
```

The next release is then the other colour, such as `ameen-blue`: put it, and what serves now, in the place of the two names. **Not with GitOps:** a tool that renders without asking the cluster would set the number of pods back at each round, and nobody would count them before a switch. There a release is a rolling update.

## Versions side by side

During a rolling update, with blue and green, and after going back, servers of two versions work on the same ledgers. That is safe as long as each can check what the other signs.

**The form of a signature changed once, before the first release:** a signature names the time it was made at, and that time is signed with the message ([Signing keys](signing.md), decision [0118](../decisions/0118-signing-service-and-edge.md)). Nothing was released with the form of before, so no deployment has to cross this change. It is written down for whoever built from the source of before, and as the rule for any later change of this kind:

- A server of the version before, on a ledger the new one has written to, goes on appending. It reads a receipt the new version wrote as damaged (`integrity_failed`), finds `checkpoint_invalid` and `receipt_invalid` when it verifies the ledger, refuses to purge it, and refuses a configuration bundle the new version exported (`signature_invalid`). Nothing is damaged: it cannot check the newer form.
- **There is no way back after the first signature of the new version.** Going back to the version before leaves it with ledgers it reports as damaged. Go forward again.
- **Do not recover a ledger from a server of the older version.** Its findings are signatures it cannot read; a recovery made there would put on record, signed by two people, that valid signatures are damage.
- An offline check with the tool of the older version (`tools/verify-ledger.mjs`) reads an export, a pack of evidence or an archive of the new version as NOT VERIFIED. Use the tool of the release that made the file, or a later one.
- So, for such a change: stop every server of the older version before the first of the newer one writes, in place of a rolling update, and change colours without letting the old one serve again.

From this version on a signature that has a part the checking version does not know is refused with the words "it may have been made by a newer version, and is to be checked with that one", so a later change of this kind is named for what it is and not for a forgery.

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
| `wrapping-key` | **nothing a tenant stored can be read**, in the database or in a backup of it ([keys](keys.md)) |
| the directory with the keys of the tenants: `KEYS_DIR`, or `<STORE_PATH>.keys` beside a SQLite file (systemd: `/var/lib/ameen/ameen.db.keys`). Not with Compose or PostgreSQL without `KEYS_DIR`, where they are rows of the database | **nothing those tenants stored can be read**, in the database or in a backup. Copy it to another place whenever a tenant is made, and keep only the newest copy: an older one is what makes an erased tenant readable again ([keys](keys.md)) |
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
sudo systemctl stop ameen && sudo mkdir /var/lib/ameen-before &&
  sudo sh -c 'for file in /var/lib/ameen/ameen.db /var/lib/ameen/ameen.db-*; do [ ! -e "$file" ] || mv "$file" /var/lib/ameen-before/ || exit 1; done' &&
  sudo systemctl start ameen-restore@<file> &&
  sudo systemctl start ameen
sudo journalctl -u 'ameen-restore@*' -n 40
```

**The directory `ameen.db.keys` stays where it is** (or the one `KEYS_DIR` names): it holds the keys of the tenants, and what the backup holds is sealed under them. Without it the restore refuses every tenant. On a new machine put your copy of it there before the restore ([keys](keys.md)).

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

**Damage.** `<ledger>: <finding>` means that the ledger was already damaged when the copy was made. Try an older one. If there is none, `--accept-damage tenant/<id>` after the file name (systemd: `RESTORE_OPTIONS`) lets this one through as it is. If the damage is among the last records of the ledger (200 with the default settings), the tenant is refused by every server that reads them: a server reads them before it first writes to that ledger, which is so for every server started on what was restored, and again only when it has dropped what it holds of the ledger's end in memory, as after a write that failed and before an export or a purge. It stays refused until two operators [recover its ledger](control-plane.md); damage further back shows only when the ledger is checked. A record that does not open, or a readable one where everything is sealed, is named as `unreadable` with the record: such a ledger could not be checked at all, and the recovery by two operators does not work on it. With the damage among its last records the tenant is refused for good. With the damage further back the tenant **goes on working**, on a ledger that can never be checked again: suspend it if you do not want that. Accept such a ledger only to get the other tenants back. The platform's own ledger is named as `platform`; `--accept-damage platform` can give a database on which no server starts, so take an older copy instead. A tenant whose keys do not open is named in the same way, with the reason: its key is gone (it was erased since), a key is there that is another (it was erased and made again since: read [what erasing it again would destroy](keys.md#the-end-of-a-tenant) before you do), or its list of keys is missing or no list. Such a tenant comes back closed and the others whole.

**What this proves.** Each ledger is unbroken, signed by your key and as long as the database itself remembered when the copy was made; each file is what was stored; and no rows belong to a tenant that is not in the list. Settings, conversations, jobs and the other records are brought back and not read: one of them that is sealed and damaged is refused when it is first used. It does not prove that nobody shortened a ledger before the backup and removed what the database remembered of its end, or removed a tenant with all it had: such a copy is sound in itself. Records after the last signed checkpoint can also be missing unseen. Only something kept elsewhere shows that: export the ledgers now and then, keep the exports where nobody can change them from this machine, and see that a restored ledger still contains them ([trust](trust.md)). A tenant that was being erased is named and not looked at.

**Practise.** Restore a copy onto another machine now and then, and read what it says. A backup that was never restored is a hope.

By hand, for other ways to run it: `node tools/backup.mjs <directory> [--keep <n>]` and `node tools/restore.mjs <file>`, with the variables of the server and `BACKUP_KEY_REF` (32 random bytes in base64url), and for PostgreSQL `STORE_URL_REF` with the role for backups, or, for a restore, `OWNER_URL_REF` beside it. A managed database has copies of its own, which can go back to any minute: use them, and this for a copy outside that provider.

## Limits of the recipes

- **The key exchange at the edge.** Whether a client that offers the hybrid group X25519MLKEM768 gets it depends on what ends TLS: Caddy in the two recipes for one machine, the controller or router of a cluster. `tools/check-edge.mjs <host>` asks your edge; what each recipe offers, and from which source that is known, is in [edge](edge.md).
- **Local users of the machine.** With systemd the server listens on `127.0.0.1` and believes what comes from there about the client's address and host (`TRUSTED_PROXIES`). Every user and program of the machine can connect there and write those headers. Give nobody else an account on it, and run nothing else on it that strangers can steer.
- **Every client as one address.** An engine without root, and some with it, hand connections on under an address of their own. Caddy then sees one client, limits for each address count all of them together, and the ledger names that address. Look at the address Caddy logs or the server records for a request from outside before you rely on it; with Podman, a network mode that keeps the source address, or a run as root, helps.
- **Podman after the machine was started again.** Podman has no service that starts containers by itself. `restart: unless-stopped` needs `podman-restart.service` or units of your own, and without root also `loginctl enable-linger`. It was not tried.
- **SELinux.** Where it is on, containers may not read the directories of the recipe (`config`, `models`, `postgres`, `caddy`, `secrets`). Give the mounts of `compose.yaml` the option `z` (`:ro,z`), and label `secrets` yourself, because Compose hands secrets over in another way than mounts. The files are as they were made for a machine without it.

## Not there yet

No release has been published yet, and the modules for [clouds](clouds.md) were never applied to one.

## Trying the recipes

```
node tools/test-compose.mjs --image <image> --keys <public keys>
node tools/test-vm.mjs --image <image> --keys <public keys>        # needs a privileged container
npm run check:chart                                                # renders the chart; HELM and KUBECONFORM name the programs, or CHART_TOOLS=container
npm run test:cluster -- --image <name:tag> --keys <public keys> --here <address> --nodes <network> --next <name:tag> --removes <name:tag>   # installs it on a cluster made for it, with two releases that are still to come (tools/cluster/next)
```

Each brings its recipe up in a copy, tries it and removes it. **Tried:** Compose from `prepare.sh` to a second start, with PostgreSQL and behind Caddy, a backup, and a restore after the database was gone; systemd with `install.sh`, SQLite, Caddy in front, a second release and the way back, a backup and a restore. **Not tried:** certificates of real hosts (Caddy signs its own for `localhost`); PostgreSQL and `ameen-migrate` under systemd; Caddy's own package, of which only the program is taken; a machine that is started again; a migration that fails; a sign-in to the console.
