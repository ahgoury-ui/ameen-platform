# 0125 — Voice: a mouth and an ear around the same turns

Date: 2026-12-31. Work package: WP18, part B. Written before the code; what the build changes is changed here. How to turn it on and try it: the guide [Voice](../guides/voice.md).

**In one sentence.** A provider makes words of a sound and a sound of words, and nothing else; what was heard is the text of an ordinary governed turn, what is spoken is that turn's answer, and whether a "yes" was a yes is decided by the engine.

It is off until two people of a tenant turn it on. Without an operator's provider there is only the offline one, which understands made-up sound and is what tests, demo and simulator use.

## In two pieces

| Piece | Holds |
| --- | --- |
| **1, this one** | the port, the rules of the engine for what was heard, the spoken form, the offline adapter and one over HTTP, the tenant's setting, limits, and the browser: a button to talk in the widget |
| **2** | telephony: a signed webhook and a media stream behind the port, who is calling and how they sign in, keys, a simulated call as test kit and program, the kill switch in the middle of a call, handing a call over, and the acceptance over all three channels |

Together they would be more than one review can read. The first is useful by itself. What a browser needs over HTTP and what a telephone needs over a stream has the engine's rules, the spoken form and the setting in common, and those are here.

## The port

`SpeechPort` in the kernel has two operations: `hear(sound) → { text, certainty? }` and `speak(words) → sound`. The provider is asked without the conversation, the tenant's name or the customer. **There is no operation that gives an answer**, so a provider that would talk by itself has nowhere to put what it says: whatever `hear` returns is taken for the customer's words, passes the same way in as anything typed, and is never spoken. A provider with both in one stream will be fitted under this in piece 2: it is given the words to say, each under an id, and sound without such an id is not passed on.

- *A model that hears and answers by itself, with our actions as its tools* was refused: figures and refusals would then be what it says they are, and no check stands between it and the ear.
- *The browser's own speech recognition* was refused: in common browsers it sends the sound to the maker of the browser, under no agreement with the tenant.
- *A provider's key in the browser*, and a connection from it to the provider, were refused: the tenant's limits, region and kill switch would be asked by nobody.
- *A socket between browser and server now* was refused: one press is one sound, so it would be a second protocol for nothing. Piece 2 needs a stream for the telephone.

**The adapter over HTTP** speaks the form of `POST /audio/transcriptions` and `/audio/speech` that OpenAI documents publicly and other servers offer too, also ones an operator runs. Read on 2026-12-31 at developers.openai.com (API reference, audio). It was written against a stand-in in that form and **never tried on a real provider**. The names of models are the operator's setting; the documentation says that its present models for speaking end on 2027-01-06. It goes through the platform's guarded way out. Certainty is asked for (`include[]=logprobs`) and is the mean of what the tokens are given. A provider that gives none, or anything that is no number, is used without: then nothing it heard is a yes. In production it is not asked over plain http at a public address, where the key and what customers say could be read.

## What was heard

A channel gives the engine the text and two facts: the provider's certainty, and **which question had been spoken to its end before the person began to speak**. It does not say what follows from them.

| Certainty | |
| --- | --- |
| below 0.5 | asked to say it again. Nothing is changed, an open question stays |
| 0.5 to 0.8, or not given | good for a request, a value, a no. Never for a yes |
| 0.8 and more | also for a yes |

The numbers are ours and are not measured on real calls.

**Read back.** Every change is shown with its values before it can be agreed to, as on every channel; by voice its question is spoken with all values, and once more in full whenever it still waits. An answer that was looked up, or a message with a figure in it, begins with what was understood ("I heard: …"). *Asking before every look-up* was refused: nothing changes by it, and a conversation of questions about questions is one nobody finishes.

## A yes

By voice a yes counts only when all of this holds: that very question is open and had been spoken to its end before; the certainty is at least 0.8; the words are plain consent and nothing else.

- **English**: yes, yes please, yes confirm, yes I confirm, yes go ahead, yes do it, confirm, I confirm, confirmed. **Arabic**: نعم، نعم من فضلك، نعم أؤكد، نعم أوافق، نعم موافق، أجل، أؤكد، أوافق، موافق، تأكيد.
- **Not**: ok, okay, yeah, yep, sure, fine, تمام, طيب, ماشي, a hum, silence, "yes?" . People say these to show that they listen.
- What repeats the words of the question itself is the loudspeaker, and no answer.
- A press on the button counts as everywhere. A no is taken whenever it comes and however unsure it is.

Whatever sounds like an answer and is none asks the question again, with its values. **After the second time the request is closed**, at the gateway too: nothing was done, and the customer is told to press, to write, or to ask for a person. A question of a workflow stays open for its own time, and voice no longer answers it.

- *Leaving this to the channel* was refused: each channel would then have a rule of its own for the one thing that matters most.
- *The list for typed answers* was refused: it has "ok" and "sure". Whoever types them saw the question.

## The words that are spoken

They are made from the answer (`spokenOf`), in one place, by rules and by no model. Figures stay figures and are not written out as words, because every voice reads digits, and a table of our own for two languages is one more thing that can be wrong. What changes is what stands around them: `SAR 1,250.00` becomes "1250 Saudi riyals" and `USD 5.00-10.00` "5 to 10 US dollars", a date is said with its month, `****1234` becomes "ending in 1234", an order number is spelled, a list becomes sentences, a web address is not read aloud.

A code of three letters is said as a currency only where it is surely one: beside a sum with exactly the decimals of that currency, or in groups of three where it has none. "TRY 3 times", "24 CAD drawings" and also `AED 500` are said as they are written. **Except for the currency the tenant's own packs count in**: beside its code every number is a sum, so a tenant of AED has "500 UAE dirhams" and "60 AED a night" said with the name, in both languages. How a voice says the bare code in Arabic nobody knows, and on a telephone nobody can look. The price: "TRY 3 times" of a tenant that counts in Turkish lira would be said as three lira; codes that are common words (ALL, TOP, CUP) stay strict for everybody. A range is said as one only from the smaller to the larger.

The figures of the answer and of the spoken words are read by a second piece of code that knows nothing of the first. When they are not the same, the line is spoken as it is written. A test holds both against each other over the answers of the packs.

A long answer is given in parts: after the first, "go on" or a press gives the next. A question is always spoken whole.

## The browser

1. The first press shows and speaks who is talking (an automated assistant, in the tenant's words) and what passes through the speech service: the sound of what is said, and the answers that are read aloud with everything in them. A test holds that notice against the words the second person approves. **Nothing is recorded or heard before "Agree"**, and the agreement is on record. A customer who signed in must have given the consents the tenant demands; without them nothing is transcribed, and no answer is given to the provider to be spoken. Both are asked for in one place, before each sound and each part of an answer; only the notice itself is spoken before.
2. The button is pressed to talk and pressed again to end; it says so while the microphone is on. There is no listening in between. 30 seconds at most. When the chat is closed, the microphone goes off and what was said until then is let go of.
3. The sound goes to the tenant's own host, and comes back as text. The text goes the way of a typed message, so it stands in the conversation, and with it the answer.
4. The server speaks answers of this session by their number, and its own fixed sentences. It takes no text to speak from a client. An answer can repeat what was heard ("I heard: …"), so **what counts as heard is only what this server heard**: `listen` gives a proof with the text, a tag made with a key of the tenant that all servers have, over the session, the text, the certainty and a time two minutes ahead. A message that says it was spoken is refused without it, with another text or certainty, in another session, too late, or as a second message; the same message sent again has its answer. It costs one small write for each spoken message. A message without `heard` is a typed one.
5. What was written is answered in writing, and what was spoken in both ways. The customer can turn the reading aloud off; no question has then been heard, so there is the button.
6. Pressing to talk stops the speaking and nothing else. What the turn does goes on, and its answer is written. An answer that was cut off has not been heard, so its question cannot be agreed to by voice.
7. A slow answer is bridged with a spoken "one moment". What fails is said in writing, and one writes on in the same conversation.

Everything can be done by keyboard and without sound. The page of the widget is allowed the microphone only where the tenant turned voice on; the page around it is asked for it by the frame's `allow`, and nothing else of the content policy changes.

The transcript passes through the browser on its way into the turn, with the proof of point 4. The first version took the browser's word for it, because a customer can type what they like anyway. That was wrong: whoever types is not read back to in the tenant's voice, and cannot say of their "yes" how surely it was heard. *Keeping the transcript at the server and giving the browser a ticket* does the same and was refused, because it would be one more place with what people said; the proof keeps a digest. **What the page still says by itself** is which question had been heard to its end. Whoever forges that agrees to a question of their own session, which the button beside it does as well.

## What is kept

**Sound is kept nowhere**: neither in the store nor in a file, a log or a job. The platform has it in memory for as long as the provider takes. The text is what a typed message is, in the same places for the same time ([0113](0113-where-personal-data-is.md)). New is one mark in the record of the web session, that the notice was agreed to, which goes with it; counters, and digests of proofs that were used, for a day; and the entry in the ledger. What the provider keeps is its own terms, and the change that two people decide says so.

## The setting, and the limits

The operator names providers (`speech`): address, models, voices, region, where the key lies. A tenant chooses one and the minutes for a day. `tenant.manage` asks, `privacy.manage` approves the words about what passes to the provider; one person turns it off at once. A provider in a region the tenant's data may not be in is refused, at the change and again at each use. The offline provider is not offered in production. It hears what is written in a chunk beside the sound, so of a real voice it understands nothing.

The minutes of a day count what is heard and what is spoken, for all servers together, and one customer (or one address, for those who have not signed in) gets thirty of them at most. They are counted before the provider is asked; what is spoken is reckoned from the length of its text. When they are used up, voice stops and writing goes on. While the platform or the tenant is stopped nothing is heard; in safe mode neither, because recognising speech is a model. A sound is 30 seconds and 1 MB at most and is measured before a provider sees it; one that holds nothing but silence is not sent.

## A person

While a person has the conversation, what was said goes to them as a written line, and voice says no more than that a person answered; their words are read on the screen. They are not spoken in the assistant's voice, which would pass one off as the other.

## What it cannot do

- It does not know who speaks. Whoever is at the device of somebody who signed in speaks as them, as whoever types there does.
- Certainty is what a provider says of itself.
- A word that was heard wrong and surely, in a request that changes nothing, is answered as heard. That is why it is said back.
- A page of a tenant that is not served over https has no microphone; that is the browser's rule.
- No telephone yet. A caller's number will give no level at all, because it can be forged.
