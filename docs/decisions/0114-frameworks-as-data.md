# 0114 — Laws and standards as data beside the platform

Date: 2026-12-29. Work package: WP15, part C. How to use it: the guide [Evidence](../guides/evidence.md).

**Decision.** `frameworks/controls.json` lists what the platform does, each with the files that show it and the types of ledger records that show it at work. One file for each law or standard lists its clauses. Eight are there: ISO/IEC 42001, NIST AI RMF 1.0, the EU AI Act, the GDPR, the data protection law of the UAE, the rules of its central bank, SOC 2 and ISO/IEC 27001 Annex A.

**Every row says four things.**
- *Whose it is* (`fit`): the platform contributes, it is a gap of the platform, it is for the customer, or it does not apply. One row can say more than one. "The platform contributes" never means that the clause is met.
- *What contributes*. A row that says the platform contributes names with what, and one that names something says that it contributes. The loader refuses anything else.
- *How far the clause was confirmed* (`mark`): `confirmed` was read in the publisher's own text, `secondary` is known only from others, `not_confirmed` from neither. The mark is about the number and the subject of the clause, not about whether it is met.
- *From where*, with the day the source was opened.

**A control says what it does not do** (`limits`): what it cannot find, what a setting of the tenant or the operator switches off, and what somebody has to set up first. The console shows it at every clause that rests on the control, and a pack has it beside the clause. A title alone promised too much: "personal data is replaced" is true of numbers and not of a name in a sentence. A control without limits is one for which none was found, not one that has none.

**Gaps are counted wherever a framework is listed**, and in a pack of evidence they are listed once more by themselves. A test fails if the tables have none: a table without a gap was written to please.

**Why data, and at the top of the repository.** A clause changes without the code. The words of industries are not allowed in the engine (decision [0002](0002-banned-words.md)), and the names of these rules hold some. An operator can replace the directory (`FRAMEWORKS_DIR`). Without it the server starts, says so in its log, and makes no pack of evidence. A table that is damaged or contradicts itself stops the start: showing an auditor half a table is worse than showing none.

**What was read, and what was not.**

| Text | What was done |
| --- | --- |
| NIST AI RMF 1.0 | All 72 numbers were looked up in the publisher's PDF |
| EU AI Act, GDPR | From the published texts. EUR-Lex did not serve a program when it was looked at again, so the dates of the amendment of 2026 were compared with a law firm's summary only |
| Central bank of the UAE | The numbers of the two regulations were looked up in its own PDFs. The standards and the guidance on AI were not served to a program: `secondary` |
| Data protection law of the UAE | The official portal refused automated access: `secondary`. Whether its executive regulations were issued is not known |
| ISO/IEC 42001 and 27001 | The texts have to be bought and were not read: every row is `secondary` |
| SOC 2 | From third parties: `secondary` |

**Limits.** The table is a start, written by somebody who is not a lawyer. It is no legal advice and no audit. A test proves that the files a control names exist and that the types of records are in the source. It does not prove that they show what the title says: a person has to read them.
