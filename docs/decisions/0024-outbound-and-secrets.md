# 0024 — Outbound requests and secret stores of the model gateway

Date: 2026-12-25. Work package: WP05.

## One way out

Every request of `@ameen/model-gateway`, to providers and secret stores, goes through `outbound/guard.ts` with one injected fetcher.

- Only to origins (scheme, host, port) in the operator's configuration. No address comes from a tenant, a request or an answer.
- `https`, unless the operator allows plain `http` for that destination.
- Redirects are refused, not followed.
- Machine metadata addresses are refused, except for the sign-in of a secret store. Providers and secret stores have separate guards, so a provider route cannot reach them.
- Bounded: total time, silence between two parts, size of the answer. Closing or giving up aborts the connection.
- Credentials that go in a header are passed as `SecretValue` and revealed only there. A value that cannot be a header is refused before the runtime can repeat it in an error.
- Three sign-ins have their secret in the request **body**, as their protocols want it: Vault AppRole (`secret_id`), Azure workload identity (`client_assertion`), Google federation (`subjectToken`). The body is built where the secret is read and given only to the guard. Neither a body nor an answer is ever put in an error, a log, a ledger entry or a usage event; a test has each of the three services repeat the request and looks for the secret.
- A failure of the network says whether the request can have left (`sent: false` when no connection came about).

Not covered: the guard checks names, not the addresses they resolve to. The hosts are the operator's own choice, so this is accepted here. Connectors, whose addresses tenants influence, need a stricter guard (WP06).

## Secrets

`createSecrets` implements the kernel's `SecretsPort` over adapters. No vendor SDK is used.

| Reference | Sign-in |
|---|---|
| `env:NAME` | — |
| `file:path` below one directory; a link that leads out is refused | — |
| `azure-kv:vault/secret[/version]` | managed identity, or a workload token exchanged at the directory |
| `aws-sm:name[#field]` | keys by reference, container endpoint, or the machine's role (IMDSv2); requests signed with SigV4 over the kernel's HMAC |
| `gcp-sm:project/secret[/version]` | the machine's service account, or workload identity federation with optional impersonation |
| `vault:mount/path#field` (KV version 2) | token or AppRole |

- Values of remote stores are kept in memory for 5 minutes (`keepMs`, at most an hour, 0 for never). When a provider refuses a key it is dropped and read again, so a rotation is noticed at once. `env` and `file` are read each time. Sign-ins are renewed a minute before they end and once when the store refuses them.
- **Tenants** may use only references that begin with a prefix the operator set for the scheme, such as `kv/tenants/{tenant}/`. The id must be followed by a sign no tenant id can have. Locators with `..`, `%`, `//` or `\` are refused.
- Every failure is `credential_missing` with a reason of ours. What a store answered is never repeated.
- Provider keys are the operator's and are resolved in the platform's scope, outside the tenant's flow.

**Origin of the formats.** Azure's managed identity and Key Vault, and Google's metadata sign-in and Secret Manager, follow the earlier in-house adapters. AWS, Vault, Azure workload identity and Google federation are written from knowledge of the documentation. The SigV4 signer is checked against two published AWS examples. None was tried against a live store; each needs that before production.

**Not supported:** AWS web identity (IRSA), Azure App Service's own identity endpoint, Google service-account key files (they need RS256 signing, which the kernel does not have, and long-lived key files are what federation replaces), Vault KV version 1. Secret stores are asked once per request; there is no retry of a store that is down.
