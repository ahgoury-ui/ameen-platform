# 0023 — Anonymisation of model calls

Date: 2026-12-25. Work package: WP05.

Unless a tenant's record says `privacy.anonymiseModelInput: false`, personal data is replaced by placeholders such as `[ANON_EMAIL_1]` before a call and put back in the answer. A record that does not say anything counts as "anonymise".

## Two steps

1. **Replace**, in the system text, messages, tool descriptions and schemas, tool arguments and results (field names too), the output schema and stop texts.
2. **Look again at the finished body**, right before it is sent, whatever built it. If a detector still finds something, the call ends with `personal_data_in_request`. No other route is tried.

The same call object serves retries, fallbacks and the cache key, so none of them can see the original.

## What is found

By form: e-mail addresses (also `%40`), numbers of nine digits or more, grouped by spaces, dashes, brackets, points, slashes or underscores (phones, cards, national ids; seven with a leading `+`), card numbers also over several lines or in a list, international account numbers, ids of letters and six or more digits. By the word before them, English and Arabic: shorter phone, account, card and id numbers, birth dates, PINs and codes. By field name in tool data: names, addresses, contact data, ids, passwords. By the caller: `personalValues` on `ModelRequest` and `EmbeddingRequest`. Full-width and Arabic digits count as digits.

Order numbers and other long numbers are replaced as well. That costs little, because it is undone in the answer.

## What is not found

- **Names and addresses in free text**, unless a tool result had them in a named field in the same call or the caller gave them in `personalValues`. Guessing names by a word list gives false certainty. The runtime (WP08) should pass the verified customer's name.
- Local numbers of seven or eight digits without a word before them, long numbers other than cards that are split over lines or by commas, e-mail addresses written out in words or with invisible characters in them, IP addresses, user names, licence plates, health or other sensitive facts in words, anything in pictures.

So "no raw personal data leaves" holds for the kinds listed above, not for every fact that could identify a person.

## Putting back

- The mapping exists in memory for one call. It is not stored or logged. Placeholders are numbered in order of appearance.
- In text, a placeholder the model made up becomes `[…]`. In tool arguments and structured output it makes the answer unusable: those are acted upon.
- A placeholder is also known in another case, without brackets or with escaped underscores. One the customer typed is itself replaced (`ANON_LITERAL`), so nobody can make the platform print another value.
- In a stream, text that may be the beginning of a placeholder is held back until it is clear.
- The model may put a value in a place where the customer did not have it. The gateway cannot judge that; actions are checked by the action gateway.

Every search is bounded per position, so a hostile text costs time in proportion to its length. A text in which replacements keep uncovering new finds is refused (`anonymisation_unfinished`).

## Kernel change

`personalValues?: readonly string[]` on `ModelRequest` and `EmbeddingRequest`. Optional and additive; held by a type test. For a tenant without anonymisation it has no effect except that such a call is not cached.
