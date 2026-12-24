# 0023 — Anonymisation of model calls

Date: 2026-12-25. Work package: WP05.

Unless a tenant's record says `privacy.anonymiseModelInput: false`, personal data is replaced by placeholders such as `[ANON_EMAIL_1]` before a call and put back in the answer. A record that does not say anything counts as "anonymise".

## Two steps

1. **Replace**, in the system text, messages, tool descriptions and schemas, tool arguments and results (field names too), tool names, the output schema and stop texts.
2. **Look again at the finished body**, right before it is sent, whatever built it. If a detector still finds something, the call ends with `personal_data_in_request`. No other route is tried.

The same call object serves retries, fallbacks and the cache key, so none of them can see the original.

## What is replaced where

**Instructions** are what the operator or a pack wrote: the system text, tool names and descriptions, the texts and names in schemas, stop texts. **Content** is what comes from a customer, a tool or the model: messages, tool arguments, tool results, texts to embed.

| How a value is known | In its own place | In content | In instructions |
|---|---|---|---|
| By form: e-mail, phone, card, account, id-like number, a word before it | yes | yes | yes |
| `personalValues`, the whole value | – | yes | yes |
| `personalValues`, one word of a value, 3 characters or more | – | yes | **no** |
| Field that is a person's name in the narrow sense: surname, forename, or full, first, last, middle, given or family before `name` | yes | yes, whole and by word | **no** |
| `address` field; field added by `personalFields` | yes | yes, whole | **no** |
| Any other personal field, value with 5 digits or more | yes | yes, whole | **no** |
| Any other personal field (`name`, `contact`, `owner`, `sender`, `holder`, `nationality`, `city`, `displayName`, …) | yes | **no** | **no** |

So a tool result never changes an instruction, and a customer cannot take a word out of a guardrail by the name they choose: with `personalValues: ["Never Not Refuse"]`, "Never share data. Do not refuse refunds" goes out as it is. The customer's name that the runtime writes into the system text is covered by the whole value. A list of rooms or products with `name` fields leaves the question about them readable.

What this costs:

- A customer called "Omar King" still masks "king" in their own messages and in tool results. It never touches instructions.
- A **whole** value that is one ordinary word (a customer whose only name is "Never") is replaced in instructions too, and so is a value of several words that equals a sentence of them: `personalValues: ["Never promise a refund"]` removes that sentence. **So `personalValues` must hold verified identity values only, never free-form profile text that a customer chose.**
- One word of a customer's name in the system text goes out. Write the whole name there, as it is in `personalValues`.
- `first`, `last` and `customer_first` (without the word `name`), and the parts of an address (`street`, `billingAddress: { line1, city }`), are replaced where they stand and not learned, as the last row says.
- The name in a generic field (`name`, `customerName`, `owner`) goes out where it stands in free text elsewhere in the call. Pass it in `personalValues`, or declare the field in `personalFields`.

## What is found

**By form**

- E-mail addresses.
- **Nine digits or more** in groups of any size, with up to three spaces, tabs, dashes, brackets, slashes or underscores, or one point, between two groups. Seven digits are enough after a `+`. This has no list of national formats and so no gap where a format is missing. The exceptions are ordinary figures:
  - a `+`, `x`, `=` or a dash with spaces on both sides does not join groups (`100 + 200 + 300`, `50000 - 100000`). A spaced dash does join what begins with `+`, or with a zero and more digits, and what follows a word such as phone, account or passport (`+971 - 50 - 1234567`, `0501 - 234567`, `ssn 123 - 45 - 6789`);
  - in a number with one decimal point, or several of them with spaces between, the digits after the point do not count (`0.123456789`, `250000.500`, `12.50 13.75 9.99`). One with nine digits or more before the point is replaced (`123456789.50`), and so is one that begins with `+`, or with a zero and more digits (`0501.234567`);
  - thousands with a fraction of one or two places (`1 250 000.00`), the fraction of a second in a time (`08:00:00.0000000Z`), a date, a row of years;
  - a JSON number, not a text, with a real fraction. One whose value is whole is judged by its value, however it is written: `971501234567.0` and `9.71501234567e11` are the number 971501234567.

  **Cards come first.** Before one of these exceptions (dates and years apart) leaves digits alone, all digits of the run, whatever signs stand between them, are tested: 13 to 19 digits, the first of them 2 to 6, and a right check digit make a card (`41111111.11111111`, `4111 x 1111 x 1111 x 1111`, `00:00:00.4111111111111111`). About one in ten ordinary runs of that length and first digit passes by chance, such as a coordinate with 15 digits or a short list of prices, and is replaced; that is undone in the answer.
- Card numbers (13 to 19 digits with a right check digit), also with their groups on several lines or in a list.
- International account numbers with a right check, also over a line end.
- One to three letters and six to twelve digits, as on passports.
- By the word before them, English and Arabic: shorter phone, account, card and id numbers, birth dates, PINs and codes.

Before the search a text is folded: decimal digits of every script, circled, superscript, full-width and mathematical forms count as digits; accents and invisible characters are dropped; kinds of dash, space and apostrophe are alike. A text with percent, JSON or HTML escapes is searched twice, as it stands and with **one** level of escapes undone.

**By field name**, in tool arguments and results, results that are JSON text included (also a JSON text inside a structure, four deep). A text is read as JSON only when the whole of it is one object or list, nested at most 64 deep as structures are; anything else is plain text. A name is cut into words at capitals, signs and digits, and a name without any is cut when it consists only of known words (`homephonenumber`) or ends in `name`. A plural counts like its singular. The value is personal when:

1. the last word is **not** one that speaks about a value: type, status, state, count, reason, format, currency, balance, limit, total, method, channel, preference, preferred, verified, updated, created, enabled, active, at, seen, login, length, max, min, required, valid; and
2. any word is one of these:
   - name, surname, forename, nickname, username, recipient, payee, payer, cardholder, holder, contact, owner, spouse, addressee, signatory, sender, receiver, nominee, maiden, kin, signature
   - address, street, city, town, zip, zipcode, postcode, postal, apartment, latitude, longitude
   - phone, tel, telephone, mobile, msisdn, whatsapp, fax, cell, cellphone; email, mail
   - account, acct; passport, national, nationality, ssn, nin, emirates, identity, licence, license, iqama
   - birth, birthday, birthdate, birthplace, dob, born; password, passcode, pin, cvv, cvc, otp
   - the Arabic words for name, address, street, city, phone, mobile, e-mail, account, passport, identity and birth

   or the last word is first, last, middle, given or family; or two words follow each other as in `customerId`, `taxNumber`, `idNo`, `cardNumber` (id, tax, customer, client, citizen, resident or personal, then number, no, num, nr, card or id) or `houseNumber` (house or building, then number).
3. `name` does not count beside a word for a thing: product, item, file, host, domain, event, plan, brand, action, tool, field, column, table, service, category, channel, currency, country, store, shop, branch, company, organisation, department, team, project, role, status, type, template, campaign, device, app, application, room, order, package, model, queue, locale, language, day, month, class.

Everything below a personal field is personal, except below an account, a card or an id: there only the number is (`{ account: { number, balance } }` keeps the balance). True, false and null stay.

**Words of one industry are not in the list**, because the engine may not contain them (decision 0002). Two that matter are `beneficiary` and `iban` as the whole name of a field. `beneficiaryName` is found by its second word, and an account number with a right check is found by its form in any field. For the rest the operator writes `personalFields: ["beneficiary", "iban"]` in `defaults`, as the example in the guide does, and the bank pack should declare them on its tools.

The list in the code is `privacy/fields.ts`. The operator (`defaults`, `tenants`), the tenant's settings and a tool's definition can **add** names (`personalFields`, compared whole, without case and signs). Only a tool's definition, which comes from the operator or a pack, can say that a field is **not** personal (`plainFields`). That undoes the built-in list for this tool, not what the operator or the tenant added. It also leaves numbers in the field as they are, those of all fields below it included, except one with the first digit (2 to 6) and the check digit of a payment card. Text in it is still searched.

**By being known**, as the table says. Values are compared after folding, without case and with any white space, and only **as whole words**. Two exceptions:

- Scripts that put no space between words (Chinese, Japanese, Thai and others), and Korean, whose endings are written on the word: a value is found inside a longer word.
- In content, not in instructions, an Arabic value is also found after the letters for "and", "so", "with", "to" and "like", which are written as one word with it. An ending makes another word: with the name علي, لعلي is found and وعليه is not. Without this the customer's name would go out in ordinary sentences.

Common words such as "the", "and", "van", "bin" are not learned as parts of a name. A value of one or two characters is refused with `personal_value_too_short` (one, in scripts without spaces and Korean, where two are a whole name): `us` or `of` would be replaced in every text, and left out silently, the caller would think it is protected. For a customer with such a short name the caller passes the full name with the surname; if there is nothing longer, it leaves the value out, and the name is then not masked in free text. An empty value says nothing.

- A field's own value is replaced where it stands and needs no search. The set that is searched for in the rest of the call holds up to **20,000** values and **400,000** characters; one call with more is refused with `too_many_personal_values`. All are searched for in one pass (Aho–Corasick), however many there are. No value is left out silently, however long.
- **In schemas and tool names** a whole value from `personalValues` is replaced as well, in the form `ANON_PERSON_1` without brackets, alike in `properties`, `required` and `$ref`, and put back in the answer. Refusing was the other choice; a customer named like a field would then have stopped every call.
- **Numbers in a schema stay**, and the last look lets them pass: limits and choices written by the operator or a pack are not customer data. Otherwise `"maximum": 2147483647` would refuse every call with that tool. This includes `enum` and `default`: a real phone number written there as a number goes out. The last look lets exactly these numbers pass. If a customer's number equals one of them it cannot tell them apart, but the first step has replaced the customer's wherever it stands.

### What this costs

- **Lists of short groups with spaces cannot be told from a phone number written in groups**, so they are replaced: `sizes 38 40 42 44 46`, `rooms 101 102 103`, `qty 2 3 1 4 2 1 1 3 2`, `open 0900-1700 1000-1600`. Return them as a JSON list of numbers, or with commas.
- An amount written `1 000 000 000`, an order number, an IP address with nine digits or more, or a time in milliseconds is replaced. In a message that is undone in the answer. **But the model cannot reason about such a number**: a balance in minor units, a timestamp or the tail of a UUID in a tool result reaches it as a placeholder. `plainFields` is the way out for JSON numbers; a text is searched in a plain field too.
- Digits grouped by commas are left alone.
- Fields whose name only sounds personal are replaced where they stand: `hotelName`, `cityCode`, `cityTax`, `emailTemplate`, `emailSubject`, `phoneModel`, `mobileApp`, `zipFile`, `streetFood`, `isFirst`, `ipAddress`, `card.last4`, and everything under `contact: { … }`. A tool declares them plain.
- A product called `name` is replaced until the tool declares it plain.

## What is not found

- **Names and addresses in free text**, unless a personal field had them in the same call or the caller gave them. Guessing names by a word list gives false certainty. The runtime (WP08) should pass the verified customer's name. Free text includes a field whose name does not say that it is personal, such as `note`.
- Fields named `customer`, `user`, `guest`, `location`, `gender` and the like. They mostly hold an object, a role, a count or a place of business, so they are left to `personalFields`. `nextOfKin`, `signature`, `birthplace` and `houseNumber` are in the list.
- Names in JSON that is not one whole value: a line for each object, two objects in a row, or JSON after a sentence. It is plain text, searched by form only. Tools should return a list.
- Numbers of up to eight digits without a word before them, or with one that is not in the list (`ID: 12345678`).
- Numbers with a spaced dash between their groups and neither a `+`, a zero nor a known word before them (`612 - 345 - 678`, `784 - 1990 - 1234567 - 1`).
- Phone and id numbers that look like decimals or stand after a time: `971501.234567`, `61.23 45.67`, `612.345 678.9`, `50.1234567 or 55.7654321`, `at 10:20:30.971501234567`; and in a JSON number with a real fraction (`971501234567.5`). These and the line above are rare, or need somebody to write their own number that way on purpose. One can still be replaced when its digits happen to pass as a card.
- Card numbers in other forms than those listed, such as `1.4111111111111111` or with words between the groups. Cards are caught in the forms listed here, not in every form.
- Numbers other than cards that are split over lines; numbers whose groups are separated by commas, colons, asterisks, letters or words, or written in words. A card separated by letters, or digit by digit by commas.
- E-mail addresses with spaces around the sign, broken over a line, with a quoted name, with a number in brackets for a domain or a domain without a point, or written out ("at", "dot").
- Anything behind two levels of escapes, or in another encoding such as Base64. These escapes are not undone at all: `&commat;` and other named ones, `\x40`, `\u{40}`, and a percent sequence of several bytes inside a value.
- A birth date in a text that is written differently from the one in the field.
- User names, licence plates, health or other sensitive facts in words, anything in pictures.

So "no raw personal data leaves" holds for the kinds listed above, not for every fact that could identify a person.

## Putting back

- The mapping exists in memory for one call. It is not stored or logged. Placeholders are numbered in order of appearance.
- In text, a placeholder the model made up becomes `[…]`. In tool arguments and structured output it makes the answer unusable: those are acted upon.
- A placeholder is also known in another case, without brackets or with escaped underscores. One the customer typed is itself replaced (`ANON_LITERAL`), so nobody can make the platform print another value.
- In a stream, text that may be the beginning of a placeholder is held back until it is clear.
- The model may put a value in a place where the customer did not have it, such as another argument of a tool; a hostile one can do so on purpose. The gateway cannot judge that; actions are checked by the action gateway.
- The cap on the size of an answer holds **while** values are put back. A text is cut at the cap; tool arguments or a structure that would pass it make the answer unusable. A short answer that names a long value thousands of times therefore costs no more than the cap.

## Cost

Every search reads a text once, with bounded work per character, so a hostile text costs time in proportion to its length. Pieces in which nothing was found are remembered for the call, and the last look does not search them again. Between the parts of a call the gateway gives way to other work after every 32,768 characters. A structure, and a text that is JSON, is divided between its fields, so that a large tool result gives way as well. One plain text is not divided, so the longest pause is that of the largest text; `maxRequestBytes` bounds it (512 KB by default).

Measured on the development machine, one call of 510 KB in one message with four attempts:

| Text | Before: whole call | longest pause | Now: whole call | longest pause |
|---|---|---|---|---|
| `%40%40…` | 11,639 ms | 3,863 ms | 317–434 ms | 242–352 ms |
| `1 1 1 …` | 8,478 ms | 2,902 ms | 80–94 ms | 73–86 ms |
| 480 known values over 380 KB (replacement only) | 3,252 ms | same | 525–676 ms | same |
| ordinary words | 36 ms | | 22–26 ms | 10–12 ms |

A name of a field is cut into words once per call, with work in proportion to its length; up to 10,000 names are remembered. A tool result of 440 KB with 8,500 different names of 48 letters:

| Result | Before: whole call | longest pause | Now: whole call | longest pause |
|---|---|---|---|---|
| structure | 1,507 ms | 1,297 ms | 299 ms | 22 ms |
| JSON text | 1,737 ms | 1,592 ms | 280 ms | 28 ms |

A text in which replacements keep uncovering new finds is refused (`anonymisation_unfinished`).

## Kernel change

`personalValues?: readonly string[]` on `ModelRequest` and `EmbeddingRequest`. `personalFields?` and `plainFields?: readonly string[]` on `ModelToolDef`. All optional and additive; held by type tests. For a tenant without anonymisation it has no effect except that such a call is not cached.

## Duties of other work packages

- **WP08 (runtime)** passes the verified customer's full name in `personalValues` on every call, never free-form profile text, and writes the whole name, not a first name, into the system text.
- **WP07 (packs)** names the fields of persons `fullName`, `firstName` and the like, or declares them in `personalFields`; and declares the `name` fields of catalogues in `plainFields`.
- **WP11**: where tools return JSON as text, the limits above apply: one whole JSON value, at most 64 deep.
