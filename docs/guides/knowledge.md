# Knowledge

A tenant gives the assistant documents to answer from, and answers written by people. It is done in the console under **Knowledge**. Decisions [0073](../decisions/0073-sources-and-their-versions.md) to [0080](../decisions/0080-web-addresses-are-off.md).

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

**Try a question** shows which passages are found and whether the best is sure enough to be told. It also says when the assistant would not look into the documents at all, because a pack places the text at an action or because it is no question.

## What is answered from documents

Only a question about what holds for everybody. A request, a complaint, a report of danger and a question about something of the customer's own are not.

A passage answers only when it holds everything that tells the thing asked about apart. Asked for the platinum card, the assistant does not tell the fee of the classic one: it says that it found no answer. So write documents in the words your customers use, and:

- give each thing its own heading, and say in it what it is about;
- keep what belongs together in one paragraph, one list item or one row. A list item is quoted with the sentence before the list, a row with the names of its columns;
- put a limit into the same paragraph as what it limits, or right after it in one that begins with "This", "Except" or the like. A note directly under a table or list is told with every row. A limit elsewhere is not told; the assistant then only says that the document says more;
- say whom something is for: "the pool for children". Asked for it, the assistant does not tell the hours of the other pool.

The passage is told whole and as what its document says, not as the answer: "This is what the document “Gift cards” says: … If this does not answer your question, a member of staff can help you." A model, where one is used, only chooses which of the found passages that is.

Where customers have other words for something, add them as `synonyms` in the overlay of the pack: `{ "synonyms": [["loyalty points", "stars"]] }`. A second person approves that, because two words that are not the same make wrong answers. A small slip in a longer word is forgiven.

## Sources

| | |
|---|---|
| Files | text, Markdown, HTML, JSON, CSV in UTF-8. PDF and Word are refused: save them as text first |
| Pages | only where the operator switched them on, see below. One address that begins with `https://` and is open to everybody. A private address needs an entry of the operator under `knowledge.outbound`. No link is followed, and no redirect: give the address it leads to |
| Only for | labels of callers. Empty: everybody |
| Not after | a date from which it is not used |
| Read again | every so many hours, or only when somebody asks. Changed text always waits for a second person |

**Web pages are off by default.** Without them, save the page and add it as a file. The operator switches them on for all tenants:

```json
{ "knowledge": { "addresses": true } }
```

A page is read in the same process that answers customers, and whoever owns the page decides what is in it. Its size, the time of reading and the work are limited, and nothing of it is used before a person approved it; still, switch it on only where tenants name pages you trust. Switched off again, what came from a page stays in use, is not read again, and its next version is a file.

Nothing is used before a second person approved its text. Withdrawing needs one person and works at once, also for the approved answers that rest on the source.

States: `being_read`, `waits_for_approval`, `in_use`, `failed` (never read), `expired`, `withdrawn`. The list also says when the text was last known to be up to date, how the last reading went and what went wrong. A failed reading leaves the text that is in use.

While a next version waits, the console shows both: the text in use and the one that waits.

When a page changed, its new text waits for a second person like the first one, whatever the change is, and answers stay with the text in use until then. When it is the same, only the date it was last known to be right moves on.

Read the whole text before you approve it, above all of a page of somebody else. The change shows all of it in pages, what is new or changed first. Hidden text is left out where it can be seen to be hidden, and the console says so. It also says when the page has styles that could not be read, as most pages have: then compare the text with the page, because text that a visitor does not see may be among it. Do not add documents about persons: everything here may be told to customers.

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

The name is the one the model is reported with in the usage. Those figures are an example. From `full` on, a passage may answer although a word of the question is not in it, so measure it: take questions with an answer in your documents, and questions beside them (another card, another room, another country), look at the cosine of each with its nearest passage, and set `full` above all that have no answer. When the two cannot be told apart, leave the model out of `nearness`. Embedding goes through the model gateway: residency, redaction and budget hold for it as for every call, and its costs are in the usage. When it is refused, words go on finding. While a tenant is in safe mode or stopped, or held at L0 by its record, a pack or an overlay, nothing goes to an embedding model, neither questions nor documents; pages are still read again, and their vectors are made afterwards.

The offline model knows no meaning. `npm run evals` says what it reaches for each pack.

## Limits

For one tenant 200 sources, 1,000,000 characters in them, 500 approved answers with 300,000 characters and 32 different sets of labels; 2 MB for a page and 300,000 characters for a source; 1,000,000 characters of the style sheets in one page, of which more is counted as not read, and 200 columns in a table. The operator may set `limits` to other figures; a bundle that would be too large is refused at the export.

## Leaving

Text in use and approved answers are part of the configuration of a tenant: they are in its bundle, are compared source by source and put into force with it, and are erased with the tenant. Vectors are made again. A page is read again after a restore and until then carries the time of the restore.

## What is recorded

`knowledge.source.added`, `.fetched`, `.refresh_asked`, `.fetch_failed`, `.used`, `.withdrawn`, `knowledge.answer.used`, `.withdrawn`, and the changes with both people. Entries name sources and versions, never their text or address. A withdrawal keeps the reason as it was written, and it cannot be deleted from the ledger, not even when the tenant or a customer is erased: write no personal data there.
