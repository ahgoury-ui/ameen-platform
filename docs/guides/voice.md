# Voice

Customers press a button in the chat of a tenant's site, speak, and hear the answer. What they say is made into text and answered like anything they write: the same rules, the same questions before a change, the same people behind it. Decision [0125](../decisions/0125-voice.md) says why it is as it is. It is off until a tenant turns it on. The telephone is not there yet.

**It was never tried with a real speech provider**, only with stand-ins in the form that a provider documents publicly.

## Turn it on

1. The operator names a speech provider in the [operator's settings](server.md#the-operators-settings):

   ```json
   "speech": {
     "main": {
       "address": "https://speech.example/v1",
       "region": "eu-west",
       "keyRef": "env:SPEECH_KEY",
       "hears": { "model": "<name of a model>", "certainty": "logprobs" },
       "speaks": { "model": "<name of a model>", "voices": { "en": "<name of a voice>", "ar": "<name of a voice>" } }
     }
   }
   ```

   | | |
   |---|---|
   | `address` | a server that has `POST /audio/transcriptions` and `POST /audio/speech` below it, in the form OpenAI documents. It may be a private address, such as a server of your own: naming it here opens it for speech and for nothing else. In production a public address must be `https`; a plain `http` one is refused at each use (`voice.provider.failed`) |
   | `region` | where it works on what it is given. Without it, a tenant whose data is bound to regions cannot choose it |
   | `keyRef` | where the key lies, never the key. Left out for a server that needs none |
   | `certainty` | how it says how sure it was: `logprobs`, `segments`, or `none`. **With `none` nothing it hears is taken for a yes**, and customers press the button |

2. In the console, **Voice**, somebody with the role `tenant_admin` asks for it: the provider's name, and the minutes for a day.
3. Somebody with the role `privacy` (or a second `tenant_admin`) reads under **Approvals** what passes through the provider, and approves it. The first one carries it out.
4. Open the chat of your site and press "Talk".

What stands in front of the server must let a request of 1.5 MB through; the recipe for Caddy does, and some ingresses stop at 1 MB unless they are told.

The site has to come over **https**: no browser gives a microphone to another page (`localhost` is excepted). A site that sends a `Permissions-Policy` of its own must allow it for the chat host: `microphone=(self "https://<chat host>")`. The script tag stays as it is.

**Turn it off**: "Turn it off now" on the same page, by one person, at once. Roles `tenant_admin`, `privacy`, `security`. Customers go on in writing.

**To look at it without any provider**, choose `offline`: button, notice, microphone and limits are real, the assistant "speaks" a tone, and of a real voice it understands nothing. It is what the tests use, and is not there in production.

## What customers have

- The first press shows and speaks that an automated assistant answers and what happens to the sound. Nothing is recorded before "I agree".
- "Talk" turns the microphone on, "Stop and send" ends it. After 30 seconds it ends by itself, and when the chat is closed as well; then nothing is sent.
- What was understood stands in the conversation, and so does every answer. "Do not read answers aloud" turns the sound off. Everything goes by keyboard.
- Before a change the question is spoken with its values. A spoken "yes" (نعم, "confirm", أؤكد) counts when the question was heard to its end; "ok", a hum or a yes in the middle do not, and the question is asked again. After the second time nothing is done and the request is closed. The button always works.
- A long answer stops after the first part. "Go on" or the button has the rest.
- What a person writes is announced and read on the screen, not spoken.

## Limits

| | |
|---|---|
| one sound | 30 seconds |
| one customer, or one address for those who have not signed in | 30 minutes a day, heard and spoken |
| a tenant | the minutes it set, for all servers together |
| the plan of the tenant, if it has one | the voice minutes it includes, where the plan stops there ([Usage and plans](usage-and-plans.md)). Then no new sound is taken, and customers write |
| an answer at once | about 600 letters, some forty seconds. A question is always whole |

**What somebody can cost you who never agrees**: nothing of an answer is spoken for them, and nothing is heard. The notice is, before they agree; a server asks the provider for it once for a language and keeps it; it keeps the 96 sentences of ours that were wanted last, for all tenants together, and asks again for one that made way. Whoever agreed can have answers of theirs read aloud again, up to their half hour, or that of their address.

The minutes are counted before the provider is asked and stay counted when it fails; for what is spoken they are reckoned from the length of the text. In safe mode, while the tenant is stopped, and where its autonomy allows no model, nobody can speak.

## What you need later, and what it costs

- **An account with a speech provider**, in your business's name, with an agreement on processing personal data, or a server of your own with models you may use.
- **Its costs in kind**: hearing is usually charged by the minute of sound, speaking by the letter or by the minute of sound, and each spoken exchange also costs what a written one does. A customer who listens to everything uses more minutes for the answers than for the questions. Look at the provider's price list; none is written here, because it would be out of date.
- **Before the first real customer**: try it with voices of the people who call you, in both languages, and look at how often it asks again. The limits of certainty (0.5 and 0.8) are ours and not measured.

## What the law asks, in general terms

This is no advice. Ask whoever advises you, in each country your customers are in.

- **Automated assistant**: many places ask that people are told that they talk to a machine, before they do. The notice does that; its first part is the text of your pack.
- **Recording and listening in**: several laws ask for the consent of everybody whose voice is recorded, some also when it is only processed. The platform keeps no sound and asks first. A provider that keeps it does record: agree with it that it does not, or say so in your notice.
- **The voice as a mark of a person**: recognising somebody by their voice is held to stricter rules. The platform does not do it; see that your provider does not either.
- **Passing it to another company, or abroad**: that needs an agreement, and often a place in your privacy notice.

What is here is designed to support compliance with such rules. Whether you comply depends on your notice, your agreements and your use.

## When something does not work

| What you see | Look at |
|---|---|
| No button "Talk" | Is it on in the console? Is the tenant in safe mode or stopped? Does the page come over https? Is the provider still in the operator's settings, and in a region of the tenant? |
| "The microphone cannot be used" | The customer's browser said no, or the site's `Permissions-Policy` does |
| "That could not be heard" each time | The server's log has `voice.provider.failed`: the address, the key, the model's name |
| "Nothing was heard" each time | The microphone is muted, or the provider is `offline` |
| "Speaking is not possible at the moment" | The minutes of the day are used up (**Audit**: `server.limit.reached` with `voice`), or it was turned off |
| A clear "yes" is asked again each time | The provider says no certainty, or `certainty` names a form it does not have |
