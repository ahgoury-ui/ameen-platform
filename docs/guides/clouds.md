# Clouds: Google, AWS and Azure

A module of OpenTofu for each, in `deploy/terraform/gcp`, `aws` and `azure`. **None of them was ever applied to a cloud.** They are tested with stand-ins for the providers, which know the fields of a cloud and not how it behaves. Try one with an account of your own, all of this guide including the restore, before a customer uses it. What the vendors' pages say and leave open is in decision [0107](../decisions/0107-serverless-clouds.md); why the modules are as they are in [0109](../decisions/0109-the-cloud-modules.md).

Each module makes PostgreSQL 17 with a private address, places for the secrets, and one of two things (`runs_on`):

- **`serverless`**: Cloud Run, ECS on Fargate, or Container Apps, with a network of its own and a way in. This guide.
- **`cluster`**: [our chart](deploy.md#a-cluster-kubernetes-and-openshift) in a cluster that you have. No module makes a cluster. See [below](#into-a-cluster-of-yours).

[Google](#google-cloud) · [AWS](#aws) · [Azure](#azure) · [into a cluster](#into-a-cluster-of-yours)

## The same in all three

You need [OpenTofu](https://opentofu.org) 1.12 or later (tested with 1.13.13), the vendor's own command line, `openssl`, and Docker or Podman; for a cluster also `kubectl`. Sign in as an owner of an account that holds nothing else (Google: Owner of the project; AWS: AdministratorAccess; Azure: Owner of the subscription), because the module gives rights: whoever may administer it can read every conversation. Work in the directory of the module, in a release that you [checked](deploy.md#checking-a-release).

**The image must be one that everybody may fetch.** The modules give no sign-in for a private registry, and Cloud Run takes images from `ghcr.io`, `docker.io` and Google's own Artifact Registry alone. This asks for it without your own sign-in:

```
DOCKER_CONFIG=$(mktemp -d) docker manifest inspect "${AMEEN_IMAGE:?name the image of the release with its digest}" > /dev/null && echo "everybody may fetch it"
```

**What it knows is in a file**, the state, which has no secret, but names, addresses and your settings. Keep it where your colleagues find it and nobody else: each section makes a place and names it in `backend.tf`. The module makes no password that is kept, and asks for none.

**1. Your files**, in the directory `config`: `settings.json`, `model-routes.json` (from `deploy/compose/config/*.example.json`) and the `pack-keys.json` of the release. **A reference to a secret is `env:NAME` here**: `"apiKeyPeppers": ["env:API_KEY_PEPPER"]`, and `"credentialRef": "env:MODEL_KEY"` for the place `model-key`. For more secrets, such as those of tenants' systems, add names to `more_secrets`, and keep `model-key` in it: what you write there takes the place of the usual list. The module refuses a reference that has no place. For traces and metrics see [Telemetry](telemetry.md#switch-it-on). Fill in `consoleHost` and `platformIssuers`, or nobody can sign in to make a tenant ([control plane, "Set it up"](control-plane.md#set-it-up)).

**2. `terraform.tfvars`**, from the section of your cloud. Decide `reader`:

| `reader` | |
|---|---|
| `closed` | a reader beside each server, to which the kernel gives no socket for a network. **No vendor says whether its service allows that.** Where it does not, the reader does not start and documents are refused; nothing becomes open by itself. Try one document, and look for `reader` in the log |
| `none` | no reader; every document is refused |
| `accept-without-walls` | the server reads documents of strangers itself, beside its secrets and with its network. Your decision, by this name |

**3. The places**: `tofu init`, then `tofu apply` with neither image named. Read what it is going to make before you agree. A database takes up to half an hour.

**4. The secrets.** This makes them once, in the directory `secrets`; what is there is kept. Write the key of the model provider into `secrets/model-key` yourself (one word where it needs none):

```
(
  set -eu
  umask 077
  : "${AMEEN_IMAGE:?name the image of the release with its digest}"
  mkdir -p secrets
  cd secrets
  make() {
    name=$1; shift
    if [ -s "$name" ]; then return 0; fi
    "$@" > "$name.new" && [ -s "$name.new" ] || { rm -f "$name.new"; echo "$name could not be made" >&2; exit 1; }
    mv "$name.new" "$name"
  }
  make signing-key "${ENGINE:-docker}" run --rm "$AMEEN_IMAGE" tools/make-signing-key.mjs
  make wrapping-key "${ENGINE:-docker}" run --rm "$AMEEN_IMAGE" tools/make-wrapping-key.mjs
  for name in api-key-pepper admin-password owner-password service-password; do make "$name" openssl rand -hex 32; done
)
```

Bring them into the key store with the block of your cloud. For each name you gave in `more_secrets` make a file of that name as well, and add it to `names` in that block. Then keep a copy of `signing-key`, `wrapping-key` and `api-key-pepper` where the account does not reach, and remove the directory: without the first, no ledger of before verifies any more, and without the second nothing a tenant stored can be read, in the database or in a backup of it ([keys](keys.md)). The password of the administrator is on a command line for a moment, where other users of your machine could see it.

**5. The schema, and then the servers.** Two images are named, because the tables must be ahead of the servers and nothing in these services sees to that. Name `schema_image`, apply, run the job `roles` once and the job `migrate`; then name `image` and apply again. For the first start on an empty database say `model_first_start = "adopt"` ([model gateway](model-gateway.md#bringing-in-a-new-model)), and take it out afterwards.

**6. Look.** `https://<host>/openapi.json` answers and the console opens at `https://<consoleHost>/admin`. Make a tenant, let the widget answer, upload a document. **Look at the address the platform records for a customer from outside**, in the audit records: when it is one of the vendor's, all customers count as one for the limits, and `trusted_proxies` needs that range (Google and Azure do not say from which address they hand requests on). Ask the edge for its key exchange with `node tools/check-edge.mjs <host>`: what each cloud offers, and that Azure's ingress promises nothing, is in [edge](edge.md#recipe-by-recipe).

**A new release:** its image into `schema_image`, apply, run `migrate`; then its `pack-keys.json` into `config` and the image into `image`, and apply once. The keys go with the image: an old server that starts with other keys refuses its packs. The old servers serve until the new ones are ready. **The way back** is the image of the release before in `image`, with its `pack-keys.json`; the schema stays, because a release only adds to it ([0106](../decisions/0106-blue-and-green.md)). Going back by more than one release is not promised.

**A changed secret** gets a new value in the key store and reaches a server when it starts: give `restarted` in `terraform.tfvars` another word, such as the date, and apply. For a password of the database: the new value, the job `roles`, which sets it, and then this at once; between the two, new connections are refused.

#### A secret for a deployment that runs

A server names every secret of `more_secrets` and does not start while one of them has no value, so all in one apply would leave the new servers standing. In this order, here for the credential of [a collector](telemetry.md#switch-it-on):

1. **Azure only, and first:** open the vault for your address with `key_vault_open_to` and `tofu apply`, and take the right, as [in its section](#azure). With the name of the next step already there, this apply would fail.
2. In `terraform.tfvars` the name beside those that are there: `more_secrets = ["model-key", "collector-headers"]`. Nothing else yet.
3. Its place alone, and then its value from a file `collector-headers`, which you remove afterwards:

| | The place | The value |
|---|---|---|
| Google | `tofu apply -target='google_secret_manager_secret.this["collector-headers"]'` | `gcloud secrets versions add ameen-collector-headers --project="$PROJECT" --data-file=collector-headers` |
| AWS | `tofu apply -target='aws_secretsmanager_secret.this["collector-headers"]'` | `aws secretsmanager put-secret-value --secret-id ameen/collector-headers --secret-string file://collector-headers --query Name --output text` |
| Azure | the value makes it | `az keyvault secret set --vault-name "$(tofu output -raw key_vault)" --name collector-headers --file collector-headers --encoding utf-8 --output none` |

4. What refers to it, such as `TELEMETRY_HEADERS_REF` in `environment`, and `tofu apply`. On Azure give the right back and take `key_vault_open_to` out with this apply.

**Restore.** The copies are those of the managed database, with every moment of the last days. A restore makes a second database beside the first, which stays. In this order:

1. Nobody may write: both images `""`, or `stopped: true` in the `values.yaml` of a cluster, and apply.
2. The block "Restore" of your cloud. It makes the second database from the moment you write into it, and tells the module to take it in place of the first.
3. Write what it says at the end into `terraform.tfvars`, and apply. What leads to the database changes. **A plan that would destroy a database is refused** (`prevent_destroy`): then the block was not carried through.
4. Stop the first one, with the block after it, **so that nothing can go on with the old rows unnoticed**.
5. In a cluster only: [its addresses](#after-a-restore) are in objects of yours, and still name the first.
6. Name the images again, `schema_image` first; in a cluster take `stopped` away. Apply.

What was written after that moment is gone from the ledgers too: they verify up to there. `tools/backup.mjs` is not part of this, as these services have no disk for it: **there is no copy outside the account unless you make one.**

**Limits, in all three:** one region. No protection against floods of requests beyond the vendor's own. Secrets are in the environment of the server, so whoever may look into its tasks, or may change them, can have them. Files with which pictures are read are not there: a scanned page is refused. The logs hold no conversation and are kept where the section says. Whoever may run the jobs, or change them, has the owner of the tables. `accept_removal_of_the_database = true` takes every protection from the database here: say it only on the day everything goes.

## Google Cloud

**What runs all the time:** Cloud SQL in two zones, two instances of `edge` and two of `worker` with a processor that is always theirs, a global load balancer. By use: more instances, traffic, logs, secrets.

```
: "${PROJECT:?the project}" "${REGION:?such as europe-west3}" "${STATE:?a name for the bucket of the state}"
gcloud auth application-default login
gcloud services enable --project="$PROJECT" run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com compute.googleapis.com iam.googleapis.com servicedirectory.googleapis.com dns.googleapis.com
gcloud storage buckets create "gs://$STATE" --project="$PROJECT" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update "gs://$STATE" --versioning
printf 'terraform {\n  backend "gcs" {\n    bucket = "%s"\n  }\n}\n' "$STATE" > backend.tf
```

`terraform.tfvars`:

```hcl
project = "demo-project"
region  = "europe-west3"
runs_on = "serverless"

serverless = {
  config_directory = "config"
  reader           = "closed"
  hosts            = ["platform.example", "chat.shop.example"]
  model_provider   = "own"
}
```

After the first apply let every host lead to `tofu output -raw address` (an A record). Google makes the certificates when they do, which takes up to a day. Then the secrets:

```
(
  set -eu
  : "${PROJECT:?the project}"
  names="admin-password owner-password service-password signing-key wrapping-key api-key-pepper model-key"
  for name in $names; do
    [ -s "secrets/$name" ] || { echo "secrets/$name is missing or empty: nothing was written" >&2; exit 1; }
  done
  gcloud sql users set-password postgres --project="$PROJECT" --instance="$(tofu output -raw database_instance)" --password="$(cat secrets/admin-password)"
  for name in $names; do
    tr -d '\r\n' < "secrets/$name" | gcloud secrets versions add "ameen-$name" --project="$PROJECT" --data-file=-
  done
)
```

The jobs, after `schema_image` was applied; each ends with an error when the job did:

```
gcloud run jobs execute ameen-roles --project="$PROJECT" --region="$REGION" --wait
gcloud run jobs execute ameen-migrate --project="$PROJECT" --region="$REGION" --wait
```

What one said: `gcloud logging read 'resource.type="cloud_run_job"' --project="$PROJECT" --limit=50 --format='value(textPayload,jsonPayload)'`.

**Restore** ([the order](#the-same-in-all-three)):

```
(
  set -eu
  : "${PROJECT:?the project}" "${MOMENT:?such as 2026-12-28T02:30:00Z}"
  now=$(tofu output -raw database_instance)
  gcloud sql instances clone "$now" "$now-2" --project="$PROJECT" --point-in-time="$MOMENT"
  tofu state rm google_sql_database_instance.this
  tofu import -var="database={instance=\"$now-2\"}" google_sql_database_instance.this "projects/$PROJECT/instances/$now-2"
  echo "terraform.tfvars: database = { instance = \"$now-2\" }   and the first one: old=$now"
)
```

After the apply, with `old` as it said:

```
gcloud sql instances patch "${old:?the first one}" --project="$PROJECT" --activation-policy=NEVER
```

Once you are sure, remove it:

```
gcloud sql instances patch "${old:?the first one}" --project="$PROJECT" --no-deletion-protection
gcloud sql instances delete "$old" --project="$PROJECT"
```

When the instance itself is gone, its last backup is kept for 30 days; the console of Cloud SQL lists it.

**A changed file of `config` leaves the version before it behind**, in `ameen-config-settings`, `-model-routes`, `-pack-keys` and `-database-ca`: a revision that still runs, or that you go back to, names it by its number and would not start without it. They hold no secret and cost a little each. When no revision needs them any more, look with `gcloud secrets versions list ameen-config-settings --project="$PROJECT"` and take one away with `gcloud secrets versions destroy <number> --secret=ameen-config-settings --project="$PROJECT"`. `tofu destroy` removes all of them with their secret. Where a module from before this rule made the deployment, apply the new one once with your files unchanged: a file that changes in that same apply still loses its old version.

**Removal:** remove first what a restore left, as above. Both images `""` and `accept_removal_of_the_database = true`, apply, `tofu destroy`. Cloud Run gives its addresses back only after an hour or two, and until then the subnet cannot go: when `destroy` ends with that, do it again later.

**Here and not elsewhere:** a server has ten seconds to stop, so a turn can be cut by an update; another instance takes it up. The file system can be written into, in memory; the reader has the user of the server. Nothing listens on port 80. **Not behind Firebase Hosting:** it takes away the cookies with which staff sign in to the console. A site that is there embeds the widget as any other does.

## AWS

**What runs all the time:** RDS in two zones, two tasks of `edge` and two of `worker`, a load balancer, two NAT gateways with their addresses. By use: more tasks, traffic, also through the NAT gateways, logs (kept 90 days), secrets.

```
: "${REGION:?such as eu-central-1}" "${STATE:?a name for the bucket of the state}"
export AWS_REGION="$REGION"
aws s3api create-bucket --bucket "$STATE" --create-bucket-configuration "LocationConstraint=$REGION"
aws s3api put-public-access-block --bucket "$STATE" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-versioning --bucket "$STATE" --versioning-configuration Status=Enabled
printf 'terraform {\n  backend "s3" {\n    bucket       = "%s"\n    key          = "ameen"\n    region       = "%s"\n    use_lockfile = true\n  }\n}\n' "$STATE" "$REGION" > backend.tf
curl --fail --silent --show-error --output config/database-ca.pem "https://truststore.pki.rds.amazonaws.com/$REGION/$REGION-bundle.pem"
aws acm request-certificate --domain-name platform.example --subject-alternative-names chat.shop.example --validation-method DNS
```

(In `us-east-1` leave out `--create-bucket-configuration` and what follows it.) `config/database-ca.pem` are the authorities of RDS in your region, which the server checks the database against. Make the records that `aws acm describe-certificate` asks for, and wait until the certificate is issued. `terraform.tfvars`:

```hcl
account = "123456789012"
region  = "eu-central-1"
runs_on = "serverless"

serverless = {
  config_directory = "config"
  reader           = "closed"
  hosts            = ["platform.example", "chat.shop.example"]
  certificate_arn  = "arn:aws:acm:eu-central-1:123456789012:certificate/one"
  model_provider   = "own"
}
```

After the first apply let every host lead to `tofu output -raw address` (a CNAME, or an alias in Route 53). Then the secrets; the administrator's password is not among them, because RDS makes and keeps it:

```
(
  set -eu
  umask 077
  names="owner-password service-password signing-key wrapping-key api-key-pepper model-key"
  for name in $names; do
    [ -s "secrets/$name" ] || { echo "secrets/$name is missing or empty: nothing was written" >&2; exit 1; }
  done
  trap 'rm -f secrets/one-line' EXIT
  for name in $names; do
    tr -d '\r\n' < "secrets/$name" > secrets/one-line
    aws secretsmanager put-secret-value --secret-id "ameen/$name" --secret-string file://secrets/one-line --query Name --output text
  done
)
```

A job, after `schema_image` was applied. First with `job=roles`, then with `job=migrate`:

```
(
  set -eu
  : "${job:?roles or migrate}"
  task=$(aws ecs run-task --cluster ameen --launch-type FARGATE --task-definition "ameen-$job" --network-configuration "$(tofu output -raw jobs)" --query 'tasks[0].taskArn' --output text)
  case "$task" in arn:*) ;; *) echo "$job was not started" >&2; exit 1 ;; esac
  until [ "$(aws ecs describe-tasks --cluster ameen --tasks "$task" --query 'tasks[0].lastStatus' --output text)" = STOPPED ]; do sleep 5; done
  code=$(aws ecs describe-tasks --cluster ameen --tasks "$task" --query "tasks[0].containers[?name=='job'].exitCode | [0]" --output text)
  [ "$code" = 0 ] || { echo "$job ended with $code: aws logs tail /ameen --log-stream-name-prefix $job" >&2; exit 1; }
)
```

**Restore** ([the order](#the-same-in-all-three)):

```
(
  set -eu
  : "${MOMENT:?such as 2026-12-28T02:30:00Z}"
  now=$(tofu output -raw database_instance)
  aws rds restore-db-instance-to-point-in-time --source-db-instance-identifier "$now" --target-db-instance-identifier "$now-2" --restore-time "$MOMENT" --db-subnet-group-name ameen --db-parameter-group-name ameen-postgres17 --vpc-security-group-ids "$(tofu output -raw database_door)" --multi-az --no-publicly-accessible --deletion-protection --copy-tags-to-snapshot --ca-certificate-identifier rds-ca-rsa2048-g1 --manage-master-user-password
  aws rds wait db-instance-available --db-instance-identifier "$now-2"
  tofu state rm aws_db_instance.this
  tofu import -var="database={instance=\"$now-2\"}" aws_db_instance.this "$now-2"
  echo "terraform.tfvars: database = { instance = \"$now-2\" }   and the first one: old=$now"
)
```

After the apply, with `old` as it said. RDS starts it again by itself after seven days:

```
aws rds stop-db-instance --db-instance-identifier "${old:?the first one}"
```

So remove it once you are sure; the block does it whether it is stopped or runs again. Its automatic copies stay until their time is over:

```
(
  set -eu
  : "${old:?the first one}"
  # It may be running again already, which RDS answers with an error. The wait ends only when it runs.
  aws rds start-db-instance --db-instance-identifier "$old" || true
  aws rds wait db-instance-available --db-instance-identifier "$old"
  aws rds modify-db-instance --db-instance-identifier "$old" --no-deletion-protection --apply-immediately
  aws rds delete-db-instance --db-instance-identifier "$old" --skip-final-snapshot --no-delete-automated-backups
  aws rds wait db-instance-deleted --db-instance-identifier "$old"
)
```

**Another number of workers** than the first time: `workers` in `terraform.tfvars`, apply, and `aws ecs update-service --cluster ameen --service worker --desired-count <number>`, because the module leaves the running number to ECS.

**Removal:** remove first what a restore left, as above: it holds the subnets, the parameters and the security group, and `destroy` would stop halfway. Both images `""` and `accept_removal_of_the_database = true`, apply, `tofu destroy`. A last snapshot stays (`<name of the instance>-last`), and so do the automatic copies until their time is over. Where a snapshot of that name is there from an earlier removal, RDS refuses: copy that one under another name and delete it first. The names of the secrets are taken for 30 days.

**Here and not elsewhere:** ECS lets nobody mount a file, so a first container writes `config` into the task and ends; it alone runs as root, and has no secret. All of `config` must fit into 45 KB. A release that does not come up is taken back by ECS, and `tofu apply` says so, except for the first. The load balancer speaks HTTP with the tasks inside the network.

## Azure

**What runs all the time:** PostgreSQL in two zones, two replicas of `edge` and two of `worker`, the private address of the vault. By use: more replicas, traffic, logs, secrets.

```
: "${SUBSCRIPTION:?its id}" "${REGION:?such as germanywestcentral}" "${STATE:?a name for the storage account of the state, of small letters and digits}"
az account set --subscription "$SUBSCRIPTION"
for one in App ContainerService DBforPostgreSQL Insights KeyVault ManagedIdentity Network OperationalInsights Storage; do az provider register --namespace "Microsoft.$one" --wait; done
az group create --name ameen-state --location "$REGION" --output none
az storage account create --name "$STATE" --resource-group ameen-state --location "$REGION" --allow-blob-public-access false --allow-shared-key-access false --min-tls-version TLS1_2 --output none
az role assignment create --role "Storage Blob Data Contributor" --assignee "$(az ad signed-in-user show --query id --output tsv)" --scope "$(az storage account show --name "$STATE" --query id --output tsv)" --output none
az storage container create --name state --account-name "$STATE" --auth-mode login --output none
printf 'terraform {\n  backend "azurerm" {\n    storage_account_name = "%s"\n    container_name       = "state"\n    key                  = "ameen"\n    use_azuread_auth     = true\n  }\n}\n' "$STATE" > backend.tf
```

`terraform.tfvars`, for as long as you fill the vault with your own address in `key_vault_open_to`:

```hcl
subscription      = "00000000-0000-0000-0000-000000000000"
region            = "germanywestcentral"
runs_on           = "serverless"
key_vault_open_to = ["203.0.113.50"]

serverless = {
  config_directory = "config"
  reader           = "closed"
  hosts            = ["platform.example", "chat.shop.example"]
  model_provider   = "own"
}
```

`log_workspace` names a Log Analytics workspace of yours; without one no log is kept. After the first apply, the secrets. Azure has no place without a value, so the names begin here, and the images can be named only afterwards:

```
(
  set -eu
  umask 077
  names="admin-password owner-password service-password signing-key wrapping-key api-key-pepper model-key"
  for name in $names; do
    [ -s "secrets/$name" ] || { echo "secrets/$name is missing or empty: nothing was written" >&2; exit 1; }
  done
  vault=$(tofu output -raw key_vault)
  az role assignment create --role "Key Vault Secrets Officer" --assignee "$(az ad signed-in-user show --query id --output tsv)" --scope "$(az keyvault show --name "$vault" --query id --output tsv)" --output none
  az postgres flexible-server update --resource-group ameen --name "$(tofu output -raw database_instance)" --admin-password "$(cat secrets/admin-password)" --output none
  trap 'rm -f secrets/one-line' EXIT
  for name in $names; do
    tr -d '\r\n' < "secrets/$name" > secrets/one-line
    az keyvault secret set --vault-name "$vault" --name "$name" --file secrets/one-line --encoding utf-8 --output none
  done
)
```

A right that was just given takes some minutes to be known: when the first `secret set` is forbidden, paste the block again. Then give the right back, take `key_vault_open_to` out, and the vault is closed with the next apply; to change a secret later, do the same again for that time. The same delay can make the first apply with an image fail; apply again. When no server starts all the same, look first at the log of the container `place`: it writes your files into a directory of which Microsoft does not say who may write there.

```
az role assignment delete --role "Key Vault Secrets Officer" --assignee "$(az ad signed-in-user show --query id --output tsv)" --scope "$(az keyvault show --name "$(tofu output -raw key_vault)" --query id --output tsv)"
```

A job, after `schema_image` was applied. First with `job=roles`, then with `job=migrate`:

```
(
  set -eu
  : "${job:?roles or migrate}"
  run=$(az containerapp job start --resource-group ameen --name "ameen-$job" --query name --output tsv)
  [ -n "$run" ] || { echo "$job was not started" >&2; exit 1; }
  while :; do
    status=$(az containerapp job execution show --resource-group ameen --name "ameen-$job" --job-execution-name "$run" --query properties.status --output tsv)
    case "$status" in
      Succeeded) exit 0 ;;
      Failed|Stopped|Degraded) echo "$job ended: $status. See its log: az containerapp job logs show --resource-group ameen --name ameen-$job --container job --execution $run" >&2; exit 1 ;;
    esac
    sleep 5
  done
)
```

After `image` was applied, bring each host: a CNAME to `tofu output -raw address`, a TXT record `asuid.<host>` with `tofu output -raw address_proof`, and then

```
az containerapp hostname add --resource-group ameen --name ameen-edge --hostname platform.example
az containerapp hostname bind --resource-group ameen --name ameen-edge --hostname platform.example --environment ameen --validation-method CNAME
```

**Where `image` was `""` the app was removed, and its hosts with it:** bind them again.

**Restore** ([the order](#the-same-in-all-three)):

```
(
  set -eu
  : "${SUBSCRIPTION:?its id}" "${MOMENT:?such as 2026-12-28T02:30:00Z}"
  now=$(tofu output -raw database_instance)
  az postgres flexible-server restore --resource-group ameen --name "$now-2" --source-server "$now" --restore-time "$MOMENT"
  tofu state rm azurerm_postgresql_flexible_server.this
  tofu import -var="database={instance=\"$now-2\"}" azurerm_postgresql_flexible_server.this "/subscriptions/$SUBSCRIPTION/resourceGroups/ameen/providers/Microsoft.DBforPostgreSQL/flexibleServers/$now-2"
  echo "terraform.tfvars: database = { instance = \"$now-2\" }   and the first one: old=$now"
)
```

The apply moves the lock and the settings to the new server, which the plan shows as replaced, and writes a new password for the administrator that nobody knows: set the one of the vault again with `az postgres flexible-server update`, as above. After it, with `old` as the block said. Azure starts it again by itself after seven days:

```
az postgres flexible-server stop --resource-group ameen --name "${old:?the first one}"
```

So remove it before that, once you are sure. It has no lock any more, and **its copies go with it after five days**:

```
az postgres flexible-server delete --resource-group ameen --name "${old:?the first one}"
```

**Removal:** remove first what a restore left, as above; `destroy` does not take a resource group with something else in it. Both images `""` and `accept_removal_of_the_database = true`, apply, `tofu destroy`. **With the server its copies go after five days**, and no last one is made. The vault can be brought back for 90 days, and cannot be removed for good before. A new installation in this time needs another `name`: with the same one Azure refuses the vault, and the module does not take back the old one with its old secrets.

**Here and not elsewhere:** the way in has no filter for paths, so `/livez` and `/readyz` are answered to everybody; they say whether the platform is up and nothing else. The reader has the user of the server, and no read-only file system can be asked for. Whether Container Apps reads a vault that has a private address alone is not written down: if the first apply with an image says it cannot, that is the first place to look.

## Into a cluster of yours

`runs_on = "cluster"` makes the database in the network of your cluster and the places in the key store, and installs the chart of a release. Read [the guide of the chart](deploy.md#a-cluster-kubernetes-and-openshift) first: everything there holds, with these differences.

- **Before:** what your cloud's section says up to `backend.tf`, without the certificate. The cluster is in the same region and has a network plugin that enforces NetworkPolicies. On AWS two private subnets of its network are for the database; on Azure an empty one, delegated to `Microsoft.DBforPostgreSQL/flexibleServers`.
- **`terraform.tfvars`** has `cluster` in place of `serverless`, with the first lines as there, and `schema_image` stays empty: the chart runs the migration. `kubeconfig` and `context` name your access; its credentials come into no state.

```hcl
# Google
runs_on = "cluster"
cluster = {
  kubeconfig = "~/.kube/config"
  context    = "my-cluster"
  chart      = "../../helm/ameen"
  values     = "values.yaml"
  pack_keys  = "pack-keys.json"
  network    = "projects/demo-project/global/networks/cluster"
  subnetwork = "projects/demo-project/regions/europe-west3/subnetworks/cluster"
}
```

```hcl
# AWS
runs_on = "cluster"
cluster = {
  kubeconfig     = "~/.kube/config"
  context        = "my-cluster"
  chart          = "../../helm/ameen"
  values         = "values.yaml"
  pack_keys      = "pack-keys.json"
  vpc            = "vpc-1"
  subnets        = ["subnet-1", "subnet-2"]
  security_group = "sg-1"
}
```

```hcl
# Azure
runs_on = "cluster"
cluster = {
  kubeconfig    = "~/.kube/config"
  context       = "my-cluster"
  chart         = "../../helm/ameen"
  values        = "values.yaml"
  pack_keys     = "pack-keys.json"
  network       = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/cluster/providers/Microsoft.Network/virtualNetworks/cluster"
  subnet        = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/cluster/providers/Microsoft.Network/virtualNetworks/cluster/subnets/database"
  subnet_prefix = "10.4.0.0/28"
}
```

- **`values.yaml`** is yours, with references `file:…` as the chart has them. The module adds the image, the public keys and where the database is; `network.database` in your file would be overruled. `backup.enabled` stays `false`: the copies are those of the managed database, and the module makes no role `ameen_backup`.
- **The first apply, without `image`,** makes the database and the places. Fill the places as above.
- **The secrets of the cluster** are objects of Kubernetes, and you carry them there, with the names that `values.yaml` has. This makes them from the files of `secrets`, without those for backups. On AWS put the password of the administrator into `secrets/admin-password` before: it is the `password` in the secret that `tofu output -raw database_administrator` names.

```
(
  set -eu
  umask 077
  for name in admin-password owner-password service-password signing-key wrapping-key api-key-pepper model-key; do
    [ -s "secrets/$name" ] || { echo "secrets/$name is missing or empty: nothing was made" >&2; exit 1; }
  done
  # Written as JSON, where an & has another form.
  urls=$(tofu output -json database_url | sed 's/\\u0026/\&/g')
  for role in service owner; do
    rest=${urls#*ameen_$role@}
    printf 'postgres://ameen_%s:%s@%s' "$role" "$(tr -d '\r\n' < "secrets/$role-password")" "${rest%%\"*}" > "secrets/$role-url"
  done
  kubectl create namespace ameen
  kubectl label namespace ameen pod-security.kubernetes.io/enforce=restricted
  kubectl --namespace ameen create secret generic ameen-database --from-file=secrets/service-url
  kubectl --namespace ameen create secret generic ameen-database-owner --from-file=secrets/owner-url
  kubectl --namespace ameen create secret generic ameen-keys --from-file=secrets/signing-key --from-file=secrets/wrapping-key --from-file=secrets/api-key-pepper
  kubectl --namespace ameen create secret generic ameen-model --from-file=secrets/model-key
  kubectl --namespace ameen create secret generic ameen-roles --from-file=secrets/admin-password --from-file=secrets/owner-password --from-file=secrets/service-password
)
```

- **On Google and AWS the authority of the database** goes into a ConfigMap, which `authority.configMap` in `values.yaml` names. `ca.crt` is `tofu output -raw database_authority > ca.crt` on Google, and on AWS the file of RDS for your region:

```
kubectl --namespace ameen create configmap ameen-authority --from-file=ca.crt --dry-run=client --output yaml | kubectl apply --filename -
```

- **The roles** are made once from inside the cluster, before `image` is named. The three passwords are for this moment in the Secret `ameen-roles`, which goes at the end. The addresses of Google and AWS name the file `/authority/ca.crt`, so `NODE_EXTRA_CA_CERTS` is not enough there: the ConfigMap is mounted.

```
ADMIN_URL=$(tofu output -json database_url | sed 's/\\u0026/\&/g' | sed -nE 's#.*"(postgres://(postgres|ameen_admin)@[^"]*)".*#\1#p')
kubectl --namespace ameen apply --filename - <<YAML
apiVersion: batch/v1
kind: Job
metadata: { name: ameen-roles }
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      securityContext: { runAsNonRoot: true, runAsUser: 65532, seccompProfile: { type: RuntimeDefault } }
      containers:
        - name: roles
          image: $AMEEN_IMAGE
          args: [tools/make-roles.mjs]
          env:
            - { name: ADMIN_URL_REF, value: "env:ADMIN_URL" }
            - { name: ADMIN_URL, value: "$ADMIN_URL" }
            - { name: ADMIN_PASSWORD_REF, value: "file:/run/secrets/roles/admin-password" }
            - { name: OWNER_PASSWORD_REF, value: "file:/run/secrets/roles/owner-password" }
            - { name: SERVICE_PASSWORD_REF, value: "file:/run/secrets/roles/service-password" }
          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }
          volumeMounts:
            - { name: roles, mountPath: /run/secrets/roles, readOnly: true }
            - { name: authority, mountPath: /authority, readOnly: true }
      volumes:
        - { name: roles, secret: { secretName: ameen-roles } }
        - { name: authority, configMap: { name: ameen-authority, optional: true } }
YAML
kubectl --namespace ameen wait --for=condition=complete job/ameen-roles --timeout=5m && kubectl --namespace ameen delete job/ameen-roles secret/ameen-roles
```

### After a restore

The chart's objects still name the first database: on AWS and Azure it has another address, and on Google the second one has another authority. That is why the first was stopped: **a server that still asks for it does not become ready**, and the apply that starts the servers ends with an error. This writes the address of the second into both objects, with the passwords that are in them, which the restore brought back too:

```
(
  set -eu
  umask 077
  room=$(mktemp -d)
  trap 'rm -rf "$room"' EXIT
  address=$(tofu output -raw database_address)
  for one in ameen-database:service-url ameen-database-owner:owner-url; do
    object=${one%%:*} key=${one#*:}
    kubectl --namespace ameen get secret "$object" --output "go-template={{index .data \"$key\"}}" | base64 -d | sed "s|@[^@:/]*:|@$address:|" > "$room/$key"
    grep -q "@$address:5432/" "$room/$key" || { echo "$object has no address that could be changed" >&2; exit 1; }
    kubectl --namespace ameen create secret generic "$object" --from-file="$room/$key" --dry-run=client --output yaml | kubectl replace --filename -
    echo "$object: $address"
  done
)
```

On Google make `ca.crt` and the ConfigMap again as well, as above. A password that was changed after the moment of the restore is the old one again: run the roles once more, or write the old one.

### Later

- **An update** is a new `image`, `chart` and `pack_keys`, and one apply. **To stand still** for a restore say `stopped: true` in `values.yaml`; an empty `image` would remove the installation.
- **Not here:** on Google, whoever is in the network of the cluster can open a connection to the database and needs a password; only the policies of the chart hold back other pods, and those do not concern them. On AWS and Azure the same holds for whoever has the security group or is let through by your own rules.

## Trying the modules

```
npm run check:clouds            # TOFU and HELM name the programs, or CLOUD_TOOLS=container; TF_PLUGIN_CACHE_DIR keeps the providers
```

Needs no account and asks no cloud. The providers are fetched, several hundred megabytes. It checks the format and the lock files, runs the tests of each module for both choices, sees that each assertion and refusal notices the breach it is there for, that the database cannot be removed without the word for it, looks for secrets in every plan and state, and renders the chart with what a module says to it. Without the programs it says SKIP. **Not tried, here or anywhere:** an apply; a name, right or size that a cloud refuses; how long anything takes; a reader under the filter in any of the three; the address of a customer behind Google and Azure; an update under load; a restore.
