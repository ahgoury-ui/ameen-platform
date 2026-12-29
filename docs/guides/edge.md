# The key exchange at the edge

TLS ends in front of the platform: at Caddy, at a load balancer, at the ingress of a cluster. That edge agrees a key with each client. With the hybrid group **X25519MLKEM768** (X25519 together with ML-KEM-768, TLS 1.3 only) a connection that is recorded today is not opened later by breaking X25519 alone. The platform calls an edge that offers it **post-quantum-ready**, and claims nothing beyond that. Reasons: [0118](../decisions/0118-signing-service-and-edge.md).

What this covers and what not:

- The key exchange between a client that offers the group and the edge. A client that does not offer it gets a classical exchange, and nothing here refuses such a client.
- Not the certificates: they and their signatures are classical at every edge named here.
- Not the way from the edge to the server, which each recipe makes in its own manner (one machine, a network of pods, the network of a cloud).

## Asking an edge

```
node tools/check-edge.mjs chat.shop.example
"${ENGINE:-docker}" run --rm "$AMEEN_IMAGE" tools/check-edge.mjs chat.shop.example
```

It opens one TLS 1.3 connection that offers X25519MLKEM768 and no other group, sends nothing, and closes it. It needs a Node whose OpenSSL has the group (OpenSSL 3.5 or later) and no part of the platform; where the Node cannot offer it the script says so and gives no verdict. The test of the systemd recipe runs it with the Node of the release.

| Exit | Line | Meaning |
|---|---|---|
| 0 | `OFFERED` | the edge completed the handshake with that group |
| 1 | `NOT OFFERED` | the edge refused that group with an alert of TLS and answers with another; the line names which, also when it is one few clients use |
| 2 | `NOT CHECKED` | no verdict: nobody answered, the connection that offered the group was reset or left without an answer (it may have been dropped on the way, which says nothing of the edge), the certificate is not trusted, or this node cannot offer the group |

`--servername <name>` asks for a name other than the host that is connected to, `--ca <file>` trusts further certificates, `--insecure` asks whoever answers without checking the certificate and says so in its line, `--json` prints the result as data. Run it after each change of the edge and after each update of what the edge is made of: it says what one edge did for one connection.

## Recipe by recipe

Looked up on 2026-12-29. A maker may change this; the script is what tells you about your own edge.

| Recipe | Edge | X25519MLKEM768 | Checked how |
|---|---|---|---|
| Compose | Caddy, from the recipe | offered, by default | the test of the recipe asks its Caddy with the script |
| One machine with systemd | Caddy, yours: from 2.10.0 on | offered, by default | by you, with the script; the test of the recipe asks the Caddy of the Compose recipe, put on a machine |
| Helm on Kubernetes | the ingress controller of the cluster, not part of the chart | depends on the controller: see below | by you, with the script; the notes of the chart say so |
| Helm on OpenShift | the router of the cluster | depends on the version: see below | by you, with the script |
| Google Cloud, without a cluster | the external Application Load Balancer the module makes | offered, by default | by you, with the script, once the certificate is there |
| AWS, without a cluster | the Application Load Balancer the module makes | offered: the module names a security policy that has it | a test of the module fails with a policy that has not; by you, with the script |
| Azure, without a cluster | the ingress of Container Apps | **not promised: Microsoft documents nothing about it** | by you, with the script |
| A cluster in a cloud | the controller you install: see Kubernetes below | | by you, with the script |

### Caddy (Compose, systemd)

Caddy offers the group by default from version 2.10.0 on, and the Caddyfile of the recipes sets no `curves`, so the default stands. A `curves` line of your own replaces the default: leave it out, or put `x25519mlkem768` first. The image of the Compose recipe is Caddy 2.11.9; the script was run here against it (offered), and against the same image with `curves x25519 secp256r1` (not offered, exit 1). On a machine with systemd the Caddy is the one your system installs: ask it for its version.

- "Caddy now supports the standardized `x25519mlkem768` cryptographic group by default." Release notes of Caddy 2.10.0, <https://github.com/caddyserver/caddy/releases/tag/v2.10.0>
- "`curves` specifies the list of EC groups to support. It is recommended to not change the defaults." <https://caddyserver.com/docs/caddyfile/directives/tls>
- Go, which Caddy is built with: "The new post-quantum X25519MLKEM768 key exchange mechanism is now supported and is enabled by default when Config.CurvePreferences is nil." <https://go.dev/doc/go1.24>

### Kubernetes

The chart makes an Ingress for the controller you name, or only a Service (`expose.kind: tls-elsewhere`). What the controller is built on decides.

- **NGINX-based controllers**: offered when the controller's OpenSSL is 3.5 or later and no curve list is set. "Without an ssl_ecdh_curve setting, NGINX uses the OpenSSL default group list, which starts with X25519MLKEM768." <https://blog.nginx.org/blog/pqc-nginx>; OpenSSL 3.5: "The default TLS supported groups list has been changed to include and prefer hybrid PQC KEM groups." <https://github.com/openssl/openssl/blob/openssl-3.5/NEWS.md>. For ingress-nginx of the Kubernetes project, which OpenSSL its image has was not found in its own documents; the project was retired in March 2026 (<https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/>). A `ssl-ecdh-curve` setting without the group takes it away.
- **Envoy-based controllers**: by default from Envoy 1.40.0 on. "Added `X25519MLKEM768` (hybrid post-quantum key exchange) to the default ECDH curves for both upstream and downstream TLS connections". <https://www.envoyproxy.io/docs/envoy/latest/version_history/v1.40/v1.40.0>. Before that it has to be listed.
- **Traefik**: by default where it is built with Go 1.24 or later and `curvePreferences` is not set. <https://doc.traefik.io/traefik/security/tls-algorithms/>
- **HAProxy-based controllers**: where the build has it, listed in `ssl-default-bind-curves`. <https://www.haproxy.com/blog/how-to-enable-post-quantum-cryptography-and-tls-termination-with-haproxy>
- **AWS Load Balancer Controller**: the policies of the AWS section below, by the annotation `alb.ingress.kubernetes.io/ssl-policy`. Without it the controller uses a policy that does not offer the group. <https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/guide/ingress/annotations/>
- **Ingress and Gateway of GKE**: they make Google's load balancers, for which the Google section below holds; Google's page about them does not speak of it.
- **Application Gateway for Containers (Azure)**: not offered. Its TLS policies list the curves P-384 and P-256, and "Protocol versions, ciphers, and elliptical curves not specified in the table above aren't supported and won't be negotiated." <https://learn.microsoft.com/en-us/azure/application-gateway/for-containers/tls-policy>

### OpenShift

The router is the cluster's. Red Hat names it capable from OpenShift 4.22 on (<https://access.redhat.com/security/pqc/openshift>). Whether it is on without a step of yours is said differently in Red Hat's own places: that page asks for a setting on 4.22, and the documents of the version after it say that the group "is enabled by default in the `Old`, `Intermediate`, and `Modern` predefined TLS profiles", not in a `Custom` one, and is left out in FIPS mode (<https://github.com/openshift/openshift-docs/blob/main/modules/tls-profiles-understanding.adoc>). Before 4.22 nothing says that the router offers it. So: ask your router with the script. This was not tried on an OpenShift cluster.

### Google Cloud

The module makes a global external Application Load Balancer with an SSL policy, and sets nothing about the key exchange, so Google's default holds: "`X25519MLKEM768` key exchange is enabled by default on all load balancers that support SSL policies", "Since October 2026, it has been enabled by default in Google Cloud load balancers." <https://docs.cloud.google.com/load-balancing/docs/ssl-policies-concepts>, <https://docs.cloud.google.com/load-balancing/docs/post-quantum-tls>. A policy can put it off until October 2027 (`DEFERRED`); the module's does not. It applies to the connection between the client and the load balancer.

### AWS

The listener of the module uses the security policy `ELBSecurityPolicy-TLS13-1-2-PQ-2025-09`: TLS 1.2 and 1.3 with the ciphers of the policy it had before, and the hybrid groups in front. "Security policies with PQ in their names offer hybrid post-quantum key exchange." "The hybrid post-quantum policies support the `X25519MLKEM768`, `SecP256r1MLKEM768`, and `SecP384r1MLKEM1024` groups." "Hybrid post-quantum key exchange is available on TLS 1.3 connections only." <https://docs.aws.amazon.com/elasticloadbalancing/latest/application/describe-ssl-policies.html>. The policy the module had before, `ELBSecurityPolicy-TLS13-1-2-2021-06`, does not list the group; a test of the module fails when it is put back. **A load balancer made by an earlier version of the module changes its policy at the next `apply`**: read the plan before you apply it. By the tables of that page the two policies list the same protocols and the same ciphers, and differ in the groups.

### Azure

The module makes Container Apps, whose own ingress ends TLS. Microsoft's page says of it only that it serves "HTTPS endpoints that always use TLS 1.2 or 1.3, terminated at the ingress point" (<https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview>): nothing about key exchange groups, and no setting for them. Microsoft's note on the hybrid exchange for App Service says that "Azure Functions on Azure Container Apps are not included in this rollout" (<https://azure.github.io/AppService/2026/11/09/post-quantum-tls-app-service-azure-functions.html>). **So this recipe is not post-quantum-ready as far as anybody has written down.** Ask your address with the script: it tells you what it does today.

If you need it: Azure Front Door (Standard and Premium) offers the group in its default policy, and "Hybrid methods require TLS 1.3" (<https://learn.microsoft.com/en-us/azure/frontdoor/tls-key-exchange-policy>). The module makes no Front Door; one of yours in front of the Container Apps covers the connection from the client to Front Door, and not the one from there on. Application Gateway v2 documents no such group.

## Limits

- The script was run here against Caddy and against edges made for its tests. What the table says of the clouds, of OpenShift and of ingress controllers is from their makers' pages on the date above and was not tried.
- It asks one address once. An edge of several machines, or one that answers differently by region, may differ between two questions.
- An edge may offer the group and a client may not ask for it. Nothing in the platform records which key exchange a connection used.
