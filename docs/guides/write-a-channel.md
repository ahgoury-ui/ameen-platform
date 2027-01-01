# Write a channel

For a developer who wants customers to reach the assistant in a place where it is not yet: another messenger, a kiosk, a program of your own. The web, [WhatsApp](whatsapp.md), [voice](voice.md) and the [telephone](telephone.md) are there.

The example is "notes", a service for short text messages that does not exist. All of it is in [`docs/examples/channel`](../examples/channel), and a test holds the same conversation on it and on the web, and compares every word and figure. The WhatsApp channel (`packages/channels/src/whatsapp`, `packages/server/src/whatsapp`) is the model for a service that answers later, the telephone (`packages/channels/src/call`, `packages/server/src/calls`) for one that listens and speaks. Why they are as they are: [0124](../decisions/0124-whatsapp.md) and [0126](../decisions/0126-telephone.md).

## What a channel is

It brings one message in and one answer out. In between is a *turn*, and it is the same for every channel: the same rules, the same questions, the same receipts.

**A channel decides nothing.** It does not:

- read what somebody means, and does not answer a question itself;
- take a word for a yes. It hands on what was said or pressed, and the turn decides;
- make an answer shorter, leave a figure out, or word it anew;
- say that somebody is a customer because of a number they write from;
- call a model or a system.

What it may say by itself is what a page of a website would do: the notice, the question for a consent, how to sign in, "that was too often".

## The files of the example

| File | |
|---|---|
| `channel.ts` | the translation: a note to a turn, an answer to a text. No storage, no network |
| `lines.ts` | what is kept between two notes, and the digits for signing in |
| `notes.ts` | the way of one note: host, signature, consent, sign-in, turn, answer |
| `start.ts` | starts the platform and the channel |

Take them over, in this order.

## Step 1: who sent it, and for whom

**The tenant** is the one that the host belongs to. Never take it from the message.

**The signature** is checked over the very bytes that came, before anything in them is read. The secret is a reference, per tenant:

```ts docs/examples/channel/notes.ts
    const secret = await modules.secrets.resolve(scope, ref);
    const key = cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: NOTES, bytes: new TextEncoder().encode(secret.reveal()) });
```

A request with another signature gets 401 and a record in the ledger, `notes.request.refused`. A tenant without the channel gets 404, like a host that nobody has. Limit the size of what you read as well: whoever sends it is unknown until the signature was checked.

If your service signs in another way, such as with a public key, look whether `cryptoRegistry` of `@ameen/kernel` has the method. Nothing else may do cryptography.

## Step 2: one message, one turn

A service that did not get an answer sends the message again. It must not become a second order. The turn gets a key made from the **service's own id** of the message:

```ts docs/examples/channel/channel.ts
      // One note is one turn, however often it comes.
      idempotencyKey: `${NOTES}:${cryptoRegistry.hash('sha-256', id).value}`,
```

Never make the key from the text: two people write "yes", and one person writes it twice.

Keep the last answer too, for what the channel says by itself. And when the turn could not run now (`unavailable`, to be tried again), say so to the service, so that it comes again. The example answers 503.

## Step 3: who somebody is

A number says that it is the same line as before. It does not say who holds the telephone. So a line has an id of its own, made with a key of the tenant, and the level `identified`:

```ts docs/examples/channel/lines.ts
    idOf: async (scope: TenantScope, from: string): Promise<string> => lineId(NOTES, await digest(scope, `from\n${from}`)),
```

The number itself is stored nowhere in the example. A service that you have to *call* to answer needs it: keep it in the sealed record of the line and nowhere else, as WhatsApp does.

**Signing in** goes from a place where the customer is signed in already to the channel, never the other way:

1. They ask for something that is theirs. The turn refuses, and the channel says how to sign in.
2. Your site, where they are signed in, asks `POST /notes/digits` with the customer's token, and shows 8 digits.
3. They send the digits. From then on, for an hour at most, the line is that customer.

The digits hold for 10 minutes and for one line. Five tries an hour on a line, and 300 on all lines of a tenant. After the sign-in another conversation begins: what was asked before was asked by somebody unknown. Digits are never a *fresh* proof (`step_up`), since they can be told to somebody.

Never do it the other way round, with digits that the channel sends and the customer types on the site: a stranger could send theirs to a customer.

## Step 4: the notice, and the consent

- `disclosure` of an answer says that they talk to an automated assistant. It goes **first** and **whole**. It is there when it has to be said (`show`).
- When the operator demands a consent (`requiredConsent` in the [settings](server.md#the-operators-settings)), nothing is done with what somebody writes until they agreed. The channel shows the text that is in force and records exactly that version:

```ts docs/examples/channel/notes.ts
    if (asked && answer === 'agree' && (await trust.consent.activeVersion(scope, asked.purpose))?.version === asked.version) await trust.consent.grant(scope, { subjectId: caller.id, ...asked, channel: NOTES });
```

"OK" is no consent. `consentIn` takes the very words "I agree" and "I do not agree", in English and Arabic.

## Step 5: a yes

`choicesOf` gives what can be chosen under an answer: a label, and what goes to the turn when it is chosen. Where nobody can press anything, number them, and put them last:

```ts docs/examples/channel/channel.ts
export const numbered = (choices: readonly Choice[]): string => choices.map(({ label }, index) => `${String(index + 1)} ${label}`).join('\n');
```

**A yes counts only for a question that was there when it was written.** Two messages can cross on the way.

```ts docs/examples/channel/notes.ts
    // A number means the last answer, and only when it was written after that.
    const chosen = choices && note.at >= choices.at && /^\d{1,2}$/.test(note.text) ? choices.list[Number(note.text) - 1]?.input : undefined;
```

For a typed "yes" the turn looks itself, by `receivedAt`. Give it the time at which the message was **written**, and never one in the future. Where the service says no time, or you do not know whether your question arrived, be careful as WhatsApp is: ask again.

## Step 6: what is kept of a person

Keep as little as you can, and for a time: the example keeps one record for a line, for 48 hours after the last note. Everything goes through the store of the platform, which seals it ([Keys](keys.md)).

Then tell the platform, or nobody can answer a request for a copy or an erasure:

```ts docs/examples/channel/notes.ts
  trust.register({ sources: [lines.source] });
```

- `collect` gives what you hold of a customer, without anything that lets its reader act for them: no digits, no session.
- `erase` removes it. To find a line by its customer, write the way to it (`createPersonIndex`) **before** the record, and let it live longer.
- An erasure can begin while you work. Take a stamp before you write and check it afterwards (`trust.erasures`), as `save` does.

## Step 7: limits, and what it costs

The example takes 20 notes a minute from a line and answers 429 above that. The limits of the website do not hold for your channel: set your own, for each line at least.

You do nothing for the count. A turn names its channel, and the ledger and the [usage](usage-and-plans.md) of the tenant count it under that name. Limits of a plan for turns and conversations hold for it as well. A limit for your channel alone is not possible: a plan knows `messages.web`, `messages.whatsapp` and `messages.call`.

## Step 8: put it to the conversation

`scenario` in [`tools/tests/channel-scenario.ts`](../../tools/tests/channel-scenario.ts) is the conversation that every channel must pass: look something up, ask for a change, say something else, say no, press yes, write yes, say yes to nothing. You give it two functions, how somebody says something and how they choose, and `assertSame` compares it with the web. Copy [`tools/tests/guide-channel.test.ts`](../../tools/tests/guide-channel.test.ts), which also holds steps 1 to 7, and run it:

```
node --conditions=ameen-source --import tsx --test tools/tests/guide-channel.test.ts
```

You see `pass 13`, `fail 0`.

## Step 9: run it

```
npm run typecheck
node docs/examples/channel/start.ts
```

The log ends with `server.started`. The platform listens as always ([Server](server.md#start-it)), and the channel on port 8085 (`NOTES_PORT`). Let your proxy send `/notes` of each tenant's host there, and hand the host on unchanged. Name each tenant and the place of its secret in `start.ts`, and set `tenantSecretPrefixes`.

## Limits

- **The server takes no channel from outside**, unlike a [connector](write-a-connector.md). That is why the example has a port and a program of its own. It does without what the server has for its own ways in: the limits for each address, the limit of requests at once, the entry in `openapi.json`, and the waiting for running turns when it stops (the example closes its port first).
- **The console does not know it**: no screen to turn it on, no approval by two people, no state. It is on for the tenants that the program names. Whoever changes the program decides.
- **The name of a customer** is hidden from a model on the web, WhatsApp and the telephone, where the channel knows it. Of a channel of your own the platform is not told the name. What looks like a number, an address or a mail is hidden all the same ([Model gateway](model-gateway.md)).
- The example answers in the tenant's default language, and its own sentences are in English. WhatsApp shows how to follow the language that somebody writes.
- The example shows what a person of staff wrote with the next answer. It sends nothing by itself. Outbound messages are another work package.
- A channel that is to be a part of the platform, with a screen and an approval, goes into `packages/channels` (the translation) and `packages/server` (the rest), as the two models do.
