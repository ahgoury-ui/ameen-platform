# Security events to a tenant's own SIEM

The platform can send the security events of a tenant to the security monitoring (SIEM) of that tenant: sign-ins, use of privileges, emergency grants, blocked attacks, and changes of keys and access. Decision [0112](../decisions/0112-security-events-to-a-siem.md) says why it is as it is. By default nothing is sent.

## Switch it on

1. The operator puts the secret of the receiver where credentials of this tenant lie: a place that `tenantSecretPrefixes` in the [operator's settings](server.md#the-operators-settings) gives to it, such as `env:demo-shop_SIEM`. An address inside the operator's network must be allowed there too, under `outbound`; a public https address needs nothing.
2. In the tenant's console, **Security events**, somebody with the role `security` or `tenant_admin` asks for it: the address, the reference to the secret, and the word before it, such as `Bearer` or `Splunk`.
3. A second person with `risk`, `security` or `tenant_admin` approves it under **Approvals**, and the first carries it out.

The page says whether events arrive, up to which record, and why not. Over the API: `GET /admin/api/security-export`, `POST …/changes`, `POST …/off`. Switching it off needs two people as well, and is the last event that is sent.

**Moving it to another address** is told to the old one, as the last event it gets; the new one begins with the same event. If the old one takes nothing for 15 minutes, everything it missed goes to the new one. One that never took anything is not waited for.

**The address is no place for a secret.** It is kept in the ledger and seen by everybody who may read the audit records. A query is refused; a token in the path, as some receivers of webhooks want it, cannot be recognised. Use a receiver that takes its secret in `Authorization`.

## What is sent

An https `POST` with up to 100 events, one JSON object on each line (`application/x-ndjson`), in the order of the ledger. Each is an event of [OCSF](https://schema.ocsf.io/1.10.0/) 1.10.0:

| Class | For |
|---|---|
| 3002 Authentication | sign-ins and sign-outs of staff, credentials that were refused |
| 3004 Entity Management | keys, roles, issuers, hosts, connections, rules, approvals, emergency grants, access that was denied |
| 2004 Detection Finding | attacks that were blocked, requests that were refused, a damaged ledger, a gap in this export |

- `metadata.uid` is the tenant, the number of the record and a part of its hash. **An event can come twice**, after a stop at the wrong moment: tell them apart by it.
- `metadata.sequence` grows and has gaps: what is no security event is not sent.
- `metadata.event_code` is the type of the record, such as `identity.api_key.issued`. The list is in `packages/server/src/security-export/events.ts`.
- `actor.user.uid` is a **code** for a person, the same for the same person. No name, mail address, message, reason or note is sent. Who it was, the tenant sees in its console under **Audit**, at the number of the record.

The receiver answers with a status from 200 to 299 when it has taken them. Everything else counts as not taken, a redirect too.

## When it does not arrive

The events stay in the ledger, and nobody waits: no customer, no member of staff. It is tried again within a minute, and after a while every five minutes. A secret is read again after a 401 or 403. When it works again, everything that was missed follows, in order. `ameen.security_export.failing` says for how long it has failed; the runbook is [Security events do not arrive](../runbooks/security-export-failing.md).

While the export is on, lost is only what retention removes from the ledger before it was sent. The receiver is told (`security.export.gap`), and so are the operator and the ledger. When it is switched off while the receiver fails, the rest is tried for one day and then left; it stays in the ledger, and no gap is recorded for it.

## Known limits

- Nothing is skipped. A receiver that refuses one certain event for good stops this tenant's export there; the page and the alert say so. It is put right at the receiver, or by a collector in between.
- Tried with receivers made for the tests, and against the published schema; with no product of a vendor. Some want another envelope than plain lines: put a collector of theirs between.
- Only `Authorization` with a secret. No client certificates, no signature of our own over the body.
- Events begin with the setting. What was recorded before is in an export of the ledger.
- A member of staff who calls the admin API with a token of their own, without the console, has no sign-in event; what they do has.
- What the operator does in the platform's own ledger goes to no tenant. What the operator does in a tenant's does.
- The setting is not in the file of a tenant's configuration: after a restore from such a file it is set again.
