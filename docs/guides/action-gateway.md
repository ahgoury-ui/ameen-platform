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
  hooks: packs.hooks,                         // pack hooks: a lookup by tenant and id, or a map for every tenant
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
- **`gateway.lookup(scope, { idempotencyKey })`** says what became of a key without sending anything: `none`, `received`, `awaiting_confirmation`, `in_progress`, or `settled` with the first outcome. It reads the request's record (kept for `requestRetentionMs`) and starts nothing, repeats nothing and writes no receipt. It is for a caller that was interrupted and must not send a write a second time to find out.
- **`gateway.withdraw(scope, request)`** closes a key, unless something was started under it. After `withdrawn`, no request and no confirmation under the key carries out anything, on any node, also one that is still on its way; a confirmation that was asked is removed. `in_progress` and `settled` change nothing and say what stands. A receipt records the closing (`resolution`, `refused`, `conflict`). If it rejects, nothing may be concluded. It is for a caller that was interrupted and means to ask again under a new key ([0122](../decisions/0122-workflows-that-outlive-a-process.md)).
- **Arguments** are checked against the action's slots: unknown names, wrong types, and values out of bounds are refused before policy is asked.
- **A slot with `bind: 'customer.id'`** is set by the gateway from the authenticated customer. A request that carries another value is refused; an unidentified customer cannot use the action.
- **A write of risk `high` or `critical`, and an action with `confirmation: 'always'`**, is confirmed even when policy allows.
- **Policy that gives no decision** refuses the request (`unavailable`).

## A confirmation

```ts
const outcome = await gateway.confirm(scope, { token, accepted: true, actor, customer, principal, sessionId, turnId });
```

- The token is single use, expires, and is answered by the customer it was asked of, in the session it was asked in: `actor` must be of kind `customer`, acting for nobody else. From another session, customer, actor or tenant it is refused, and stays usable for the right one.
- Answered twice, it executes once; the second answer gets the first outcome.
- The answer passes every check a new request passes at that moment, through the same code: tenant status, ceilings, the arguments against the action, the identity a bound argument needs, then policy, asked as the request that was proposed (same request id, session, actor, arguments), so a limit counts the request once. A tenant that is suspended, a ceiling that was lowered or a customer who is no longer signed in refuses as for a request, and the token stays. If the rule set or the action changed, or the decision now asks for more (a second person, a shorter time that has passed), the token is void.
- A pending action that expires while its answer is being checked is not carried out.
- Under dual control (`confirmation.dualControl` in the decision) the answer comes from a member of staff with `actions.confirm` who is not a person of the request. `gateway.held.list(scope)` lists what waits for one.
- The pending action holds no token of the caller. An action that runs as the caller runs as whoever answers: pass the principal of the answering turn.

## Writes nobody knows the end of

A write is noted before it starts and the note goes when its outcome is known. What is left was interrupted, or the system did not answer. `gateway.unfinished.list(scope)` lists those that can no longer be running. **They are never sent again.** Staff with `actions.settle` look in the system itself and record what they found:

```ts
await gateway.unfinished.settle(scope, id, { principal: operations, carriedOut: true, note: 'refund 8841 is in the order system' });
```

That writes the missing receipt and settles the request. Decision [0057](../decisions/0057-second-person-and-interrupted-writes.md).

The list also holds writes whose outcome is known and whose receipt could not be written yet, for instance while the ledger cannot sign: `reason: 'receipt_outstanding'`, with `outcome` as the receipt will state it. Nothing is to be found out for these, and `settle` refuses them (`conflict`, reason `receipt_outstanding`), so that nobody records "not carried out" over a change that was carried out. Each look at the list tries the receipt again and says `actions.receipt.outstanding` in the log while it cannot be written; the item goes when it can. Its note keeps the receipt beyond the time the request itself is forgotten.

A write whose request record is damaged, so that what is stored for it is no such record or does not open, is listed with `reason: 'request_unreadable'`: nobody can say here whether it has an outcome. The other writes are listed as they are, the round of the server counts it with them, and only its own `settle` is refused (`integrity_failed`, reason `request_unreadable`), since what staff recorded could stand in the place of an outcome that is known. It stays until the record of the request is forgotten after its time (`requestRetentionMs`); from then on it is an interrupted write like the others. A store that does not answer is another matter and is told apart by the code of the error: then `list` and `settle` reject with `unavailable`, and nothing is said of any write. A customer who asks for their data is given each write as what is known of it at that moment, read in the same way and without writing anything: `receipt_outstanding` with its outcome, `request_unreadable`, or interrupted.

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

`registry.proposal(scope, id, digest)` gives what a change would put in force, for whoever decides on it. A change with `digest: null` takes a binding or connector away, back to the pack's default.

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

A system that none of these can reach needs a connector of your own, which is given to the server when it starts: [Write a connector](write-a-connector.md).

**Run as the caller.** With `runAs: 'caller'` the customer's own token is exchanged for a credential for the connector's `audience`. Without the customer present, in person or through the customer's own agent, the call is refused with `credential_missing`. The connector's own credential is never used in its place. Only the `rest` kind can run as the caller. Every other kind, a pack hook, and any executor or adapter that does not declare it (`runsAsCaller`, `carriesDelegated`) refuses such a binding with `credential_missing`.

**A PostgreSQL connection secret** is a whole address, `postgres://user:password@host[:port]/database`. All four parts are required. Nothing is taken from `PG*` variables or a password file of the server's process.

**How a write ends.** `executed`, also when the system took it (2xx) and its answer cannot be used: the result is then `{ "omitted": "<reason>" }`. `failed` with the system's refusal when it refused. `failed` with `outcome_unknown` when nobody said: a timeout, a broken connection, a 5xx status, a redirect. Do not send such a request again under a new key without looking at the system.

**Masking.** `resultMasking` of the action and of the binding both apply, on the mapped result: `drop`, `redact`, `partial` (`keepLast`), `hash`; `*` in a path stands for every member or item. Each rule names a place in the result as received, whatever the order of the rules: nothing is removed until every rule has been applied. With a result mapping the rules are tried on the system's answer and on the mapped result; the mapping reads the answer as it was received (a dropped list item does not shift the others), a hidden value stays hidden wherever the mapping carries it, and is masked once. A mapping that copies the source of a masked place to a place no rule covers is refused. The size bound (`maxResultBytes`, 256 KiB) holds for the result before masking and for what leaves after it. The unmasked result is not returned, stored, or written to a receipt, a ledger entry or an error.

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

## Tool servers

A connector of kind `mcp` calls the tools of a tool server over Streamable HTTP, and only those its `settings.tools` names, as they were when they were approved. A tool that is defined otherwise since is refused with `tool_changed`. Example: [Connect your own system](connect-systems.md); decision [0066](../decisions/0066-tool-servers.md).

`gateway.explore` is for whoever connects a system: it reads a document or a list of tools, and tries one read of a drafted binding. It uses a credential only for a connection that was approved as it stands.

## The shape of a result

An action may have a `resultSchema`, in the words `type`, `properties`, `required`, `additionalProperties` (yes or no), `items`, `enum`, `const` and bounds. The mapped result is checked against it before the masks. One that does not fit is not returned; a write stays recorded as carried out. Decision [0067](../decisions/0067-shape-of-a-result.md).

## What is remembered of a decision

With the option `facts` (the kernel's `DecisionFactsPort`) the gateway hands over what policy was asked, once the request has its outcome and its receipt. It waits for nothing and a failure there fails no request. The yes to a question is not handed over: it is no request of its own. What is kept, and what for: guide [Policy](policy.md#the-effect-of-a-change-on-past-requests).

## Limits of this package

- Not built: an SQL Server driver, an Excel parser, mandates for level L4.
- SQL Server and Excel are injected-only by decision: no driver or parser is a dependency.
- The token exchange adapter was not tried against a real token service in this work package. The PostgreSQL connector's test against a real database runs only with `TEST_POSTGRES_URL`.
- Masking cannot know that a field is sensitive when no rule names it or anything mapped from it.
- The circuit breaker is per process. A request whose process died while executing answers `conflict` for its key until the record expires.
- The guard cannot see what a public host does with a request. The platform is designed to support compliance with rules on approval and data minimisation; using it does not by itself make a deployment compliant.
