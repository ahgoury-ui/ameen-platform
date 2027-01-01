# 0126 — The telephone: calls that come in, as steps of the same turns

Date: 2026-12-31. Work package: WP18, part B, second piece. It goes on from [0125](0125-voice.md), whose rules for what was heard, for a yes and for the spoken words hold here unchanged. Written before the code; what the build changes is changed here. The guide: [Telephone](../guides/telephone.md). Since 2027-01-01 a line may be Telnyx's too: [0130](0130-a-second-provider-of-lines.md).

**In one sentence.** The provider of the telephone line asks the platform after each thing the caller says or presses what to say next, each such request is signed and numbered, and what is said is the answer of one governed turn.

It is off until two people of a tenant turn it on, each tenant for itself. It was written against the public documentation of one provider and a stand-in in that form, and **never tried on a real line**. Only calls that come in: calling somebody is WP21.

## Steps, and no stream of sound

0125 said that the telephone would need a stream. Reading what providers offer changed that, and this is the one place where the brief ("a webhook and a media stream") is not followed.

| | Steps (chosen) | A stream of sound |
| --- | --- | --- |
| What reaches us | words and how sure they are, or keys | sound, 50 times a second |
| Who hears and speaks | the provider of the line | a speech provider of the operator's, behind the port of 0125 |
| What we need | signed HTTP requests, as in 0124 | a WebSocket server. Node has none, so a new dependency or a protocol of our own that faces the internet |
| When a server stops | the next request reaches another one, which has everything in the store | the call is on that server and is gone |
| Was the question heard to its end? | yes, by its form: what must not be interrupted is played whole, and listening begins after it | reckoned from what was played, buffered and cut |

What a stream would add is quicker interruption and the tenant's own choice of who hears. Neither is worth the other rows now. `CallLine` in `packages/channels` is the port: it reads a notice and writes a script, so another provider of the same kind is one more file. A provider that brings sound would be another adapter, with the port of 0125 behind it.

**No model of the provider answers.** The script has four kinds of things in it: words to say, "listen or take keys", "ask us again", and the end. There is none for a model that talks by itself.

## The form

Vonage's Voice API, because its requests carry a signature with SHA-256 over the body, a time and an issuer (HS256), where others sign with SHA-1 and no time. Read on 2026-12-31 at `developer.vonage.com`: `voice/voice-api/ncco-reference`, `voice/voice-api/webhook-reference`, `getting-started/concepts/webhooks`, `voice/voice-api/guides/asr`, `.../guides/text-to-speech`, `voice/voice-api/concepts/numbers`.

| Of the provider | What follows |
| --- | --- |
| 1,500 characters to say in one action | everything that is said is divided into parts of 600, also what a member of staff wrote and what the tenant tells first. Something longer that reached the line would be an error there and never cut |
| 10 seconds between two keys at most | 3 between the keys of anything else, and 10 while somebody copies the digits of the site |
| words that may be interrupted, or not | an answer may be, a question may not |
| each result with a certainty from 0 to 1 | goes into the turn as `heard` |
| it asks within 5 seconds, and 10 for a step; tries twice; then its fallback; then goes on with what it was given | an answer after 2.5 seconds at most; and behind each "listen" stands "ask us again" for the case that nobody could be reached |
| sound is kept there only when asked (`saveAudio`) | it is told no, in words, each time |

## What comes in

`POST /v1/calls/answer`, `/v1/calls/step`, `/v1/calls/event`, at the tenant's own host. In this order:

1. **The host says which tenant.** Where calls are off, the answer is the one of a host nobody has, before a byte of the body is read, and an address that keeps asking is no longer listened to.
2. **The method and the size** (64 KB), **the signature**, its time (5 minutes at most) and the digest of the body, all demanded. Whatever is refused up to here is on record and counts against the address, because nobody has shown yet that they are the provider. After 20 of them in a minute, 429 and no record.
3. Only then is the rest looked at: the number of the step in the address, and what the body says.
4. **The number that was called must be the tenant's**: the secret of the provider belongs to an account, which may have other numbers.

**Each step has a number.** The script of step 7 says that what comes next is step 8. A call waits for exactly one. So a request that comes twice gets the same script again, one from earlier gets nothing done, and the key of the turn is made of the call and the number. What the caller said is written down before its turn begins. Hence:

- A server that is killed after a "yes" was carried out and before the answer left: the provider asks again, the same turn gives its own answer, "it was cancelled", and never "nothing was done".
- A slow turn: after 2.5 seconds the script says "one moment" and asks us again, on whichever server. After about a minute of that, the caller is told that it is not known yet how it ended, and where they can look.
- A turn that the engine says it did not take in, because another one runs or the store failed for a moment, is asked for again by us and not by the caller. Tried with the store failing once, and a server stopping, at every write of a "yes": the caller hears what was done, or that it is not known, and never that nothing was when something was.
- A caller who hangs up stops nothing: the turn comes to its end, and what waited for a yes ends unanswered. Whoever had signed in finds their requests on the site.

An answer that had to wait is held against the sign-in and against erasures again right before it goes out.

## Who is calling

**Nobody we know.** The number of a caller can be forged and gives no level; it is **not kept and not used at all**, neither in a log nor as a digest. A caller is anonymous like somebody who opens the chat, and gets what they would get. A tenant whose customers must sign in for everything can say little on this channel, and says so.

To sign in, the caller opens the tenant's site, signs in there as always, presses "I am on the telephone" in the chat, and **keys the 8 digits it shows into the telephone**.

| | Why |
| --- | --- |
| The digits go from the site to the call, and not the other way | Digits said by the call and typed on the site would be a trap: a stranger calls, and gets a customer to type them |
| 5 minutes, once, and a new one voids the old | |
| The page says: only for a call you made yourself; none of our staff asks for them | **What remains**: whoever is talked into reading them out has signed a stranger in, as with any code. So it gives `authenticated` at most and never the level of a fresh proof (`step_up`), whatever the site had |
| 5 tries in a call; after 30 wrong ones in an hour at one tenant, none is taken for the rest of it, on record | 8 digits can be guessed by many calls. Refusing all of them for an hour is the lesser harm: the site goes on |
| Only after they pressed 9, or were told how to sign in because this tenant talks to nobody it does not know | Eight keys that nobody asked for may be an order number. They are no try, so honest callers cannot close the sign-in for all others, and whoever guesses has the same 5 and 30 tries as before. What was pressed is not taken for a message either, because it may be the digits all the same: the caller hears to press 9 first, or to say what the number is for. Asked for a value, they are the value |
| 10 seconds for the next digit, and a part of them is no message | People copy them from another screen. Fewer than 8 are not counted and not kept, and are asked for again. That holds while the digits are waited for, and no longer |
| Only by keys, never spoken | a room hears them, and a transcript would have them |
| Until the call ends or the token of the site does. A call has one owner: with somebody signed in, digits are only digits | |

The conversation begins anew at the sign-in. The labels by which a customer reads more documents than others go along, so a member hears what a member reads on the site. The token stays at the site, so an action that needs the customer's own token stays refused, as in 0124.

**What an unknown caller had asked a person for is closed at the sign-in**, for the desk as well, and the caller hears it and can ask again. The case stands under the conversation of somebody unknown. To carry it over would give a customer the request, and the answer, of whoever spoke before; to leave it open would let a member of staff write to nobody. What a person had written until then is read out first. Where it cannot be closed, as when the store fails in the middle, the caller hears that it does not go on here.

**On record.** The sign-in is written into the call first, with a note that the ledger does not have it yet. The server that took the step then writes the one record and removes the note. Whoever goes on with the call sees to that note before anything is done for the customer: it waits ten seconds for the other server, and then writes the record itself. So of two servers on one step there is one record. A server that stops between the record and the removal of the note leaves two. There is none where a server stops right after the sign-in, and neither a further step nor the news that the call ended ever arrives; then nothing was done for that customer.

Whoever was told how to sign in is given twenty steps for it, about four minutes when they say nothing; a few seconds would end the call of everybody who has to find their computer first. The digits themselves live for five minutes. The waiting ends earlier with the next answer to something else: one that found something or did something, was refused, asks for a value or a yes, or went to a person. An answer that is about signing in does not end it, and neither do words that were not heard well or to which nothing was found, silence, or a part of the digits. After it the call is as before the 9: up to 20 keys, 3 seconds between them, goodbye after three silences, and to sign in they press 9 again.

- *A link by text message* was refused: it is a message we would have to send, costs, and proves the number.
- *Voice recognition of the person* was refused: a voice can be made, and its pattern is among the data that need the strongest grounds.
- *Date of birth and the like* was refused: others know them.

## The first words

An automated assistant answers, in the tenant's words; what is said is made into text by the telephone provider; no sound is kept by us; **"if you agree, press 1"** (for a tenant with two languages: 1 for the one, 2 for the other, each said in its own). Until a key is pressed nothing is listened to: consent to being transcribed cannot be given by being transcribed. Words that came all the same would not even be written down. Without a key it is said once more, and then the call ends. The agreement is on record, under a digest of the call. A caller who signs in must have given the consents the tenant demands; they give them on the site, and without them are not signed in.

## Keys

| | |
| --- | --- |
| 1 and 2, while a question for a yes is open | yes and no: a tap, bound to the question of this very step |
| 0 | asks for a person, as the words would |
| `*` | says the last thing again |
| 9 | how to sign in; from then on, and until something else is answered or twenty steps are over, 8 digits are those of the site |
| 8 digits that nobody asked for, by somebody who has not signed in | nothing is done with them, and the caller hears why |
| any others | what they are: an order number, an amount. Keys are certain, so nothing is read back as heard |

A spoken yes follows 0125 whole. A question is played without interruption, so listening begins after its end; that is what tells the engine so.

## Silence, noise, and the end

Silence is no answer. An open question is said again after it, and a long answer is not (`*` does that), then "are you still there", then goodbye. Speaking over an answer ends the answer and nothing else. **The kill switch**, safe mode and turning the channel off end the call at its next step with a sentence: nothing new is done, and what the turn before had done is still told. A tenant that was stopped or is in safe mode says it itself. With the channel off nobody answers the provider any more, as with a host that does not exist, so it says the sentence that stands behind each step for that case: that the call cannot go on, and that it is not known what became of the last thing. That is less than we know, and the price of telling nobody which tenants have calls. The provider plays what it was given to its end, so that takes one part of an answer, forty seconds at most; ending a call from our side at once would need a second key of the provider, with the power to make calls, for these seconds. A tenant sets the minutes of a day, a call has 30 of them at most, and 30 calls may begin in a minute.

## A person

There is no transfer in this version: it would need numbers, hours, and an answer to what is said when nobody picks up, and what a person hears of the conversation first. What there is ([0123](0123-a-person-takes-over.md)): the request is opened, and whoever takes it writes. **In a call their words are read out**, after "A member of staff writes", because the caller has no screen; 0125 does not do that in the chat, which has one. A long message is read in several parts and to its end. The caller is told honestly: they can stay on the line; who has signed in finds the answer on the site; who has not gets it in this call or not at all, and nobody calls back.

## What is kept

| | What | For |
| --- | --- | --- |
| `server.rate` | seconds of the day, calls of the minute, wrong digits of the hour, as counters under digests | two days, two minutes, two hours |
| `server.calls` | one record of a call under a digest of the provider's id: the number of the step, what was last heard and said, the session, who signed in. Sealed. **Not the number, and no sound** | until the call ends; two hours at most when nobody says that it did |
| `server.calls.codes` | whose the 8 digits are, under a keyed digest of them, sealed | 5 minutes |
| `server.calls.linked` | in which calls a customer signed in, and which digits are theirs, as digests | an hour longer than either |

The turns are kept as those of the web are. An erasure ends the sign-in in a running call: the record goes, and the call ends with a sentence. Only the answer of the erasure itself does that. That others were quicker in the store is tried again.

How long a caller was on the line is counted from here, and a plan can have a limit on it: [0127](0127-what-is-counted-and-what-it-may-cost.md#the-time-of-a-call). For that the record says how long the call has come to.

## The setting

`server.calls.settings`: the number, where the provider's signing secret lies, the minutes of a day. A change `channel.calls.set`, asked for by `tenant.manage` and approved by `privacy.manage` on the words that say what passes through the provider; one person turns it off. The number is the tenant's own and no secret.

## What it cannot do

- It does not know who holds the telephone, nor whether a key was pressed before the question had ended: the documentation does not say what becomes of such a key.
- The certainty is the provider's, and our limits are not measured on real lines.
- It speaks with the provider's standard voice for the language, and hears Arabic as one spoken variety, that of the tenant's locale or else ar-SA.
- Nobody is told by us that the provider keeps no text of what it heard: that is its terms, and the change says so.
- Only the body of a request is signed, and the number of the step stands in its address. Whoever could read a request on its way could bring it again for another step of the same call, within five minutes. TLS keeps it from being read.
- The answer to a turn that broke in the middle is the engine's: "it is not known whether" where a write had begun. While the engine waits for a server that is gone, the caller may hear after a minute that it is not known yet, although it ends well later; it stands on the site then.
