# 0130 — A second provider of telephone lines: Telnyx

Date: 2027-01-01. It goes on from [0126](0126-telephone.md), whose rules for a call hold here unchanged, behind the same port (`CallLine`). The guide: [Telephone](../guides/telephone.md#one-test-call-with-telnyx).

**In one sentence.** A tenant's line may be Telnyx's: it asks in the fields of a form, signs with Ed25519, and is answered in TeXML; nothing that stands behind the port knows the difference.

Written against the public documentation and a stand-in in that form. **Never tried on a real line.**

## TeXML, and not the Call Control API

| | TeXML (chosen) | Call Control API |
| --- | --- | --- |
| How a step goes | it asks, and our answer is the script. That is our port | it reports, and we send a command back to its API |
| What we need to hold | its **public** key | an API key with which calls can be made and money spent |
| When our server stops | what was given goes on, and its next request reaches another server | nobody sends the next command, and the line is silent |

## What was read, on 2027-01-01

At `developers.telnyx.com`, without an account. `TeXML` below is `docs/voice/programmable-voice/`.

| Question | What it says | Where |
| --- | --- | --- |
| Signature | `telnyx-signature-ed25519` (Base64) over `timestamp\|payload`, `telnyx-timestamp` in seconds; both **required** for the result of `Gather` and the end of a call | `api-reference/callbacks/texml-gather`, `texml-call-completed` |
| What is the payload of a form? | the raw body as it came, before it is read | Telnyx's own guide for those who come from Twilio, with code for a TeXML form: `team-telnyx/ai` on GitHub, `skills/telnyx-twilio-migration/references/voice-migration.md` |
| The public key | one for an account, in its portal; 32 bytes in Base64 | `docs/development/api-fundamentals/webhooks/receiving-webhooks`, and the same guide |
| Form or JSON, GET or POST | a form with POST, fields in the address with GET. The pages disagree about what an application has at first | `TeXML/texml-instruction-fetching`, `api-reference/texml-applications/creates-a-texml-application` |
| Ids | `CallSid` in every request of a call | as above |
| The end | `CallStatus` completed, busy, no-answer, canceled or failed, to an address of its own | `texml-call-completed` |
| Trying again | anything but 200 goes to the failover address: one for an application, for everything | `texml-gather`, `TeXML/texml-fundamentals` |
| Keys and words together | `input="dtmf speech"`; `timeout` 1 to 120 seconds "between digits", counted after what is said inside has ended; `finishOnKey`, `numDigits`, `maxDigits` up to 128 | `TeXML/texml-verbs/gather` |
| Certainty | `Confidence` is "the **average** confidence score", and need not be there | `texml-gather` |
| Languages of the hearing | with Google `en` and `ar`, no country. **What is not known becomes English** | `gather`, `api-reference/call-commands/transcription-start` |
| Voices for Arabic | "Bayan", each speaking as somebody of one country. Four are named: Emirati, Egyptian, Jordanian, Qatari | `docs/voice/tts/providers/telnyx/bayan` |
| Restricted accounts | on trial and lower levels **a sentence of Telnyx's own is said before machine speech**; a trial account is called from one verified number only, for ten minutes | `docs/account-setup/levels-and-capabilities/trial`, `paid`, `TeXML/l1-accounts-restirctions` (as it is spelled there) |

**What it does not say**, and what we do about it:

- **Whether the first request of a call, and the one after `Redirect`, are signed.** Their own pages name no headers. Telnyx says of its webhooks as a whole that it "signs every webhook delivery" (`docs/development/sdk/node/webhooks`), and calls the requests to this address webhooks (`creates-a-texml-application`, `TeXML/texml-setup`); but the general page speaks of "products that document" it. We take it that they are signed and **demand it like everywhere**. Should one come without, it is refused and recorded, and no call comes about. It is never taken. This is the first thing a test call shows.
- Whether the address is covered: nothing says so, so it is taken for not covered, as with Vonage. What follows from that stands in 0126.
- What `Gather` brings when nobody says anything. Telnyx's example goes on to the next line of the script; both are read as silence.
- How long it waits for our answer. We answer after 2.5 seconds, and after 5 when it asks again, as in 0126.
- The most letters of `Say`, whether a key or a voice stops what is said inside `Gather`, and what becomes of a key pressed before the listening.

## What follows

| | |
| --- | --- |
| **A spoken yes is never one here**: the key 1 is | An average hides the one word that was heard badly. A high one is left out, so the engine knows of no certainty, asks again and names the keys. A low one goes along: that something was heard badly it does say |
| A question stands before `Gather`, and everything that may be interrupted in it | so the listening begins after the end of the question |
| Silence and words that got lost look the same | both are taken for silence: an open question is said again, and after the third time the call ends |
| 5 seconds to begin and between two keys; 10 for the digits of the site and the key of agreement | it has one number for both |
| Google hears, and Telnyx's own voices speak. Both are named in the script, and in the words the second person approves | without a name it would be whoever is the default, and that page does not say who |
| `ar`, never `ar-SA` | a name it does not know would be heard as English |
| Nothing after `Redirect`. The sentence "this call cannot go on" stands at Telnyx, as the failover document | it has no way to say it from the script. It is tried once and not twice, so one lost request ends a call |
| `<`, `>`, `{`, `}` and signs without a place in XML are left out of what is said, the rest is escaped | it fills in `{{From}}` and the like, so a text of somebody else's could have it read out a number or break the script |
| Where there is nothing to do it is answered 200 with an empty document | anything else would be a failure to it |

Whether the certainty of a single word could count was left open until a real line has shown what comes.

- *Telnyx's own engine for the hearing* would be one company fewer. Refused for now: for calls its default is the smallest Whisper model, and the page of `Gather` does not say that another can be named.
- *A first document kept at Telnyx*, whose only work is to get a signed request to us, was refused: it would have to speak before the tenant's notice, and would need a made-up request.

## The setting

`server.calls.settings` may name `provider: "telnyx"`, with `publicKey` in the place of `signatureSecretRef`. The key is public and stands there itself. **A setting without a provider is Vonage's**: those that are kept stay as they are, and so do requests to the admin API. The words that are approved are those of the provider that is asked for; a change with the words of the other one is refused. Nothing more is kept than before.
