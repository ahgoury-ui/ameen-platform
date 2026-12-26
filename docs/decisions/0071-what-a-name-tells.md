# 0071 — What a name tells an import

Date: 2026-12-26. Work package: WP11. Belongs to [0068](0068-what-an-import-proposes.md).

**Context.** All an import knows of a field is its name, its type and where it stands. A list of dangerous names is never complete: `cif`, `onBehalfOf`, `customerid` and `/customers/{id}` all name a customer.

**Decision: the short list is that of the harmless names, not of the dangerous ones.**

- **Who the customer is** is read from the whole name, cut into words also where it is written in one piece, and from where it stands: the objects around it, the part of the path before it, and the name of the operation. Such an input is the verified customer or is left out. Nobody can ask for it in a chat.
- **An identifier that is asked for** (a number of an account, a reference, a code) could belong to somebody else. It can be asked for, because an order number is one too, but it is suspected by default and the second person is told: which inputs a customer may fill with anything, and whether the customer goes along from the sign-in. Whether the system compares the two, we cannot know; the summary says so.
- **What lets somebody in** (passwords, PINs in every form, one-time codes and seeds, recovery phrases, session ids, bearer tokens) is neither asked for nor shown, whatever a person chooses. A name that only tells something about one, such as `passwordChangedAt`, is not one.
- **The type does not take the suspicion away.** A `number` may be somebody's account as a text may. Choices do, but only while they are offered as choices; where the words of a document cannot be offered, the customer writes the value freely, and it is suspected.
- **Others a system names** (payer, debtor, insured, creditor, recipient and the like) are persons: which of them is the customer, the word does not tell.
- **Answers.** Everything is called personal except a closed list (status, quantity, currency and the like). Numbers of accounts, cards, documents and telephones are proposed masked. Codes, links and tokens are left out, unless a person takes them in.
- **Words of an industry are in its pack**, as `fieldWords` in `pack.json`: how it calls its customers and their numbers. The engine has only general ones.
- The screen says that names alone decided, and shows type and description beside each field.

**Consequences.** Too much is suspected, and somebody has to look at it. A name in another language is not understood; it is then personal and suspected, not harmless. `status: "Sara is ill"` is still not found out.
