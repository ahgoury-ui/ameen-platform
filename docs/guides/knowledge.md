# Knowledge

A tenant gives the assistant documents and pages to answer from, and answers written by people. It is done in the console under **Knowledge**. Decisions [0073](../decisions/0073-sources-and-their-versions.md) to [0077](../decisions/0077-each-sentence-and-its-source.md).

## Try it with the demo

```
npm run start:demo
```

Each demo tenant has a few invented documents in English and Arabic.

1. Open `http://localhost:8090/demo-shop` and ask "How long are gift cards valid?". The answer names its source. "Do you wrap gifts?" is an approved answer, given word for word.
2. Ask "When do members see the winter collection?". Nothing is found. Sign in as the customer, who is a member, and ask again.
3. Open `http://demo-shop.localhost:8080/admin`, sign in as `demo-business` and open **Knowledge**. **Add a file** with a sentence of your own. **Read the text**, then **Ask to use it in answers**. The assistant does not know it yet.
4. Sign in as `demo-risk`, open **Approvals**, look and approve. Back as `demo-business`, carry it out there. Ask the assistant again.
5. **Withdraw** it. It is gone with the next question.

**Try a question** shows which passages are found and whether the best is sure enough to be told.

## Sources

| | |
|---|---|
| Files | text, Markdown, HTML, JSON, CSV in UTF-8. PDF and Word are refused: save them as text first |
| Pages | one address that begins with `https://` and is open to everybody. No link is followed, and no redirect: give the address it leads to |
| Only for | labels of callers. Empty: everybody |
| Not after | a date from which it is not used |
| Read again | every so many hours, or only when somebody asks |
| Use changes at once | without a second person, while the page stays much the same. Otherwise changed text waits |

Nothing is used before a second person approved its text. Withdrawing needs one person and works at once, also for the approved answers that rest on the source.

States: `being_read`, `waits_for_approval`, `in_use`, `failed` (never read), `expired`, `withdrawn`. The list also says when the text was last known to be up to date, how the last reading went and what went wrong. A failed reading leaves the text that is in use.

Read the whole text before you approve it, above all of a page of somebody else. Hidden text is left out where it can be seen to be hidden, and the console says so. Do not add documents about persons: everything here may be told to customers.

## Approved answers

An answer is given word for word, to exactly the questions listed. Another wording is another question, so list the usual ones. It is refused where the pack answers the question by an action, such as "Where is my order?". An answer that rests on a source stops when that source changes or goes; write it again from the new text.

## Who may see what

The labels of a caller come from their sign-in. The issuer names the claim and what its values mean:

```ts
{ issuer: 'https://id.demo-shop.example', subjectKind: 'customer', labelClaim: 'groups', labelMap: { 'gold-tier': 'members' }, … }
```

A source for `members` is found by nobody else, and nobody else can tell that it exists. Whoever may read the configuration in the console sees all sources.

## Meaning, and models

Words find a passage without any model. Vectors of an embedding model can find what is said in other words. They count only when the operator has measured what nearness is worth for that model:

```json
{ "knowledge": { "nearness": { "the-embedding-model": { "none": 0.35, "full": 0.75 } }, "limits": { "maxSources": 200 } } }
```

The name is the one the model is reported with in the usage. Those figures are an example: take a sample of questions with and without an answer in your documents, look at the cosine of each with its nearest passage, and set `none` above those without an answer. Embedding goes through the model gateway: residency, redaction and budget hold for it as for every call, and its costs are in the usage. When it is refused, words go on finding.

The offline model knows no meaning. `npm run evals` says what it reaches for each pack.

## Limits

For one tenant 200 sources, 1,000,000 characters in them, 500 approved answers with 300,000 characters and 32 different sets of labels; 2 MB for a page and 300,000 characters for a source. The operator may set `limits` to other figures; a bundle that would be too large is refused at the export.

## Leaving

Text in use and approved answers are part of the configuration of a tenant: they are in its bundle, are compared and put into force with it, and are erased with the tenant. Vectors are made again. A page is read again after a restore and until then carries the time of the restore.

## What is recorded

`knowledge.source.added`, `.fetched`, `.refresh_asked`, `.fetch_failed`, `.used`, `.withdrawn`, `knowledge.answer.used`, `.withdrawn`, and the changes with both people. Entries name sources and versions, never their text or address. A withdrawal keeps the reason as it was written, so write no personal data there.
