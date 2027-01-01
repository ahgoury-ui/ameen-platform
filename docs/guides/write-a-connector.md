# Write a connector

For a developer who has a system that the platform cannot reach yet. First the question whether you need code at all. Most do not.

The example is the stockroom of a small shop, a program that does not exist. All of it is in [`docs/examples/connector`](../examples/connector). Two tests hold it: one puts the contract of every connector to it, the other starts a server with it and lets a customer ask.

## Do you need code?

| Your system | What to use | Code |
|---|---|---|
| has an OpenAPI 3 document | the wizard, [Connect your own system](connect-systems.md) | no |
| is a tool server (MCP over HTTP) | the same wizard | no |
| answers JSON over HTTP, without a document | a connection of kind `rest`, written by hand under **Connections** | no |
| is a PostgreSQL database | kind `postgres`: you write the statements, customers never do | no |
| gives you a CSV file | kind `csv` | no |
| is SQL Server or an Excel file | kinds `sqlserver` and `excel`: no driver and no reader ship. Whoever wires the gateway in a program of their own can pass one. The started server has no setting for it | yes |
| needs a signature over the request, a format that is not JSON, or several requests for one answer | a connector of your own, below | yes |

The settings of each kind are in [Action gateway](action-gateway.md#bindings-and-connectors).

Think once more before you write code. A small service of yours in front of the old system, with an OpenAPI document, does the same. It runs beside the platform and not inside it, so a fault in it cannot harm the platform, and an update of the platform does not touch it. Write a connector when you cannot run such a service.

**A connector runs inside the server, with its rights.** It is reviewed like the platform's own code. Nothing isolates it.

## What the platform does, and what is left for you

Before your code is called, the platform has checked who asks, what the rules say, the customer's yes, and that two people approved the connection and the binding. Afterwards it maps, masks, limits and records. Your connector has five duties:

1. Say what it can do, and which operations **change something**.
2. Refuse everything that can be refused **before** anything is sent.
3. Send the **key** of a write along, so that the system does nothing twice.
4. End each call honestly: done, refused, or **not known**.
5. Tell no secrets: not in an answer, an error or a log.

## Step 1: say what it can do

```ts docs/examples/connector/stockroom.ts
const OPERATIONS: readonly ConnectorOperation[] = [
  { name: 'find', access: 'read', inputs: [text('customer', 'personal'), text('parcel')], outputs: [text('parcel'), text('shelf'), text('mobile', 'personal')] },
  { name: 'move', access: 'write', inputs: [text('customer', 'personal'), text('parcel'), text('shelf')], outputs: [text('parcel'), text('shelf')] },
];
```

`discover` gives this list and `health` says whether the system is there. Neither changes anything. When you are not sure whether an operation changes something, call it a `write`.

Your connector also has a `kind`, such as `stockroom`. A kind that the platform has, or the same one twice, stops the start: `the kind rest is there already`.

## Step 2: refuse before you send

`prepare` does everything that can fail without the system: is there such an operation, is a write asked for as a write, are the values good, is the address permitted, is the secret there. Only then it returns something that sends.

```ts docs/examples/connector/stockroom.ts
    const operation = OPERATIONS.find(({ name }) => name === call.operation);
    if (!operation) throw fail(ErrorCodes.BINDING_MISSING, 'operation_missing');
    if (operation.access === 'write' && (call.access !== 'write' || connector.readOnly)) throw fail(ErrorCodes.FORBIDDEN, 'operation_is_a_write');
    const body = formOf(operation, call);
    const pinned = await outbound.check(tenantIdOf(scope), connector.location);
    const sign = await signerOf(secrets, scope, connector);
```

- **The address** goes through `outbound.check`. It refuses what the operator does not permit, such as an address in your own network that is not in `outbound` of the [settings](server.md#the-operators-settings). `outbound.send` then uses exactly the address that was checked, and follows no redirect. Never use `fetch` or a socket of your own: what is checked there is nothing.
- **The values** come from a customer. Encode them for the place they go to. The example lets `URLSearchParams` do it, and refuses a value that the operation does not name.

## Step 3: the secret is a reference

The connection holds where the secret is, never the secret:

```json docs/examples/connector/connection.json
  "location": "https://stockroom.demo-shop.example/ask",
  "credentialRef": "env:demo-shop_STOCKROOM",
```

Your code asks for it at each call, so that a new value holds at once:

```ts docs/examples/connector/stockroom.ts
  const secret = await secrets.resolve(scope, credentialRef).catch(() => Promise.reject(fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_unresolved')));
```

`secret.reveal()` is the only way to the value. Call it where you use it, and keep it nowhere. What a tenant may name is fixed by the operator with `tenantSecretPrefixes`; for the example `{ "env": "{tenant}_" }`.

## Step 4: a write happens once

The platform gives every write a key. It is the same whenever the same request comes again, for instance after a broken line.

```ts docs/examples/connector/stockroom.ts
  if (access === 'write') {
    // The stockroom does nothing twice under one number. Without a number nothing may be changed.
    if (!idempotencyKey) throw fail(ErrorCodes.VALIDATION_FAILED, 'key_missing');
    form.set('request', idempotencyKey);
  }
```

The platform itself never sends a write again. The key protects against everything else between you and the system. **If your system knows no such key**, look there first whether the change was already made, or do not offer the write. Never repeat a write in your connector.

## Step 5: say how it ended

This decides what the customer is told, and whether somebody has to look.

| What happened | What you do | What the platform makes of it |
|---|---|---|
| The system did it | return `{ data, truncated: false }` | `executed` |
| The system refused (4xx) | throw a code that says so: `not_found`, `conflict`, `validation_failed`, `credential_missing`, `rate_limited`, `forbidden` | `failed`. The customer hears that it was not done |
| Silence, a broken line, a fault of the system (5xx) | throw `timeout`, `unavailable` or `internal`; let errors of `outbound.send` through | of a write: **not known**. Staff find it under "Actions with an unknown outcome"; it is never sent again |
| The system said yes and you cannot read the answer | throw `unavailable` with `completed: true` in the details | `executed`, without a result |

```ts docs/examples/connector/stockroom.ts
  if (status === 404) return ErrorCodes.NOT_FOUND;
  if (status === 409) return ErrorCodes.CONFLICT;
  if (status === 429) return ErrorCodes.RATE_LIMITED;
  return status >= 400 && status < 500 ? ErrorCodes.VALIDATION_FAILED : ErrorCodes.UNAVAILABLE;
```

Two mistakes are expensive. To call a silence "refused" makes a customer order twice. To call a refusal "not known" gives staff work that is none.

An error carries a word of **yours**, such as `answer_unreadable`. Never what the system said: names and numbers of customers are in such texts.

**Time.** `call.timeoutMs` is how long the action may take, and `signal` ends it early. Give both to `outbound.send`. Add no waiting and no second try of your own: the platform repeats a read that is safe to repeat, and leaves a system alone that keeps failing.

**Size.** Give `maxResponseBytes`. An answer that is larger ends with an error; the example turns it into `completed: true` when it was the yes to a write.

## Step 6: personal fields

Return only what an action needs. The binding then chooses again: a field it does not name does not come through, and a rule masks what may not be seen in full.

```json docs/examples/connector/binding.json
  "argumentMapping": [
    { "to": "/customer", "from": "/customerId" },
    { "to": "/parcel", "from": "/order" }
  ],
```

```json docs/examples/connector/binding.json
  "settings": { "resultMasking": [{ "path": "/mobile", "strategy": "partial", "keepLast": 2 }] },
```

- `customerId` is what the platform knows from the sign-in. The customer cannot write another. **Your system must check that the parcel belongs to this customer.** The platform cannot know it.
- `classification: 'personal'` in step 1 tells whoever writes the binding. It masks nothing by itself.

## Step 7: put it to the contract

`holdsTheConnectorPort` in [`tools/tests/connector-port.ts`](../../tools/tests/connector-port.ts) asks a connector everything on this page: it lets your made-up system refuse, break, mumble and fall silent, and counts what arrived. The built-in `rest` passes the same. Copy [`tools/tests/guide-connector.test.ts`](../../tools/tests/guide-connector.test.ts), put your connector and a small copy of your system in, and run it:

```
node --conditions=ameen-source --import tsx --test tools/tests/guide-connector.test.ts
```

You see `pass 5`, `fail 0`. A connector that fails says what it broke, such as `the key reaches the system: twice under one key is once`.

## Step 8: start the server with it

The platform is started by a small program. Yours names the connector:

```ts docs/examples/connector/start.ts
  connectors: ({ outbound, secrets, clock }) => [createStockroomConnector({ outbound, secrets, now: () => clock.now() })],
```

```
npm run typecheck
node docs/examples/connector/start.ts
```

The log ends with `server.started`. The program takes the same environment variables as `npm start` ([Server](server.md#start-it)). Nothing under `packages/` changes.

## Step 9: connect it, two people

1. A member of staff who may propose opens **Connections** in the console, presses **Ask for a connection**, and puts in [`connection.json`](../examples/connector/connection.json) with the address and the reference of your system.
2. A second person approves it under **Approvals**, and it is carried out.
3. The same under **Actions** with [`binding.json`](../examples/connector/binding.json). It says which action goes to which operation.
4. Ask as a customer: "where is my order DS-20417". You see a card:

```
Track order
Order: DS-20417
State: on shelf B-12
Mobile: ****17
```

If it says that permission is missing, the operator does not permit the address: a private one, or one without `https`, must be in `outbound`. If it says that something is not set up, look at the secret and at the name of the operation in the binding.

## Limits

- The wizard, its sandbox and its trials know OpenAPI and tool servers only. A connection of your own kind is written as JSON.
- `npm run start:demo` takes no connectors. The test of step 7 has a server with a demo tenant, and is the quickest place to try.
- Only `rest` can run as the caller, with a credential exchanged from the customer's own sign-in. A binding with `runAs: "caller"` to your connector is refused.
- A tenant on [trial](trials.md) reaches no other system, through your connector either.
- The contract holds a connector over HTTP. For one that speaks something else, `outbound.checkHost` gives you the checked address, and the part of the contract about `outbound.send` is yours to hold.
- The ready container image starts the platform's own program. With a connector of yours you build an image that starts yours. That was not tried.
