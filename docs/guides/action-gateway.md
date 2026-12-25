# Action gateway

`@ameen/action-gateway` is the only way an action reaches a system. It implements the kernel's `ActionGatewayPort`: `request` and `confirm`. A request is checked, decided by policy, confirmed where that is asked, bound to an executor, carried out once, and its result is mapped and masked. Every call ends in one receipt. The package depends on `@ameen/kernel` only. Reasons for the choices: [0025](../decisions/0025-action-pipeline-receipts-and-requests.md) to [0031](../decisions/0031-token-exchange-adapter.md).

## Wiring (in `server` only)

```ts
const outbound = createOutbound({
  transport: createNodeTransport(),
  resolver: createDnsResolver(),
  allow: [{ origin: 'https://erp.internal.example:8443', tenants: ['demo-shop'] }],   // the operator's exceptions
});
const gateway = createActionGateway({
  storage: store.storage, ledger: trust.ledger, policy: policy.engine, packs, identity, secrets,
  connectors: { outbound, postgres: createPgClientFactory(), filesRoot: '/var/lib/ameen/files' },
  hooks: { 'orders.lookup-hook': hook },      // pack hooks, by the id a binding names
  fixtures,                                   // demonstration data, for demo tenants only
});
for (const kind of gateway.changeKinds) policy.approvals.register(kind);
```

Calls must run inside the tenant's flow (`withTenant(tenant, …)`): the gateway reads the tenant's mode, status, residency and autonomy ceiling from it. Outside it every request is refused with `tenant_missing`.

| Option | Default | Meaning |
|---|---|---|
| `limits.maxArgumentBytes` / `maxTextChars` | 32 KiB / 4096 | Arguments of one request; one text argument |
| `limits.maxResultBytes` | 256 KiB | The mapped result, and what a connector reads of an answer |
| `limits.defaultTimeoutMs` / `maxTimeoutMs` | 10 s / 60 s | When the action names no timeout; the most any action gets |
| `limits.readRetries` / `retryDelayMs` | 2 / 200 ms | Further attempts of a read that is safe to repeat |
| `limits.confirmationMs` / `maxConfirmationMs` | 10 min / 24 h | How long a confirmation may be answered |
| `limits.requestRetentionMs` | 7 days | How long an idempotency key answers with its first outcome |
| `limits.breakerFailures` / `breakerOpenMs` | 5 / 30 s | When a connector is left alone, and for how long |
| `secretSchemes` | `env`, `file` | Schemes a binding or connector may name; pass those of the configured secret stores |
| `clock`, `crypto`, `ids`, `wait` | kernel defaults | Injected in tests |

## A request

```ts
const outcome = await gateway.request(scope, {
  actionId: 'orders.refund', args: { orderId: 'o-1', total: '120.00' },
  actor, customer, principal, channel, sessionId, turnId, strategyLevel: 'L3',
  idempotencyKey,
});
```

| Outcome | Meaning |
|---|---|
| `executed` | Done. `result` is mapped and masked |
| `confirmation_required` | Nothing was done. `confirmation.token` goes to the customer's client; `confirmation.summary` is what to show |
| `step_up_required`, `escalated`, `denied` | Policy's decision |
| `declined` | The customer said no |
| `failed` | A refusal or a failure: `error.code` and the governed message for it. Nothing of the cause |

Every outcome names its receipt. The stages, and the codes of each, are in decision 0025.

- **The same `idempotencyKey` never executes twice.** Sent again with the same request it returns the first outcome; with another request, or while the first is running, `conflict`.
- **Arguments** are checked against the action's slots: unknown names, wrong types, and values out of bounds are refused before policy is asked.
- **A slot with `bind: 'customer.id'`** is set by the gateway from the authenticated customer. A request that carries another value is refused; an unidentified customer cannot use the action.
- **A write of risk `high` or `critical`, and an action with `confirmation: 'always'`**, is confirmed even when policy allows.
- **Policy that gives no decision** refuses the request (`unavailable`).

## A confirmation

```ts
const outcome = await gateway.confirm(scope, { token, accepted: true, actor, customer, principal, sessionId, turnId });
```

- The token is single use, expires, and is answered by the customer it was asked of, in the session it was asked in. From another session, customer or tenant it is refused, and stays usable for the right one.
- Answered twice, it executes once; the second answer gets the first outcome.
- Policy is asked again as the request that was proposed (same request id, session, actor, arguments), so a limit counts the request once. If the rule set or the action changed since the question, the token is void.
- Under dual control (`confirmation.dualControl` in the decision) the answer comes from a member of staff with `conversations.handle` who is not a person of the request.
- The pending action holds no token of the caller. An action that runs as the caller runs as whoever answers: pass the principal of the answering turn.

## Bindings and connectors

A tenant's binding or connector takes effect through maker–checker:

```ts
const proposal = await gateway.connectors.propose(scope, connector, engineer);      // config.propose; changes nothing
const change = await policy.approvals.submit(scope, { kind: CONNECTOR_KIND, payload: proposal.payload, reason, maker: engineer });
await policy.approvals.decide(scope, change.id, { checker: risk, approve: true });  // config.approve; another person
await policy.approvals.apply(scope, change.id, { by: engineer });
// the same with gateway.bindings and BINDING_KIND
await gateway.bindings.revoke(scope, 'orders.refund', engineer);                    // one person: it only takes away
```

Resolution order: the tenant's binding, the pack's default, demonstration data for a `demo` tenant. A revoked tenant binding refuses. **A live tenant without a binding is refused.** A write through a pack default needs `approval.state: 'approved'` in the pack.

A REST connector and its bindings:

```json
{
  "id": "orders", "kind": "rest", "displayName": "Order system", "region": "ae-1",
  "location": "https://orders.demo-shop.example/api", "credentialRef": "env:ORDERS_TOKEN",
  "readOnly": false, "enabled": true,
  "settings": { "operations": {
    "getOrder": { "method": "GET", "path": "/orders/{orderId}" },
    "refundOrder": { "method": "POST", "path": "/orders/{orderId}/refunds", "idempotencyHeader": "idempotency-key" } } }
}
```

```json
{
  "actionId": "orders.refund", "version": "1", "source": "tenant",
  "target": { "kind": "connector", "ref": "orders", "operation": "refundOrder" },
  "argumentMapping": [
    { "to": "/path/orderId", "from": "/orderId" },
    { "to": "/body/total", "from": "/total" },
    { "to": "/body/reason", "template": "refund of {{/orderId}}" } ],
  "resultMapping": [ { "to": "/refundId", "from": "/refundId" } ],
  "settings": { "resultMasking": [ { "path": "/card", "strategy": "drop" } ] },
  "secrets": {}
}
```

| Connector | Parameters after mapping | Settings |
|---|---|---|
| `rest` | `path`, `query`, `headers` (declared ones), `body` | `operations`; `auth: { scheme: 'bearer' \| 'header', header }`; `healthPath`; `runAs: 'caller'` with `audience` |
| `postgres` | values by pointer | `queries: { name: { sql, params: ['/pointer' \| '$idempotencyKey'], access, maxRows } }`. The secret is the connection address |
| `csv` | filter values by pointer | `views: { name: { where: { column: '/pointer' }, columns, maxRows } }`. `location` is a file name below `<filesRoot>/<tenant id>/` |
| `sqlserver`, `excel` | as `postgres`, as `csv` with `sheet` | **No driver and no parser ship.** Offered only when the server passes `connectors.sqlServer` (a client factory) or `connectors.excel` (a reader). Otherwise a binding to them is refused |

**Run as the caller.** With `runAs: 'caller'` the customer's own token is exchanged for a credential for the connector's `audience`. Without the customer present, in person or through the customer's own agent, the call is refused with `credential_missing`. The connector's own credential is never used in its place.

**Masking.** `resultMasking` of the action and of the binding both apply, on the mapped result: `drop`, `redact`, `partial` (`keepLast`), `hash`; `*` in a path stands for every member or item. The unmasked result is not returned, stored, or written to a receipt, a ledger entry or an error.

## Outbound guard

Connector addresses must be `https` and resolve to public addresses only; the connection is pinned to the checked address; redirects are refused. A system on a private network, or one that speaks plain `http`, is reached only through an `allow` entry the operator gives at start. Nothing a tenant can store adds one. See decision 0030.

## Token exchange

```ts
const exchanger = createTokenExchanger({ outbound, secrets, clock, services: {
  'shop-login': { tokenEndpoint: 'https://login.demo-shop.example/oauth/token', clientId: 'ameen', clientSecretRef: 'env:STS_SECRET', audiences: ['https://orders.demo-shop.example'], tenants: ['demo-shop'] } } });
const identity = createIdentity({ …, exchangers: { rfc8693: exchanger } });
await identity.exchanges.configure(scope, { audience: 'https://orders.demo-shop.example', exchanger: 'rfc8693', settings: { service: 'shop-login' }, by });
```

The tenant's settings name one of the operator's services and may add a `scope`. An address in them is ignored.

## Limits of this package

- Not built: an SQL Server driver, an Excel parser, the `mcp` executor (WP11), mandates for level L4, enforcement of an action's `resultSchema`.
- The PostgreSQL connector and the token exchange adapter were not tried against a real database or token service in this work package.
- The circuit breaker is per process. A request whose process died while executing answers `conflict` for its key until the record expires.
- The guard cannot see what a public host does with a request. The platform is designed to support compliance with rules on approval and data minimisation; using it does not by itself make a deployment compliant.
