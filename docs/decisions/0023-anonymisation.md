# 0023 — Anonymisation of model calls

Date: 2026-12-25. Work package: WP05.

Unless a tenant's record says `privacy.anonymiseModelInput: false`, personal data is replaced by placeholders such as `[ANON_EMAIL_1]` before a call and put back in the answer. A record that does not say anything counts as "anonymise".

## Two steps

1. **Replace**, in the system text, messages, tool descriptions and schemas, tool arguments and results (field names too), tool names, the output schema and stop texts.
2. **Look again at the finished body**, right before it is sent, whatever built it. If a detector still finds something, the call ends with `personal_data_in_request`. No other route is tried.

The same call object serves retries, fallbacks and the cache key, so none of them can see the original.

## What is found

**By form**

- E-mail addresses.
- **Nine digits or more** in groups of any size, with up to three spaces, tabs, dashes, brackets, slashes, underscores or plus signs, or one point, between two groups. Seven digits are enough after a `+`. This has no list of national formats and so no gap where a format is missing.
- Card numbers (13 to 19 digits with a right check digit), also with their groups on several lines or in a list.
- International account numbers with a right check, also over a line end.
- One to three letters and six to twelve digits, as on passports.
- By the word before them, English and Arabic: shorter phone, account, card and id numbers, birth dates, PINs and codes.

Before the search a text is folded: decimal digits of every script, circled, superscript, full-width and mathematical forms count as digits; accents and invisible characters are dropped; kinds of dash, space and apostrophe are alike. A text with percent, JSON or HTML escapes is searched twice, as it stands and with **one** level of escapes undone.

**By field name**, in tool arguments and results, results that are JSON text included (also a JSON text inside a structure, four deep). A name is cut into words at capitals, signs and digits, and a name without any is cut when it consists only of known words (`homephonenumber`) or ends in `name`. A plural counts like its singular. The value is personal when:

1. the last word is **not** one that speaks about a value: type, status, state, count, reason, format, currency, balance, limit, total, method, channel, preference, preferred, verified, updated, created, enabled, active, at, seen, login, length, max, min, required, valid; and
2. any word is one of these:
   - name, surname, forename, nickname, username, recipient, payee, payer, cardholder, holder, contact, owner, spouse, addressee, signatory, sender, receiver, nominee, maiden
   - address, street, city, town, zip, zipcode, postcode, postal, apartment, latitude, longitude
   - phone, tel, telephone, mobile, msisdn, whatsapp, fax, cell, cellphone; email, mail
   - account, acct; passport, national, nationality, ssn, nin, emirates, identity, licence, license, iqama
   - birth, birthday, birthdate, dob, born; password, passcode, pin, cvv, cvc, otp
   - the Arabic words for name, address, street, city, phone, mobile, e-mail, account, passport, identity and birth

   or the last word is first, last, middle, given or family; or two words follow each other as in `customerId`, `taxNumber`, `idNo`, `cardNumber` (id, tax, customer, client, citizen, resident or personal, then number, no, num, nr, card or id).
3. `name` does not count beside a word for a thing: product, item, file, host, domain, event, plan, brand, action, tool, field, column, table, service, category, channel, currency, country, store, shop, branch, company, organisation, department, team, project, role, status, type, template, campaign, device, app, application, room, order, package, model, queue, locale, language, day, month, class.

Everything below a personal field is personal, except below an account, a card or an id: there only the number is (`{ account: { number, balance } }` keeps the balance). True, false and null stay.

**Words of one industry are not in the list**, because the engine may not contain them (decision 0002). Two that matter are `beneficiary` and `iban` as the whole name of a field. `beneficiaryName` is found by its second word, and an account number with a right check is found by its form in any field. For the rest the operator writes `personalFields: ["beneficiary", "iban"]` in `defaults`, as the example in the guide does, and the bank pack should declare them on its tools.

The list in the code is `privacy/fields.ts`. The operator (`defaults`, `tenants`), the tenant's settings and a tool's definition can **add** names (`personalFields`, compared whole, without case and signs). Only a tool's definition, which comes from the operator or a pack, can say that a field is **not** personal (`plainFields`). That undoes the built-in list for this tool, not what the operator or the tenant added. It also leaves numbers in the field as they are; text in it is still searched.

**By being known:** `personalValues` of the request, and the value of every personal field in the call. They are replaced everywhere in the call, compared after folding, without case and with any white space; in Latin letters only as whole words. Each part of a name of three letters or more counts too, except common words such as "the", "and", "van", "bin".

- A field's own value is replaced where it stands and needs no search. The set that is searched for in the rest of the call holds up to **20,000** values and **400,000** characters; one call with more is refused with `too_many_personal_values`. All are searched for in one pass (Aho–Corasick), however many there are. No value is left out silently, however long.
- **In schemas and tool names** a known value is replaced as well, in the form `ANON_PERSON_1` without brackets, alike in `properties`, `required` and `$ref`, and put back in the answer. Refusing was the other choice; a customer named like a field would then have stopped every call.
- **Numbers in a schema stay**, and the last look lets them pass: limits and choices written by the operator or a pack are not customer data. Otherwise `"maximum": 2147483647` would refuse every call with that tool.

### What this costs

- An amount written `1 000 000 000`, an order number, a coordinate with many places, an IP address or a time in milliseconds is replaced. In a message that is undone in the answer. **But the model cannot reason about such a number**: a balance in minor units, a timestamp or the tail of a UUID in a tool result reaches it as a placeholder. `plainFields` is the way out.
- Left alone: a date by itself, a row of years, an amount with one or two places after a point and fewer than nine digits before it, digits grouped by commas.
- A city or a nationality in a customer's record is replaced in the whole call, also where the customer asks about a branch in that city.
- A product called `name` is replaced until the tool declares it plain.

## What is not found

- **Names and addresses in free text**, unless a personal field had them in the same call or the caller gave them. Guessing names by a word list gives false certainty. The runtime (WP08) should pass the verified customer's name. Free text includes a field whose name does not say that it is personal, such as `customer: "…"` or `note`.
- Numbers of up to eight digits without a word before them, or with one that is not in the list (`ID: 12345678`).
- Numbers other than cards that are split over lines; numbers whose groups are separated by commas, colons, asterisks, letters or words, or written in words. A card separated by letters, or digit by digit by commas.
- E-mail addresses with spaces around the sign, broken over a line, with a quoted name, with a number in brackets for a domain or a domain without a point, or written out ("at", "dot").
- Anything behind two levels of escapes, or in another encoding such as Base64.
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

Every search reads a text once, with bounded work per character, so a hostile text costs time in proportion to its length. Pieces in which nothing was found are remembered for the call, and the last look does not search them again. Between the parts of a call the gateway gives way to other work after every 32,768 characters. One text is not divided, so the longest pause is that of the largest text; `maxRequestBytes` bounds it (512 KB by default).

Measured on the development machine, one call of 510 KB in one message with four attempts:

| Text | Before: whole call | longest pause | Now: whole call | longest pause |
|---|---|---|---|---|
| `%40%40…` | 11,639 ms | 3,863 ms | 317–364 ms | 243–284 ms |
| `1 1 1 …` | 8,478 ms | 2,902 ms | 80–84 ms | 73–76 ms |
| 480 known values over 380 KB (replacement only) | 3,252 ms | same | 525 ms | same |
| ordinary words | 36 ms | | 22–26 ms | 10–12 ms |

A text in which replacements keep uncovering new finds is refused (`anonymisation_unfinished`).

## Kernel change

`personalValues?: readonly string[]` on `ModelRequest` and `EmbeddingRequest`. `personalFields?` and `plainFields?: readonly string[]` on `ModelToolDef`. All optional and additive; held by type tests. For a tenant without anonymisation it has no effect except that such a call is not cached.
