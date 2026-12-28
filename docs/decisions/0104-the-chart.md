# 0104 — The chart

Date: 2026-12-28. Work package: WP14, part B1.

**Decision.** One Helm chart for Kubernetes and OpenShift, `deploy/helm/ameen`. How documents are read in it is decision [0103](0103-the-closed-reader-in-a-cluster.md).

- **It does not render until the operator has decided.** The schema refuses every word it does not know and every wrong value; `_check.tpl` names everything else that is missing, all at once, as the server does at its start. No default stands in for a decision about the reader, the certificates, the proxies, the network or the image. A tag in place of a digest is accepted by its own name (`acceptTag`).
- **Secrets are names of objects that are there.** No field takes a value of one. A reference such as `file:model-key` in the settings or routes for which no Secret is named is refused when rendering, and not found out by the first customer.
- **OpenShift differs in one word.** There no pod names a user or a group, because the namespace gives them; everything else is the same, so the strict rules are kept everywhere.
- **The lint is ours** (`tools/lib/restricted.mjs`): the rules of `restricted-v2` and of Pod Security `restricted`, and more where the platform promises more. Helm itself turns its YAML into JSON for it, so no reader of YAML is needed. It is our reading of those rules. Kubernetes' own check is on in the cluster test; an OpenShift was never asked.
- **The schema before the pods:** a hook that runs before an installation and before an upgrade, with the only Secret that holds the owner of the tables.
- **A pause of eight seconds before a pod stops**, during which it serves on: the cluster needs time to tell everybody that the pod is going. The server's own half second is meant for one balancer that asks `/readyz`. The pause is one of Kubernetes, so the image needs no shell.
- **Health is not for the world:** Ingress and Route name the five paths of customers and staff. On OpenShift that is five Routes for each host. Who may make an Ingress of their own at a controller that several share can lead it to this Service, also from another namespace, and reach `/livez` and `/readyz`, which say whether the server is up: the policy knows the controller and not who asked it.
- **The router writes `X-Forwarded-For` anew** (an annotation of each Route), because its pods have no range of their own and the network of the pods is trusted there. For an Ingress it is the operator's to say to the controller.
- **On an upgrade the migration runs under the policies of the release before.** A database that has moved is not reached and the upgrade fails, with no pod changed; the guide says how to move it. On a first installation the job runs before there is any policy.
- **The way out** is TCP 443 to public addresses. Private systems and the metadata address are opened by name (`network.alsoTo`). What has a public address is reachable on 443 and is not told apart: the API of the cluster where it has one, and pods and services with public addresses.
- **Everybody is a name too.** A peer that selects every namespace, or more than a /8, is refused unless `network.acceptEverybody` names the place.
- **An exception that is no part of its block** makes Kubernetes refuse the whole policy, and no schema says so. `tools/lib/network-policies.mjs` reads the blocks as Kubernetes does: `::ffff:0:0/96` is IPv4 to it, and in no block of IPv6.
- **The migration may take nine minutes and Helm waits ten.** The other way round Helm gives up while the job goes on.
- **The processor alone scales, and that of the server alone.** The reader's work on one document is no reason for another pod.
- **A change of settings brings new pods**, by a hash of them in the pod. Secrets are not seen by the chart, so after a change of one the operator starts the pods anew.
- **To stand still is a value of the chart** (`stopped`): no pod of the platform, no backup, no migration. `kubectl scale` would be undone or refused by the next upgrade, and by the object that scales. The restore is a job of the chart too, with the four secrets it needs, and does not render without `stopped`. It is not repeated by itself.
- **The files of the backups are reached by a pod that is asked for** (`backup.helper`), as the user they belong to and with no secret. The image has neither shell nor tar, so the guide streams a file through `kubectl exec` and compares its hash.
- **A question for a name is asked again after one second, five times**, by every pod: decision [0108](0108-a-lost-question-for-a-name.md).
- **A backup has an end** (`backup.deadlineSeconds`, three hours): one that waits for a volume that is not there would otherwise keep every later night from beginning.
- **Known and left:** when the scaling by load is switched on in a release that runs, Kubernetes takes one pod as the number for a moment. A changed ConfigMap of the operator's authority starts no pod anew, as the chart does not see it.

**The test cluster** is kind, in GitHub, with three nodes. The pods speak with a model, a sign-in and a shop that the test serves over TLS with an authority of its own, and the commands of the guide are run as they are written. An update and a deleted pod may make no customer wait longer than five seconds for an answer, nor repeat more than three tries (the first run repeated none); an update that stops the old pods first must exceed that, so the bound is known to notice. Requests come in by a port of the nodes and not by an ingress controller, because a controller tries again by itself and would hide what the test looks for.

**Not tried:** an OpenShift; an ingress controller; autoscaling under load; a network plugin other than kind's; arm64; pictures in a cluster.
