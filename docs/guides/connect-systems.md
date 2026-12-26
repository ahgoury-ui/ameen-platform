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

For the tool server: kind "tool server", address `http://localhost:8090/systems/points`.

## The steps

| Step | What to decide |
|---|---|
| 1. How the assistant presents itself | The name and color of the chat, and a notice of your own. The notice that this is an AI system always stays |
| 2. The system | Kind, address, and where the credential is kept. Paste the document, give its address, or let the tools be read |
| 3. What it may do | Which operations to use; for each its name, risk, what customers say, which inputs are asked, which fields are shown or masked |
| 4. Try it | A conversation in a sandbox with made-up answers |
| 5. Ask for approval | A reason. The screen lists what is still open |

A draft is kept on the server when you press **Keep**; the console warns before you leave with something not kept. If a colleague altered it in the meantime, you are told and look at it again. You can close the browser, and a colleague can go on with it.

**Credentials.** Write only where the credential is, such as `vault:kv/tenants/demo-shop/orders`. The operator says which stores there are and where a tenant's secrets lie. The value itself is never entered or shown. The reference must begin where the operator put your secrets; one that leads elsewhere fails with `credential_unresolved`. Without such a place set by the operator, no reference of a tenant works.

**What to look at in step 3.**

- The proposals come from names alone. "About a person" is marked wherever the name is not known to be harmless.
- "What it does" says *changes something* wherever it is not certain. Say *only looks something up* only if you know it.
- An input that is known to name the customer (`customerId`, `/customers/{id}`) is filled from the sign-in or left out. It cannot be asked for.
- An input that *may* name somebody, such as an account number or a reference, can be asked for. A customer can then write somebody else's. Use it only if your system checks that it belongs to the customer who is signed in. Whoever approves is told about each.
- Codes, links and tokens are left out of answers at first, since they may open something. Numbers of accounts and telephones are masked.
- Shown fields are the only ones that come through.

**What customers say.** Write whole wishes, "move my delivery" and not "delivery". A phrase of common words alone is refused. If a phrase takes over something the pack answers today, the screen names it.

**The name and the notice** may not say that a human is speaking.

**A connection you already have.** With its name in step 2 the draft adds operations to it. Its address, credential and all other settings stay as they are; a draft that says otherwise is refused.

**Several packs.** If your organisation runs on more than one pack and has no rules of its own, put a first rule set in force under "Rules". The wizard refuses until then.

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
- An action of your own is confirmed by the customer when it changes something. A fresh sign-in is asked only if you add a rule for it.
- Not in the wizard: actions that run as the caller, databases and files (see [Action gateway](action-gateway.md)), taking a published action away.
- Tool servers over stdio, their resources and prompts are not supported.
