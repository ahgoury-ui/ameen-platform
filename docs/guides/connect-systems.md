# Connect your own system

A tenant connects a system of its own in the console, under **Connect a system**: from an OpenAPI 3 document, or from a tool server (MCP). No code is written. Nothing reaches a customer before a second person has agreed. Decisions [0066](../decisions/0066-tool-servers.md) to [0072](../decisions/0072-what-a-draft-may-take-over.md).

## Try it with the demo

```
npm run start:demo
```

`http://localhost:8090` shows the addresses of two small systems that come with the demo: deliveries (OpenAPI) and points (tool server).

1. Open `http://demo-shop.localhost:8080/admin`, sign in as `demo-admin`, choose **Connect a system**.
2. Name it "Deliveries" and begin. Give the assistant a name and a color if you like, then **Keep and go on**.
3. Kind: a system with an OpenAPI document. Address: `http://localhost:8090/systems/deliveries`. Address of the document: `http://localhost:8090/systems/deliveries/openapi.json`. **Keep and read the document**.
4. Open `listDeliveries` and `moveDelivery` and use both. Write what customers say, such as "my deliveries" and "move my delivery". For `moveDelivery` write the two questions. Tick "I have looked" on both, then **Keep and go on**.
5. Try it: "move my delivery", `DL-1001`, `2030-01-20`, yes.
6. **Ask for approval**. Sign out, sign in as `demo-admin-2`, open **Approvals**, look, approve, and carry it out.
7. Open the demo page of `demo-shop`, sign in as the customer, and say "move my delivery". `http://localhost:8090/systems/changes` lists the changes that were made, and under `arrivals` every request for one that arrived, so you can see that it came once.

For the tool server, begin another draft: kind "tool server", address `http://localhost:8090/systems/points`, **Keep and read the tools**. Use `get_points` and `donate_points`:

- `get_points`: set "What it does" to **only looks something up**. The server says so itself, but its word is not enough, so the wizard proposes *changes something*. If you leave it, a customer who asks for their points is asked to confirm first. Customers say "my points".
- `donate_points`: leave *changes something*. Customers say "donate my points". Write the question for `points`, such as "How many points?".

## The steps

| Step | What to decide |
|---|---|
| 1. How the assistant presents itself | The name and color of the chat, and a notice of your own. The notice that this is an AI system always stays |
| 2. The system | Kind, address, and where the credential is kept. Paste the document, give its address, or let the tools be read |
| 3. What it may do | Which operations to use; for each its name, risk, what customers say, which inputs are asked, which fields are shown or masked |
| 4. Try it | A conversation in a sandbox with made-up answers |
| 5. Ask for approval | A reason. The screen lists what is still open |

A draft is kept on the server when you press **Keep**; the console warns before you leave with something not kept. If a colleague altered it in the meantime, you are told and look at it again. You can close the browser, and a colleague can go on with it.

**Credentials.** Write only where the credential is, such as `vault:kv/tenants/demo-shop/orders`. The operator says which stores there are and where a tenant's secrets lie. The value itself is never entered or shown. The reference must begin where the operator put your secrets (`tenantSecretPrefixes` in the [settings](server.md)). One that begins elsewhere is refused as soon as you keep it (`credential_not_for_tenant`), also when a connection or a binding is written by hand. You are not told whether there is a secret at a place: a reference in the right place without one fails with `credential_unresolved` when it is used. Without such a place set by the operator, no reference of a tenant works.

**What to look at in step 3.**

- The proposals come from names alone. "About a person" is marked wherever the name is not known to be harmless.
- "What it does" says *changes something* wherever it is not certain. Say *only looks something up* only if you know it.
- An input that is known to name the customer (`customerId`, `/customers/{id}`) is filled from the sign-in or left out. It cannot be asked for.
- An input that *may* name somebody, such as an account number or a reference, can be asked for. A customer can then write somebody else's. Use it only if your system checks that it belongs to the customer who is signed in. Whoever approves is told about each.
- What lets somebody in (passwords, PINs in every form, one-time codes and their seeds, recovery phrases, session ids, keys) can be neither shown nor asked for.
- Codes, links and tokens are left out of answers at first, since they may open something. Numbers of accounts and telephones are masked.
- Shown fields are the only ones that come through.

**What customers say.** Write whole wishes, "move my delivery" and not "delivery". A phrase of common words alone is refused, in English and in Arabic with its dialects: «بطاقتي» would take «أبغى أوقف بطاقتي». Your phrases come after the pack:

1. The pack's rules answer first. A phrase one of them answers is refused (`phrase_answered`), since it would never reach your action.
2. Then whatever the pack's patterns find an action for.
3. Then your phrases. The exception is a phrase of words the patterns take already, such as "my points": it comes before the patterns, because you wrote it on purpose.

Every plain request the pack knows that would go elsewhere is named on the screen. Look at the list: other messages that contain the same words go the same way.

**The name and the notice.** A text in which the assistant says of itself that it is a human ("I am a human", «أنا إنسان») is refused. Every other text that speaks of people is pointed out to you and to the second person, beside what is always said: "Ask for a human agent at any time" is honest, "Live support, Sara" may mislead. You two decide. A name without a color keeps the color that is in force.

**A connection you already have.** With its name in step 2 the draft adds operations to it. Its address, credential and all other settings stay as they are; a draft that says otherwise is refused.

**Several packs.** If your organisation runs on more than one pack and has no rules of its own, the wizard refuses with `rules_of_several_packs`: it could take over the rules of one pack only. Once, before the first system:

1. Open **Rules** and choose **Store a rule set**. The form holds the rules of all your packs, put together: what a pack allows is allowed for its own actions, and what it forbids or wants confirmed stays so. Nothing is in force yet.
2. Read it, change what you want, and store it. This needs `policy.propose`, and the next step `policy.approve`; `risk` and `tenant_admin` have both.
3. Choose **Put the first one into force** on it. This is possible once, while the tenant has never had rules.
4. Go back to the wizard. It adds one rule for each of your own actions and leaves the others as they are.

**Your rules.** The wizard adds a rule that lets a read run and one that asks for a yes before a change. A rule for the same action that a person has made stricter is never loosened; the screen names each that stays and each that changes. The operations that a connection in force loses because a header of theirs is no longer accepted are listed as `findings` in `GET /connectors`; the others keep working.

**What the second person sees.** First in words: what each action does, whose data it uses, what is asked, shown and masked, what changes on the connection, and where you went below a proposal. The data itself is below that.

**Real answers.** With "Ask for the connection alone" in step 2, a second person approves the connection first; no agent can use it yet. Then the preview can read a real answer of an operation that only reads. It is masked, unless you hold `conversations.handle`, and it is recorded.

**Who may.** `config.propose` prepares and tries. To ask for the whole system you need the permission of each part, which `tenant_admin` has. A `risk` or another `tenant_admin` approves.

## The document

OpenAPI 3.x in JSON, at most 2 million characters. Convert YAML to JSON first, with a tool of your own. Operations with a file, a form, a cookie or a parameter that cannot be sent are listed as left out, with the reason.

## Tool servers

Streamable HTTP. Each tool you use is approved as it is defined today. If the server changes the definition, the tool stops with `tool_changed`: open the wizard, read the tools again, look at the tool and ask for approval again.

By hand, a connection looks like this:

```json
{ "id": "points", "kind": "mcp", "displayName": "Points", "region": "ae-1",
  "location": "https://tools.demo-shop.example/mcp", "credentialRef": "env:POINTS_TOKEN",
  "readOnly": false, "enabled": true,
  "settings": { "tools": {
    "get_points":    { "access": "read",  "digest": "sha-256:…" },
    "redeem_points": { "access": "write", "digest": "sha-256:…", "idempotencyArgument": "requestId" } } } }
```

## When going live is interrupted

A request is for the state both people saw.

- Whatever changes in between (the connection, the rules, the bindings, the chat, the adaptation of the pack, or the packs of the tenant) gives a conflict (409) when it is carried out, and nothing is put in force. Open the draft, look at what is new, and ask again.
- If the server stops in the middle of carrying it out, the request stays *being carried out* or *failed*, and some parts may be in force already. It cannot be continued. Open the draft and ask again: that is a new request, it names only what is still missing, and it needs a second approval.

## Afterwards

- **Change something**: open the draft, change it, ask again.
- **Stop an action**: withdraw its binding under "Actions". One person may do that, and it takes effect at once.
- **Move a system to another address**: under "Connections", with a second person.
- **A private address** must be allowed by the operator (`outbound` in the [settings](server.md)).
- **A write without a known outcome** is under "Actions with an unknown outcome". It is never sent again.

## For the operator's scripts

The console uses `/admin/api/connect/drafts` and the paths below it; `/admin/openapi.json` describes them. The change that puts a system in force has the kind `connect.publish`.

## Known limits

- The sandbox shows made-up answers and no model. A write is not tried on a real system before it is in force.
- 30 trials a minute for a tenant, conversations and previews together. Up to 50 drafts for a tenant; up to 10 wordings for each operation.
- Names are understood in English, with the words a pack adds. With other names more is marked as personal.
- The packs understand little Arabic without a model (see [Packs](packs.md#evaluation-sets)). A request in Arabic that no rule knows can then go to one of your phrases, so write whole wishes.
- An action of your own is confirmed by the customer when it changes something. A fresh sign-in is asked only if you add a rule for it.
- Not in the wizard: actions that run as the caller, databases and files (see [Action gateway](action-gateway.md)), a system that needs code ([Write a connector](write-a-connector.md)), taking a published action away.
- Tool servers over stdio, their resources and prompts are not supported.
