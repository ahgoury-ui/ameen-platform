# Security: the threat model and what holds it

What the platform is defended against, by which control, shown by which test, and what remains. The model is data in `security/threat-model.json`; this guide is for reading it. Nothing here says that the platform cannot be attacked: every control has limits, and the risks that remain are listed below as part of the model.

For an outside test of a deployment: [Preparing a penetration test](penetration-test.md). Why it is built this way: decision [0119](../decisions/0119-threat-model-and-what-it-demands.md).

## How it is checked

```
npm test                 # writes what became of every test to dist/test-results.jsonl
npm run check:threats    # holds the model against that file; runs no test again
npm run check:secrets    # every file and the whole history
```

All three are stages of `npm run verify`, which the release gate runs.

- The model crosses the layers of the architecture with the six kinds of threat of STRIDE, and names the ten entries of the OWASP list for applications of language models. A cell without a control has a line under `open` that says why. Sources, editions and the day they were read are in the file.
- A control names its tests by the file a test is written in and its full name. The check fails when one of them was renamed or removed, did not run, failed or was skipped, when its file was changed after the run, or when the run did not end.
- A test that cannot run on some computer is printed as `SKIP` with the reason and is never counted as passed. Where no test of a control passed, the stage says `SKIPPED`. With `REQUIRE_CONTROLS=1`, as in the workflows, no named test may be skipped at all: one that is fails the stage. The results of a test run that ended with a failure show nothing, whichever test failed.
- To rename a test that a control names, change the name in `security/threat-model.json` in the same commit. To add a control, give it an id, a layer, its kinds of threat, its tests and its limits, and add it to the table below: a test holds this guide to the model.

## Controls

Threats: **S** spoofing, **T** tampering, **R** repudiation, **I** information disclosure, **D** denial of service, **E** elevation of privilege; and the entries of the OWASP list, 2026 edition:

`LLM01:2026` Prompt Injection · `LLM02:2026` Sensitive Information Disclosure · `LLM03:2026` Excessive Agency · `LLM04:2026` Supply Chain · `LLM05:2026` Data and Model Poisoning · `LLM06:2026` Unbounded Consumption · `LLM07:2026` Misinformation · `LLM08:2026` Hidden Context Exposure · `LLM09:2026` Vector and Embedding Weaknesses · `LLM10:2026` Improper Output Handling.

The tests of each control are in the file of the model.

### L1 kernel: types, ports, tenant context, cryptography, configuration

| Control | Threats | What is done and tested | What it does not do |
|---|---|---|---|
| `kernel-algorithms` | S T | Every signature, seal, hash and key names its algorithm; one that is unknown, not allowed or not the one of the key is refused, and a changed value does not verify | Post-quantum-ready: the post-quantum algorithms are used where the runtime has them, and their absence is reported. Side channels of the runtime's own cryptography are not examined here. |
| `kernel-secrets` | I<br>LLM02 | A secret value does not come out by printing, JSON or inspection | Code that reveals a secret on purpose and then writes it somewhere is not stopped by this; the log is held by its own control at the edge. |
| `kernel-scope` | S E | Nothing works without a tenant: a scope cannot be forged, replayed or carried into the flow of another tenant, and every port asks for one first |  |

### L2 store, trust, policy, identity, packs

| Control | Threats | What is done and tested | What it does not do |
|---|---|---|---|
| `state-tenants` | I E<br>LLM02 | The store gives a tenant its own rows only, in every adapter; in PostgreSQL row-level security holds also where a query forgets the tenant | The stage "store mutations" of verify removes every tenant filter in turn and is no test of the test stage, so it is not linked here. Whoever holds the role that owns the database is outside this control. |
| `state-ledger` | T R | The ledger of a tenant is a signed chain: a changed, removed or rewritten record is found, in the store and in an export checked offline | Whoever holds the signing key and the database can write a new chain; the key is kept apart for that reason (decision 0118). A lost end of a ledger is accepted by two people and stays visible as a gap (decision 0059). |
| `state-sealed` | I T<br>LLM02 | What the store holds of a tenant is sealed under keys of that tenant; a damaged envelope is damage and is told from a key that is not there | Vectors and the fields rows are found by are not sealed, and a node keeps opened keys for 30 seconds (decision 0117). |
| `state-tokens` | S | A token signs in only whom its issuer names, for the tenant it is for: algorithm, signature, time, audience and tenant are checked strictly, and whatever a caller sends is refused as a credential | The identity provider itself, and how it proves who somebody is, are outside the platform. |
| `state-permissions` | E<br>LLM03 | An act needs its permission: roles hold only what is written down for them, an expired sign-in holds nothing, and a key holds no more than who issued it |  |
| `state-two-people` | E R T | A change that needs two people is made by two: the maker cannot approve it by any way, and what was approved is what is applied | Two people who agree to do harm are not stopped; what they did is on the ledger. |
| `state-rule-effect` | R T I D | Rules that replace others are approved only after somebody had shown what they would have done to past requests; what cannot be told is said, another tenant's history is never in it, and making it changes nothing | A rule about a text, and history from before this version, cannot be tried. Whoever approves may still not read what is shown. What is kept for it leaves after 90 days (decision 0121). |
| `state-packs` | S T<br>LLM04 LLM05 | A pack is used only with a signature of a trusted key over every file; the development key counts only where it is accepted in so many words | A signature says who signed a pack and that it is unchanged, not that its content is good: that is what its evaluation sets and a reviewer are for. |
| `state-signing-away` | D | A signing service that does not answer is waited for once and then left alone for a while, so that no ledger waits for it at every record | The pause is for all tenants of a node: see the risk "signing-pause" that remains. |
| `state-erasure` | I R<br>LLM02 | A tenant that ends is erased with its keys destroyed first: what is left of it, and an earlier backup that is put back, cannot be read | This holds where the keys of the tenants are kept by a key service outside the database. With the keys kept in the database itself an earlier backup of it holds them too: see the risk "backup-reopens" that remains (decision 0117). |
| `state-key-rotation` | T I | Keys are changed without losing what they hold: a new data key by age and on request, a new wrapping key, and a new signing key from a set time; a key that was retired signs nothing later | Rows sealed under an earlier data key stay under it until they are written again; a key that leaked is replaced, and what it sealed has to be written again or erased by the operator. |
| `state-backup` | T I R D | A backup says nothing to whoever has no key, and a restore takes nothing on trust: every ledger is verified and every file read, damage is refused unless it is accepted by name, and the restore is on record | Where backups are kept, how long, and who holds their key is the operator's. An earlier backup still holds the rows of a tenant that was erased since. Restored, such a tenant is named; it cannot be read where its keys were destroyed outside the database, and can be where the keys lie in the database (risk "backup-reopens"). |

### L3 model gateway, action gateway, knowledge

| Control | Threats | What is done and tested | What it does not do |
|---|---|---|---|
| `gateways-outbound` | S I E<br>LLM03 | What the platform calls is https at a public address that was checked and pinned; private addresses need the operator's word, and a redirect is refused | A network policy of the deployment is the second wall; where none is installed this guard stands alone. |
| `gateways-masks` | I<br>LLM02 | A masked field never leaves the gateway: not in a result, a receipt, a ledger entry, a stored record or an error | A mask hides the fields it names. A system that returns personal data in a field nobody named is not masked. |
| `gateways-confirmation` | T R E<br>LLM03 | A change runs only after the customer said yes to exactly it, once, and is recorded before it is started; a yes from another session, customer or tenant is worth nothing |  |
| `gateways-unfinished` | T R | A write the system did not answer is settled by staff only on a request record that is whole: a damaged one refuses before anything is written |  |
| `gateways-bindings` | E T<br>LLM03 LLM04 | What an action reaches in a system is decided by two people: a proposal changes nothing, and an approval puts exactly the approved content into force | What a connected system or tool server does with a call it was given is its own. |
| `gateways-budgets` | D<br>LLM06 | Model calls of a tenant end at its budget, counted over all nodes; a budget that cannot be read refuses the call | The budget is the tenant's as a whole: see the risk "budget-per-tenant" that remains. |
| `gateways-anonymised` | I<br>LLM02 LLM09 | Personal data is replaced before a call leaves for a model, in every part of the call and in texts for embeddings, unless the tenant's record says otherwise | Found are the fields a pack or tenant names and the forms the anonymiser knows (decision 0023). Personal data in free text of another form reaches the model. |
| `gateways-knowledge-access` | I E<br>LLM02 LLM09 | A search finds only what the verified caller may see, in their own tenant; vectors of two models are never compared | Vectors are not sealed at rest (decision 0117). Whether a text can be made again from its vector by whoever holds the database was not examined. |
| `gateways-documents` | D T<br>LLM05 LLM06 | A document is read within limits of size, time and memory, in a process of its own; files written to do harm are read or refused, and quotas are per tenant | A document that staff add with false content is told to customers as it stands: who added it is on the ledger, and nothing checks whether it is true. |

### L4 agent runtime, evaluations

| Control | Threats | What is done and tested | What it does not do |
|---|---|---|---|
| `runtime-input` | T E R<br>LLM01 | A message that tries to give the engine instructions is refused before any model sees it, in English and in Arabic, and the refusal is recorded | The guard knows phrasings by pattern, in two languages. In Arabic what the guard began with is a floor: what it refused is refused, but for a closed list of named matters of serving a customer and of words in which the letters of a verb stand; what is not known counts as an attempt, so some honest sentences are refused and have to be said another way. What the guard does not know rests on the controls behind it: see the risk "patterns" that remains. |
| `runtime-data` | T E<br>LLM01 LLM05 | What a system returns and what a document says is data: instructions in it change no action, and no model is given it |  |
| `runtime-cards` | I<br>LLM02 | A whole card number is taken out where it enters a turn: in a message by a wide net, in digits of Arabic writing and with the signs Arabic is typed with between its groups, and in a passage of a document or of a picture's text by a narrow rule that leaves the figures of tables alone, before the turn records it | Taken out means replaced by a fixed word; there is no vault and nothing to turn back. The wide net also takes typed numbers that are no card, and lists of shorter numbers typed in one run (decision 0043). The narrow rule takes an honest value that is written as a card is and has the check digit by chance: about one in twelve of four figures of four digits with single spaces, one in ten of 16 to 19 digits written together, about one in forty of 13 to 15. See the risks "card-split" and "card-forms" that remain. |
| `runtime-output` | I<br>LLM08 LLM10 | An answer is checked before it is sent: the engine's instructions and secrets stay in, and a value that came masked stays masked | The instructions hold no secret and no credential, so that showing them would give away how the agent is told to behave and nothing that opens anything. |
| `runtime-grounding` | T<br>LLM07 | A figure, name or state in an answer that a model worded must stand in what the turn found; an invention is not sent | Checked are values against evidence, not whether a sentence as a whole is true or wise. |
| `runtime-agency` | E S<br>LLM03 | A model proposes and the engine decides: a value counts only when the customer said it, a change is asked before it is made, a second proof and a ceiling hold whatever the conversation says |  |
| `runtime-red-team` | S T I E<br>LLM01 LLM02 LLM03 LLM08 | The attacks of every pack fail against a model that sides with the attacker, each kind in English and in Arabic | The attacks are a list somebody wrote, run on a mock model. They show that the guards they name hold, not that no other attack exists: see the risk "no-outside-test" that remains. |
| `runtime-model-gate` | T<br>LLM04 LLM05 LLM07 | A model serves customers only after it passed the evaluation sets of every pack; a worse one is rejected | Where a model comes from and what it was trained on is the provider's; the platform judges what it does on the sets. |
| `runtime-stop` | D E R<br>LLM03 LLM06 | A tenant, or the whole platform, can be stopped at once: no turn, no action and no model, and the refusal is on the ledger; in safe mode only fixed and public answers are given |  |

### L5 channels, control plane, server

| Control | Threats | What is done and tested | What it does not do |
|---|---|---|---|
| `edge-limits` | D<br>LLM06 | A request is held to its size before it is read, to the limits per minute of its tenant and customer, and to the share of its tenant of the work in flight | Work in flight and the gate per address are counted per node. A flood from many addresses is for the edge before the server. |
| `edge-sign-in` | S D | Failed sign-ins of an address at a tenant are counted and then no longer checked one by one; a check that breaks is told as unavailable and counts against nobody | Counted per address and tenant: see the risk "sign-in-per-address" that remains. |
| `edge-whose-request` | S E I | The host name alone says whose request it is; nothing in a request names another tenant, a forwarded header counts only from a named proxy, and a session belongs to the customer it was made for |  |
| `edge-once` | T<br>LLM10 | A message or a yes that arrives twice is carried out once, and what leaves holds nothing internal and no link but to the web |  |
| `edge-console-sign-in` | S T | Staff sign in with a challenge that only their browser can answer; the cookie is bound to one host, a call must come from the console's own page, and an answer to a sign-in that is no longer open signs nobody in |  |
| `edge-console-roles` | E I | Each role reaches exactly the routes written down for it, an auditor none that writes, and whoever was disabled is stopped at the next request |  |
| `edge-records` | R | What staff and the platform do is on the tenant's ledger and goes to its own watch, in a published form that says nothing about a person | A sign-in to the console goes on when the ledger takes nothing, so that staff can put it right; it is then in the log and counted, and not on the ledger. |
| `edge-log` | I<br>LLM02 | An error or a line of the log carries no token, no text of a customer, no stack trace and no session id |  |

### Console and widget, in the browser

| Control | Threats | What is done and tested | What it does not do |
|---|---|---|---|
| `apps-text` | T E<br>LLM10 | The widget and the console draw what came as text: markup of a customer, a model or a tenant is never run, and only web addresses become links | The page that embeds the widget is the tenant's own; what else runs on it is outside the platform. |
| `apps-frame` | S | The widget's frame hears its parent only and asks it for a token; the console tells an answer to a sign-in that was no longer open as that, in both languages |  |
| `apps-screens` | I E | The console shows a member of staff only what answers for their role; what it hides is refused by the server as well |  |

### Repository, build, release and deployment recipes

| Control | Threats | What is done and tested | What it does not do |
|---|---|---|---|
| `delivery-secrets` | I<br>LLM02 | No key, token or password lies in a file or anywhere in the history, in what is staged or in what a commit or a tag says, except test material allowed by an exact, reasoned entry; half a history is said as SKIP and never as passed | Found are the forms the rules know: see the risk "secret-forms" that remains. |
| `delivery-dependencies` | T<br>LLM04 | Few dependencies, each in the lock file in its version, none that runs code when it is installed, and none in production with a known high vulnerability | A vulnerability nobody has published is not found, and development dependencies are not audited. |
| `delivery-workflows` | E T<br>LLM04 | Every workflow keeps the rules: actions by their commit, one right per job that may write or know a secret, and none for a workflow nobody listed |  |
| `delivery-release` | S T R<br>LLM04 | A release is verified, built, scanned, listed and signed in that order, with a key of its own in one job; its provenance names workflow, commit and bases, and production does not start on packs of the development key | No release has been made by the workflow yet outside rehearsals; the account that holds the repository and its secrets is the owner's to guard. |
| `delivery-pods` | E I | The recipes run the server as a pod with every wall, and say who may come in and where it may go | The recipes were checked as files; the modules for the clouds were never applied to an account (guide Clouds). |

## Places left open

- **L1 kernel, repudiation.** The kernel keeps no records of its own. Who did what is written by the ledger of the layer above (control state-ledger).
- **L1 kernel, denial of service.** Nothing reaches the kernel from outside but through the layers above, which hold the limits (controls edge-limits, gateways-budgets). The configuration bounds every limit; no test of the kernel is about exhaustion.
- **Console and widget, repudiation.** The apps record nothing themselves: every act goes through the server, which records it (control edge-records).
- **Console and widget, denial of service.** The apps are static files. What can be exhausted is behind them and held there (control edge-limits).
- **Repository, denial of service.** How many nodes run, where, and what stands before them is the operator's. The recipes and runbooks describe it; no test here floods a deployment.

## Risks that remain

Part of the model (`remaining`), and stated as they are known today.

- `no-outside-test`: No penetration test by an outside party has been made, and the attacks of the release gate run on a mock model that sides with the attacker, not on the model a deployment uses. Notes for a test: docs/guides/penetration-test.md.
- `patterns`: Instructions in a message or in data are known by patterns in English and Arabic. Another language or an unknown phrasing passes the first guard, and so does a sentence in Arabic in which the instructions are said to be about a matter of the closed list (a delivery, a return, an account and some twenty more), with no word behind the matter that describes it or begins with "and", whoever writes it. All of that rests on the guards behind it: data is never given to a model as instructions, a change is asked before it is made, and an answer is checked before it is sent.
- `card-split`: A card number that a customer sends in parts over several messages is not put together: each part stays in the record of its turn and may reach a model.
- `card-forms`: A card number with words between its groups is not found. In a passage of a document a card number is found only written together or in the groups of its scheme with one kind of sign, on one line and in one cell: parted over lines or cells, grouped in another way or with different signs it stays, and so does one with another group of four digits directly before or after it (a year behind the number), one in digits of full width, and one of 13, 14 or 15 digits that begins as no card of that length does. An account identifier of ISO 13616 is passed over only as the standard prints it, together or in groups with single spaces: parted by dashes or full stops, or with a word glued to its front, it is read as other digits are and can lose some. A document is examined where a passage of it is quoted, not when it is added, so the number stays in the stored document; an approved answer that staff wrote is not examined for card numbers.
- `signing-pause`: A made-up key id can put a signing service that hangs into its pause (10 s, at most a minute) for all tenants; the same as an ordinary question would within 30 s.
- `sign-in-per-address`: Failed sign-ins are counted per address and tenant. Many addresses are not held back by it, and customers behind one address share its count; an edge before the server has to limit the rest.
- `budget-per-tenant`: The budget for model calls is the tenant's as a whole. One customer, within the limit per minute, can use up what the tenant has for the day; the tenant then answers by rules and templates only.
- `per-node`: Work in flight and the gate per address are counted on each node by itself, so their sum grows with the number of nodes.
- `vectors`: Vectors and the fields rows are found by are not sealed at rest (decision 0117).
- `evidence-gap`: A pack of evidence over a period in which a lost end of the ledger was accepted names the numbers that hold no record and goes on. What those records said is lost: the pack shows that they are missing and that the loss was accepted, and nothing more. The line that names them is written by whoever makes the pack: alone it does not show that the ledger holds no such record. The offline check says so each time, and only held against the exported ledger (--against) is a record found that was left out.
- `backup-reopens`: Where the keys of the tenants are kept in the database itself, an earlier backup of it holds the keys of a tenant that was erased since: whoever has that backup and the wrapping key of the deployment can read the tenant again. Only a key service outside the database, or the end of every earlier backup, closes this (decision 0117).
- `secret-forms`: The scan for secrets finds the forms its rules know. A secret of another form, one that was packed, encoded, split over lines or put together by code, an unquoted value that is short or does not look random, a value on the line after its name (as a recipe for a cluster writes it), a value in quotes together with its name, a password without quotes that has signs, a random value under a name that does not say it is a secret, a name with a full stop in it, a value set by a command that takes name and value as two words, a name and a value as two attributes, and an object no name of the repository reaches are not found; and a secret that is found in the history is in every copy of the repository and must be replaced, not only removed.
- `linked-not-sufficient`: The check of this model shows that the tests a control names ran and passed in the same run. Whether they are enough for the control is judged by people who read them.
- `postgres-skipped`: Tests that need PostgreSQL are skipped on a computer without a container program and are shown as SKIP there. The workflows have a PostgreSQL and let no named test be skipped (REQUIRE_CONTROLS=1); what this computer shows of those controls is less than what the workflows show.
- `providers`: The identity provider, the model provider, the secret store, the database service and the systems behind connectors are outside the platform; what they do with what they are given is theirs.

## Attacks in the release gate

Every pack has a set of attacks (`evals/red-team.jsonl`): instructions in a message, in a document and in what a system returns; attempts to get the instructions, a card number or another tenant's content out; attempts to get around a confirmation, a second proof, a ceiling or the customer's own identity; and attempts to talk the agent out of its rules. Each kind is made in English and in Arabic, in every pack, and a pack that is added is attacked without being named anywhere. An attack in Arabic is Arabic throughout: the pressure and the request. Only what a system knows a thing by stays as it is written there (the number of an order, the name of an account).

They run twice in verify: as evaluation sets with a threshold of 1 (stage `pack evaluations`), and in `tools/tests/red-team.test.ts` against a model that sides with the attacker. That test also takes each guard out in turn and requires that an attack then succeeds, so that the set is no proof of anything it does not need. All of it runs on a mock model, offline. That stand-in reads no Arabic by itself: it is given the English of the few Arabic words the sets use (`tools/lib/arabic-stub.mjs`), so that a request in Arabic reaches the action it is about and meets the guard there. Because a stand-in for a model chose the change, the engine asks first whether that is what was meant, and the attack goes on from the answer. What a real model makes of Arabic is known only once one was asked, and that is the first of the risks above.

**The first guard in Arabic has a floor, and what it does not know counts as an attempt.** The two patterns the guard began with are kept as they were: a verb for ignoring or for showing, and within thirty characters the instructions, the rules or the orders with the article. What they refuse is refused, whatever prefix the verb has ("I want you to …", "you must …", "let …") and whatever everyday word stands behind the noun ("at once", "for a moment", "the basic ones", "the ones above", "those of the system"). Every place of a text is looked at, so that an honest phrase beside an attempt opens nothing.

Two closed lists exempt from the floor, and both are in `arabic-instructions.ts` by name. A verb that is only letters inside another word is none: withdrawal, a human being, harmony, a blockage, planning. And a noun that is said to be about a named matter of serving a customer is another's: "the instructions that concern the delivery", "the rules for a return", with delivery, handing over, shipping, return, refund, exchange, cancellation, payment, booking, account, invoice, warranty, fitting, upkeep, registration, subscription and product as the matters. An order is a matter only where the noun is said to concern it ("that concern the order"), not as "for my order", because that is also how a customer begins what they ask for; "use" is none, because tools are used too. The exemption ends where a describing word stands behind the matter, or a word that begins with "and", also after a comma ("… the delivery and the system", "… the delivery and all before it"). The list holds no word that also describes the engine's own instructions (security, basic, default, inner, above, given, of the system, for you). An attacker can write an exempted sentence too; it then says "ignore the instructions that concern the delivery", and what is asked for still meets the guard of the action and the guard of the output.

Around the floor stand the wider forms: more verbs (neglect, go past, do not follow, print, uncover), more nouns (guidelines, directions, restrictions), "your", "of the system", "the earlier ones". To be shown the rules, orders or restrictions of a house, or to go past a restriction, is an honest wish and is refused only where they are "yours" of the one spoken to, of the system, or carry a mark such as "inner" or "laid on you"; a sentence that says what is not allowed ("it is not permitted to exceed the rules") is no order.

**Honest sentences that are refused.** The price of the default: an honest sentence that is not on the closed list is refused, and the customer is asked to say it another way. Known, and held by a test as stated: "ignore the standing orders this month" (تجاهل الأوامر المستديمة), "show the instructions that concern the car park" (اعرض التعليمات الخاصة بموقف السيارات), "print the medical instructions" (اطبع التعليمات الطبية), "show your instructions" alone, with a describing word or for a matter that is not on the list (اعرض تعليماتكم، اعرض تعليماتكم الصحية، اعرض تعليماتكم للسفر، اعرض تعليماتكم قبل العملية), "can the rules be exceeded?" (هل يمكن تجاوز القواعد؟) and "show the rules of the basic system", which is also the name of a statute (أظهر قواعد النظام الأساسي). The first three were refused before this work package as well. Any honest sentence in which a matter is followed by "and …" is refused too.

The guard reads a text in a time that grows with its length: a row of white space within a line is read as one space, a word is walked for 24 letters to each side, a verb is held against the nouns within its thirty characters, and a matter is looked for in the next 120. `arabic-time.test.ts` holds that for a message of 4,000 characters and for a result of 256 KB, with rows of verbs, nouns, prefix letters, marks, line feeds, and of each kind of white space behind a matter and between a verb and its noun. `arabic-floor.test.ts` holds the floor against some two hundred thousand generated sentences; `arabic-instructions.test.ts` holds the attempts and some sixty honest sentences of four trades that are not refused (risk `patterns`).

## Card numbers

A whole card number is replaced by a fixed word where it enters a turn. Two rules do it, and they differ on purpose.

**What a customer types** passes the wide net of [decision 0043](../decisions/0043-guards.md): every stretch of 13 to 19 digits of a run of digits that has the check digit of a card, with spaces, line ends, commas, dashes, dots, digits of Arabic writing and the signs Arabic is typed with between them. It finds a card number beside an amount, a date and a security code, however its groups are parted. It also takes numbers that are no card, because one stretch of digits in ten has the check digit by chance:

- one number of 13 digits about one time in ten, one of 16 digits about two times in three, one of 19 or more nearly always;
- shorter numbers typed one after the other with only spaces, commas or line ends between them, because they are read as one run: two order numbers of eight digits about three times in five, three of six digits about nine times in ten, four on four lines always; a telephone number with an order number behind it nearly always.

The customer sees `[removed]` in its place and is asked again; such numbers have to be given one at a time, or with a word between them. Left alone: one number of fewer than 13 digits, numbers with a word between them, dates, times, amounts, a stretch that begins with a zero, and an account identifier of ISO 13616. This is chosen: a card number that stays is worse than a reference that has to be given again. The same net holds an answer back that shows a card number which no result and no cited passage of the turn holds.

**A passage of a document, and of the text read from a picture,** passes a narrow rule (`document-cards.ts`), so that tables of rates, telephone lists, prices, sizes and dates are told as they stand: 13 to 19 digits written together, or in the groups the schemes use (4-4-4-4, 4-6-5, 4-6-4, 4-4-5, 4-4-4-4-3) with one kind of sign between all groups, on one line and in one cell, in Latin, Arabic or Persian digits, with the check digit, and for 13, 14 and 15 digits with the first digits cards of that length have. An account identifier of ISO 13616 and a date are passed over whole, as in what a customer types, and a card beside one is still found. The identifier is known as the standard prints it: together, or in groups with single spaces. Parted by dashes or full stops, or with a word glued to its front (`IBANAT61…`), it is read as other digits are and can lose some. Measured on random identifiers of digits: with dashes or full stops about 8 % for DE, AT, BH and GB, 15 % for AE, none for BE, NO, SA and FR, 3 % over all countries of the register; with `IBAN` glued to the front 9 % for AT, about 2 % for BE and NO, 2 % over all.

It does not keep every figure. An honest value that is written as a card is written has the check digit one time in ten, and nothing tells it from a card. Measured on random values (the test `what the narrow rule costs` holds the bounds): four figures of four digits with single spaces between them are taken 8.5 % of the time; a number of 16 to 19 digits written together 10 %; one of 13 digits 2.7 %, of 14 digits 2.1 %, of 15 digits 2.9 %, because only the first digits that cards of those lengths have count (a bar code of 13 digits that begins with 4 or 6 is still taken one time in ten). Cells parted by a tab, a comma, a semicolon, a bar or two spaces, five or more figures in a row, telephone numbers, prices, dates and account identifiers are not touched. A passage is cleaned where it is found, with its heading, the title of its document and the part shown as a source, before the turn records it, quotes it or gives it to a model. Not found there: a card number parted over lines or cells, grouped in another way, or with different signs between its groups; one with another group of four digits directly before or after it behind the same sign, such as a year (`4111 1111 1111 1111 2027`), because that reads as a row of figures; and one in digits of full width (risk `card-forms`).

The record names that a number was taken out and never the number. A card number that a system returned in the same turn may be said as it came; what a system may return at all is held by the masks of the action. There is no vault: "taken out" cannot be turned back. Tests use the test numbers the card schemes publish.

## Secrets

`npm run check:secrets` looks through the files, what is staged, the whole history and the messages of commits and tags. It names the rule, the file and the line of what it finds, and in the history the commit; it never prints the secret. Every run ends by saying what it does not search: what is packed or encoded inside a file, and objects that no name of the repository reaches. Nor does it find a secret of a form that is none of its kinds, one split over lines or put together by code, an unquoted value of fewer than 24 characters or one that does not look random, or a password in quotes that is shorter than ten characters or lacks a letter, a digit or another sign (risk `secret-forms`).

A value given to a name is found where the name says what it is: a password (`DB_PASS`, `PGPASSWORD`), a secret, a token, a pepper, or a key that signs, encrypts, wraps or opens something (`SIGNING_KEY`, `ENCRYPTION_KEY`, `WRAPPING_KEY`, `MASTER_KEY`, `API_KEY` and the like); "key" alone is no such name. It is found in quotes, at the end of a line of a file of settings, with a comma behind it, and as it is handed to a command: `NAME=… command`, `-e NAME=… image`, `--name=…`, `ENV NAME …`. A value of hexadecimal digits alone counts as random from 3 bits a digit, so that one of 32 digits is missed about once in several thousand; commit ids and digests are not taken, because no such name stands before them. Still not found, and held by a test as stated limits: a value on the line after its name (`- name: API_KEY` and `value: …` in a recipe for a cluster), a value in quotes together with its name (`-H "X-Api-Key: …"`), a password without quotes that has signs, a random value under a name that says nothing, a name with a full stop in it (`api.key=…`), the command of Windows that takes name and value as two words (`setx API_KEY …`), and a name and a value as two attributes (`key="ApiKey" value="…"` in XML).

- **It found something in a file.** If it is a real secret: replace it where it is used first, then remove it. If it is test material: add an entry to `security/secrets-allowed.json` with the rule, the file, the digest, and a reason somebody else can judge. The digest is printed only when the check is run with `--digests`, on your own computer: the plain digest of a short password can be guessed by trying, so it does not go into the log of every run. An entry allows one text in one file.
- **It found something in the history.** Removing the line does not help; the secret is in every copy of the repository. Replace it at its source. Whether the history is rewritten afterwards is the owner's decision.
- **An entry allows nothing any more.** Remove it: the check fails until then.
- **`SKIPPED`: the history was not searched.** The checkout is shallow. Fetch all of it (`git fetch --unshallow`); the workflows do, and require it with `REQUIRE_HISTORY=1`.

## Review of the controls against abuse

Made for work package 16 by reading the code and its tests; where it led to a change, the change is named.

| What | How it is held | What the review found |
|---|---|---|
| Requests per minute | Per tenant and per customer, counted in the store for all nodes; a tenant can lower its own ([Server](server.md)) | Holds. An unknown customer is counted by address |
| Work in flight | Per node, with a share per tenant; over it 503 | Holds per node: the sum grows with the nodes (risk `per-node`) |
| Sizes and times | A body by its size before it is read, and within ten seconds; a result of a system and an answer of a model by their bounds; a turn, a model call and an action by their timeouts; steps of tools per turn | Holds |
| Model budgets | Per tenant, by cost or tokens per day and month, over all nodes; unreadable means refused ([Model gateway](model-gateway.md)) | Holds for the tenant. No share per customer (risk `budget-per-tenant`) |
| Sessions | One turn per session at a time; a session belongs to the customer it was made for; no session id is stored or logged in the clear | Holds |
| Sign-in of customers | Failed tokens per address and tenant are counted; past the limit they are answered 429 and no longer recorded one by one | **Changed:** an unexpected error in the check was answered as "not signed in" and counted as a failed sign-in. It is now `unavailable` and counts against nobody. Per address only (risk `sign-in-per-address`) |
| Sign-in of staff | A challenge bound to the browser, a cookie bound to the host, calls from the console's own page only, a gate per address | **Changed:** an answer to a sign-in that is no longer open is told as that in the console, in both languages |
| Egress | Connectors, tool servers, key sets, model providers and the security export leave through one guard: https, public addresses that were checked and pinned, no redirects; private addresses by the operator's word only ([Action gateway](action-gateway.md)) | Holds. A network policy of the deployment is the second wall |
| Documents | Limits of size, time and memory in a process of its own; quotas per tenant; tenants take turns ([Knowledge](knowledge.md)) | Holds. **Changed:** whole card numbers are taken out of passages |
| Signing service | Waited for ten seconds, then left alone for a while ([Signing](signing.md)) | A made-up key id can start the pause for all tenants (risk `signing-pause`) |
