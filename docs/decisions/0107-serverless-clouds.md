# 0107 — What serverless services can and cannot give this platform

Date: 2026-12-28. Work package: WP14, part C.

This was written before the modules, from what the vendors publish. Every page named here was read on 2026-12-28. **Nothing was tried on a cloud.** Where a page is silent, this says so and nothing is concluded from the silence.

**Decision.** The serverless choices are Cloud Run (Google), ECS on Fargate (AWS) and Container Apps (Azure). All three can run the platform as two services, one for requests and one for jobs, beside a database with a private address. None of them can be shown on paper to run the closed reader, so the operator has to say in one word how documents are read, and each module passes that word on. What the modules make is decision [0109](0109-the-cloud-modules.md).

## Where documents of strangers are read

The closed reader ([0103](0103-the-closed-reader-in-a-cluster.md)) needs four things of a service: a second container beside the server, a directory that both see, that `setpriv` may load a socket filter, and a limit of memory of its own.

| | Second container, shared directory | Loading a filter | What is not written down |
|---|---|---|---|
| Cloud Run | yes, and a volume in memory ([containers](https://docs.cloud.google.com/run/docs/configuring/services/containers), [volume](https://docs.cloud.google.com/run/docs/configuring/services/in-memory-volume-mounts)) | the second generation has "support for all system calls" ([environments](https://docs.cloud.google.com/run/docs/about-execution-environments)), privileges cannot be raised ([contract](https://docs.cloud.google.com/run/docs/container-contract)) | seccomp; who owns the volume; what happens when the second container ends |
| Fargate | yes, a bind mount that belongs to root ([mounts](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/bind-mounts.html)) | a profile of one's own cannot be given to a task ([differences](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-tasks-services.html)) | whether a process may load a filter for itself |
| Container Apps | yes, and an `EmptyDir` ([containers](https://learn.microsoft.com/en-us/azure/container-apps/containers), [storage](https://learn.microsoft.com/en-us/azure/container-apps/storage-mounts)) | no privileged containers; nothing else is said | seccomp; who owns the directory |

- `reader` has no default. `closed` starts the reader beside each server as the chart does. `none` starts none, and every document is refused. `accept-without-walls` has the server read them itself, beside its secrets.
- **`closed` cannot become open by itself.** The filter is loaded by the kernel before the reader begins, or the reader does not begin. The reader then asks the kernel whether it has a network and what its memory is, and refuses to start otherwise. The server speaks to nothing but the socket. So where a service does not allow it, documents are refused, and everything else works. The operator finds that out with the first document, and the guide says to try one before customers do.
- All containers of a task or replica share one network, so no service could close it from outside. That is why it is the kernel of the container that must.

## Requests, jobs and time

| | Cloud Run | Fargate behind a load balancer | Container Apps |
|---|---|---|---|
| Longest answer | 300 s, up to 3600 s ([timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout)) | nothing sent for 60 s by default, up to 4000 s ([attributes](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html)) | 240 s ([ingress](https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview)) |
| Work without a request | only with processor time that is always given, and at least one instance ([billing](https://docs.cloud.google.com/run/docs/configuring/billing-settings), [scaling](https://docs.cloud.google.com/run/docs/about-instance-autoscaling)); worker pools have no requests at all ([worker pools](https://docs.cloud.google.com/run/docs/deploy-worker-pools)) | yes | yes, with at least one replica |
| Time to stop | **10 s, and nothing changes that** ([contract](https://docs.cloud.google.com/run/docs/container-contract)) | 30 s, up to 120 s ([parameters](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html)) | 30 s by default ([lifecycle](https://learn.microsoft.com/en-us/azure/container-apps/application-lifecycle-management)), and a field of the provider for more |
| Root file system read-only | no such setting; writes go into memory | yes | no such setting is documented |
| User | that of the image | named in the task | that of the image; no setting is documented |

- A turn takes at most 60 seconds by our own limit, so all three let it finish. Streaming works through the three ways in; what the vendors say about it for proxies of their own is little.
- **Jobs run in a service of their own** (`ROLE=worker`): a worker pool, an ECS service without a load balancer, a container app without ingress. A process that serves nobody is not put to sleep by a service that counts requests. Requests are served by `ROLE=edge`.
- **Architecture section 7 asks for a stop within the grace of the server, which the chart gives 75 seconds.** On Cloud Run there are ten. Before an instance is replaced it gets no new requests, and requests that run are given their time; what is left after the signal has ten seconds. The module sets the grace of the server to fit them. A turn that is cut is taken up again by another process when its lease ends, as after a crash. That is a weaker stop than elsewhere, and the guide says so.
- **A load balancer keeps connections open** longer than Node does by default, and one that sends a request on a connection the server has just closed answers the customer with an error: AWS asks for a longer keep-alive on the server than on its balancer (page above). The server had no setting for it. It has now: `KEEP_ALIVE_MS`.

## Files, secrets and copies

- **No instance needs a disk of its own.** Documents and their originals, drafts, ledgers and leases live in PostgreSQL. Two instances share nothing else, so any number may run.
- **Secrets** come by reference in all three, read by the identity of the service. ECS can only put them into environment variables ([secrets](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html)); Cloud Run and Container Apps could mount files ([Cloud Run](https://docs.cloud.google.com/run/docs/configuring/services/secrets), [Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/manage-secrets)). All three modules use environment variables, so that there is one form. That is weaker than a file: whoever can read the environment of the process has them. The reader gets none, and its children start with an empty environment.
- **A changed secret** is seen when an instance starts. Restarting is a step of the guide.
- **Backups** are those of the managed database, with a point in time to go back to. Our own encrypted copy (`tools/backup.mjs`) writes to a disk that these services do not have, and is not part of the serverless recipes; the chart has it for clusters.

## Updates and the way back

Each service keeps the old version serving until the new one answers its health check: revisions of [Cloud Run](https://docs.cloud.google.com/run/docs/configuring/healthchecks) and [Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/revisions), and the rolling deployment of ECS with its [circuit breaker](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-circuit-breaker.html), which goes back by itself unless it is the first. **None of them runs a migration first.** The migration is a job of its own with the owner of the tables, started by the operator between two applies: first the image of the jobs changes, then the job runs, then the image of the services changes. A migration of the platform only adds until the release after ([0106](0106-blue-and-green.md)), so the way back is the image of the release before.

## The database

| | Private address | TLS that the server checks | An administrator who can make our roles |
|---|---|---|---|
| Cloud SQL | [Private Service Connect](https://docs.cloud.google.com/sql/docs/postgres/about-private-service-connect) | an authority for each instance ([SSL](https://docs.cloud.google.com/sql/docs/postgres/configure-ssl-instance)): `verify-ca` against that one alone is as good as a name | `CREATEROLE`, `CREATEDB`, no superuser ([users](https://docs.cloud.google.com/sql/docs/postgres/users)) |
| RDS | subnets without a way in | the authority of the region, which Node does not know ([SSL](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html)) | the same |
| Flexible Server | a delegated subnet and a private name | public authorities that Node knows ([TLS](https://learn.microsoft.com/en-us/azure/postgresql/security/security-tls)) | the same; from 16 it may make roles with `BYPASSRLS` ([access](https://learn.microsoft.com/en-us/azure/postgresql/security/security-access-control)) |

- The database is reached from nowhere but its network, so a person cannot make the roles from a desk. A job of the image does it (`tools/make-roles.mjs`).
- **Signing in to the database with the identity of the service** exists in all three. It needs a token that is fetched anew for each connection, from another address in each cloud. The driver can take a function in place of a password; the platform has no source of such tokens, and one that was never tried against a cloud would be a guess at the most sensitive place. Not done. The database is opened with a password that the operator puts into the key store.

## Firebase Hosting in front of Cloud Run

The plan names it. It is **not** put in front:

- It strips every cookie but `__session` ([cache](https://firebase.google.com/docs/hosting/manage-cache)). The console signs in with `__Host-` cookies, so **nobody could sign in to the console through it**.
- It ends every request after 60 seconds ([Cloud Run](https://firebase.google.com/docs/hosting/cloud-run)), which is our longest turn. Streaming is not mentioned.
- It reaches the service through its public `run.app` address, which must then be open to everybody ([ingress](https://docs.cloud.google.com/run/docs/securing/ingress)).
- Which host and which address of the customer arrive is not written down, and the platform tells tenants apart by the host.

In its place the module makes a global load balancer, which keeps the host and adds the address of the customer ([load balancer](https://docs.cloud.google.com/load-balancing/docs/https)). A site that is itself on Firebase Hosting embeds the widget as every other site does, with the script from the host of the platform.

## Images

Cloud Run fetches directly from Artifact Registry, and "public images from Docker Hub or GitHub Container Registry" ([deploying](https://docs.cloud.google.com/run/docs/deploying)); the others from any public registry their network reaches. Container Apps runs amd64 only.

## Read again in the review

- Readiness probes of Cloud Run and worker pools are generally available since June 2026 ([release notes](https://docs.cloud.google.com/run/docs/release-notes)); neither needs a beta stage.
- What network a reference of Container Apps to a vault needs is not written down, and the list of services that a closed vault lets through does not name Container Apps. The first place to look when an app does not start.
- A stopped database starts by itself after seven days, on RDS and on Flexible Server.

**What would change this decision:** a page, or a try on a real account, that shows the closed reader running; a stop longer than ten seconds on Cloud Run; a token source for the database.
