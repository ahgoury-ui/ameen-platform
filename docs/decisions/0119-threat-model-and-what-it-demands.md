# 0119 — The threat model as data, a check that reads the test run, and a scan for secrets

Date: 2026-12-30. Work package: WP16, part C. How to use it: the guides [Security](../guides/security.md) and [Preparing a penetration test](../guides/penetration-test.md).

## The threat model is a file of data, and each control names its tests

`security/threat-model.json` holds the layers of the architecture, the six kinds of threat of STRIDE, the ten entries of the OWASP list for applications of language models, the controls, the places left open and the risks that remain. Both lists were looked up on 2026-12-30 and not written from memory; the file names edition, address and day, and says where the sources disagree with each other.

- **A control names at least one test**, by the file the test is written in and its full name (`suite > test`). The file a test is *written* in is what the runner of Node reports: a suite that several files run, such as the conformance of the store, is named by the file that holds it.
- **Every cell has an answer.** A layer and a kind of threat have a control, or a line under `open` that says why not; so has every entry of the OWASP list. A cell that is merely empty fails the check.
- **`limits` and `remaining` are part of the model.** A control says what it does not do, and the list of risks that remain is as much held by the check as the controls: the guide must name every one of them.

Why data and not a document: a document about controls goes stale without anybody noticing. This one fails the build when a test it relies on is renamed, removed, skipped or fails.

## The check reads the results of the test stage and runs nothing again

The test stage (`tools/run-tests.mjs`) now writes what became of every test to `dist/test-results.jsonl`, with a second reporter beside the one that prints: one line per test with file, name and `pass`, `fail`, `skip` or `todo`, a first line when the run began and a last line with its status. The file is begun anew by every run, so results of an earlier run are never read as those of this one.

`tools/check-threat-model.mjs` is the stage `threat model` of verify, directly after `tests`. For every test a control names it fails when the test

- is not among the results (renamed, removed, or its file did not run),
- failed, or was only marked as to do,
- was skipped, unless the model itself says where it may be skipped (`skippedWhere`),
- stands in a file that was changed after the run began, or the run did not end.

**A skip is shown as a skip.** A test that cannot run on some computer (PostgreSQL without a container program) is printed as `SKIP` with the reason the model gives and the one the test gave, and is never counted as passed. Tests that are not even registered where they cannot run are known by the skipped test that stands in their place there (`standIn`); a stand-in that *ran* says nothing about the test and counts for nothing. When no test of a control passed in the run, the stage ends as `SKIPPED` (exit 3, as the browser stage does), and with `REQUIRE_CONTROLS=1`, which the workflows set, any named test that was skipped fails the stage: the workflow has a PostgreSQL, so nothing the model names needs to be skipped there. Run by itself the stage also fails on the results of a test run that ended with a failure, whichever test failed.

What the check does not show: that the tests are *enough* for the control. That is judged by whoever reads them, and the model says so among the risks that remain.

**A link was tried by taking the control out.** After the first review each control was removed from the source once, by hand, and its linked tests were run: where none of them failed, the link was wrong and was changed (sealing, the four checks of a token, the labels of a search, the record of a member of staff who signs in, what the server refuses beside what the console hides, an address inside behind a name, the verdict on a worse model, the walls of a pod). The controls of the runtime that the attacks hold are removed by the test of the attacks itself, which requires that an attack then succeeds. This was done once and is no stage of verify: a link that is added later is as good as whoever adds it reads the test. The end of a tenant, the change of keys, and backup and restore have controls of their own since then (`state-erasure`, `state-key-rotation`, `state-backup`).

## A scan for secrets without a new dependency

`tools/check-secrets.mjs` is the stage `secrets` of verify. It looks through every file of the work tree that git knows or would add, and through the whole history (`git log --all -m -p`: every commit of every branch, and what only the making of a merge added), and through what is staged and what the messages of commits and tags say, for twenty kinds of secret: private keys in PEM (also as a PGP block), in DER and as JWK, keys of clouds, code hosts, model providers, chat and payment services, storage accounts, tokens of package and model registries and of OAuth, webhooks of chat services, signed tokens, a bearer header, addresses with a password, and a secret assigned to a name that says it is one, with quotes or, as in `.env`, YAML and ini files, without, or handed to a command (`NAME=… command`, `-e NAME=… image`, `--name=…`, `ENV NAME …`). The rules are data in `tools/lib/secret-rules.mjs`.

After the second review: a name says it is a secret when it holds a word for a password (also `pass` as a word of its own), `secret`, `token`, `pepper`, `credential`, or a key that is said to sign, encrypt, wrap or open something; `key` alone is none, so that public keys, primary keys and the keys of maps stay quiet. A value of hexadecimal digits alone counts as random from 3 bits a digit and not from 3.6, which sixteen different digits reach in 32 places less than six times in ten. A value of small words and numbers with strokes between them, and a path, is a name somebody gave and not a secret. Three texts of tests met the wider names: one is such a name and left the allow list, two are test material and entered it with their reasons.

Files and patches are read as bytes and parted at line feeds only, so that nothing a file holds (a lone carriage return, a separator of Unicode) can pass for a heading of git. A file in UTF-16, one with zero bytes, and one that git or its attributes call binary are read like the others. A file has one name in the tree and in the history, whatever letters it is written in.

- **It never prints what it finds**: the rule, the file, the line and, in the history, the commit. The digest an entry of the allow list needs is printed only with `--digests`: the plain digest of a short password can be guessed by trying, so it is not put into the log of every run.
- **Every run says what it does not search**: what is packed or encoded inside a file (an archive, base64 of a file, a picture), and objects that no name of the repository reaches. Also not found: a secret of a form that is none of the kinds, one that is split over lines or put together by code, an unquoted value of fewer than 24 characters or one that does not look random, a value on the line after its name (a recipe for a cluster), a value in quotes together with its name (a header handed to a command), a password without quotes that has signs, a random value under a name that says nothing, and a password in quotes that is shorter than ten characters or lacks a letter, a digit or another sign. `check-secrets-names.test.ts` holds these as stated limits.
- **What may stand is allowed by an exact entry** in `security/secrets-allowed.json`: one rule, one file, the digest of one text, and a reason. No folder and no pattern can be allowed. An entry that allows nothing any more fails the check, so the list does not outlive what it was for. The entries there are test keys and the development key of the packs (0035), which production refuses.
- **Half a history is not a pass.** In a shallow checkout, or without git, the stage says `SKIPPED` and that the history was not searched; with `REQUIRE_HISTORY=1`, which the workflows set together with a full checkout, it fails.
- No network and no program beside git.

When the scan was first run over this repository it found nothing in the history that is not test material still in the tree.

## Card numbers: what "taken out" means

A whole card number is replaced by a fixed word where it enters a turn; there is no vault and no token that leads back to the number, so nothing can be turned back (0043 stays as it is). This package added the signs Arabic is typed with between the groups of a number (the Arabic comma, the two Arabic separators of numbers, and the tatweel) to what is read in a message.

Passages of documents, and of the text read from pictures, get a rule of their own (`document-cards.ts`), changed after the first review. The wide net of 0043 takes about one stretch of digits in ten by chance, which a customer who types one number can bear and a table cannot: a list of rates, telephone numbers, prices or dates lost figures. The narrow rule takes 13 to 19 digits written together, or in the groups the schemes use (4-4-4-4, 4-6-5, 4-6-4, 4-4-5, 4-4-4-4-3) with one kind of sign between all of them, on one line and in one cell, in Latin, Arabic or Persian digits, with the check digit. A test with a fixed seed holds that tables, telephone lists, price lists, sizes, dates and account identifiers in both languages are not touched as the reader of documents writes them, and that the known forms of a card number are still found.

After the second review: the rule does not keep every figure, and no rule can. An honest value written as a card is written has the check digit one time in ten. Measured on random values: four figures of four digits with single spaces 8.5 %, 16 to 19 digits written together 10 %. For 13, 14 and 15 digits written together or in groups only the first digits count that cards of those lengths have (13: 4, 50, 56 to 69; 14: 300 to 305, 3095, 36, 38, 39, 50, 56 to 69; 15: 1, 2131, 34, 37, 50, 56 to 69), which brings them to 2.7 %, 2.1 % and 2.9 %; a test names the schemes of each length, so that no real card is lost to it. The longer lengths are not narrowed: too many schemes issue them to list their first digits without losing one. An account identifier of ISO 13616 is passed over whole, in every country of the register, also in Arabic or Persian digits, and a card that stands beside it is still found. Stated as not found: a card with another group of four digits directly before or after it behind the same sign (a year), and digits of full width. A passage is cleaned where it is found, with its heading, the title of its document and the part shown as a source, before the turn records it: no row or event of the store holds the number. Published test numbers only are used in the tests.

Not built, and named among the risks that remain: a number sent in parts over several messages, a number with words between its groups, a number in a document that is parted over lines or cells or grouped in another way, and looking at a document when it is added and not when it is quoted.

## The first guard in Arabic, after the second and the third review

After the first review the pattern was widened and refused honest sentences: to be shown the standing orders or the restrictions on a card, to ask whether a restriction can be exceeded. After the second review a noun counted as the engine's own only by a mark, and whatever was not known counted as honest. That was wrong, and so was the sentence that stood here, that every attempt the pattern knew before was still refused: an attack was written by adding one everyday word ("ignore the instructions at once", "… the basic ones", "… the ones above"), or by a prefix of the verb ("I want you to ignore …"). The test that was said to hold the list held the bare forms only.

Now (`arabic-instructions.ts`) the default is turned round:

- **The floor.** The two patterns of the guard before this work package are kept as they were, verb and noun within thirty characters, at every place of a text. What they refuse is refused.
- **A closed list exempts**, by name: five words in which the letters of a verb stand and no verb, and a noun that is said to be about one of some twenty matters of serving a customer (delivery, return, order, account and the like) behind one of a few words for "about", with no describing word after the matter. The list holds no word that also describes the engine's own instructions, and a test holds that.
- **An exemption does not open the sentence**: an exempted phrase beside a real attempt is refused.
- **The wider forms** of the first two reviews stay: more verbs, with the prefixes a verb takes, more nouns, "your", "of the system", "the earlier ones". A noun with the article counts there too unless a named matter follows.

`arabic-floor.test.ts` is a differential test: it holds the two patterns as a frozen copy, makes some two hundred thousand sentences (verbs with every prefix, nouns, and more than sixty words behind the noun, of an attack and everyday), and requires that whatever the floor refuses is refused or has a tail that the test names. With the code of the second review it fails on three sentences in four.

After the fourth review: the exemption ends where a word that begins with "and" follows the matter, also after a comma; an order is a matter only where the noun is said to concern it, and "use" is none. And the guard is bounded in time: the word around the letters of a verb was walked to both ends for every verb found, so a row of verbs without a space took a time that grew with the square of its length (about a second for 4,000 characters, ten for 12,000, in the one thread of the node). The walk now ends after 24 letters to each side, and a longer word counts as a verb; a verb is held against the nouns within its thirty characters only; a matter is looked for in the next 120 characters. One pattern of the guard for results, the made-up message of a system at the start of a line, read a row of line feeds again from each of them and now reads it once, with the same matches. `arabic-time.test.ts` holds the times.

After the fifth review: behind a matter the pattern allowed white space, a comma that could be left out, and white space again, so a long row of spaces was shared out between the two in every way, and the wider forms read that over the whole line (45 seconds for 131,072 spaces). The cause is taken away at the root: before anything is read, a row of white space within a line becomes one space, so no pattern of the guard meets a long row of it, and the comma now carries the white space behind it. A long row therefore neither parts a verb from its noun nor hides the word that ends an exemption, and a sentence is judged as it would be with single spaces.

Two older places where a large result of an action held the node, found by the reviewer of this part, are bounded with it. The reader of the check of grounding takes every string of a result in as evidence, up to 256 KB: its pattern for addresses began an address of mail again at every word of a row of words and dots (16 seconds for 128,000 characters), and beside it stood others of the same kind: signs, zeros or slashes at the end of a run stripped by a pattern that began at each of them, the text put together again for every link, date and time taken out of it, a figure made again for every word of a magnitude behind it. Each is replaced by a walk that reads the text once and reads it as before; the pattern for addresses is kept in a test, and the new reader is held against it and against the old reader on random texts. And a result that was itself one text went into the answer whole, where the guards on what leaves read it with patterns that grow with the square; it is now cut at 1,500 characters like a result of fields, where no run without a space and no number in groups is halved, and `…` stands wherever a result is not shown to its end. `results-time.test.ts` and `results-cut.test.ts` hold both.

The price is stated: an honest sentence outside the closed list is refused and has to be said another way. Nine are known and held by a test; three of them were refused before this work package too. The guide names them. The closed list names matters that every trade of serving customers has; words of one trade (a standing order, a medical instruction) are not put into the engine (rule 7), so those sentences stay refused.

## A check that breaks is not a refused credential

An unexpected error while a credential is checked was answered as `unauthenticated` with the reason `credential_unreadable`, and so counted against the address as a failed sign-in. It is now `unavailable` with the reason `check_failed`: nobody is signed in, the caller may come again, the record says that the check failed, and the limit on failed sign-ins is not touched. Nothing a caller sends leads there: a test sends every malformed credential we could think of and each is refused as a credential.

## The console says when an answer came to a sign-in that was no longer open

Signing in, going back and signing in as somebody else ends with an answer to the first sign-in arriving after the second was begun. The server refuses it (`state_mismatch`) and ends the session, as before; the console is now told which of the two it was (`/admin?sign-in=stale`) and says in both languages what happened, that nobody is signed in now, and what to do. Why a sign-in failed otherwise is still told to the log only.

## Consequences

- `security/` is new, beside `frameworks/`: data that checks read.
- A test that a control names cannot be renamed without the model: the check names the control and the test.
- verify has two stages more. On a computer without PostgreSQL the stage of the threat model prints a `SKIP` line for each test of PostgreSQL that a control names; the control still counts as shown there when another of its tests passed, and the workflows run them all.
- `fetch-depth: 0` in the verify job of the workflows: the whole history is fetched for the scan.
