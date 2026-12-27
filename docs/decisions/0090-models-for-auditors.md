# 0090. What auditors see of the models

Status: accepted. Work package 13.

## Context

The inventory of models and their reports belong to the platform. An auditor of the platform must see all of it. An auditor of one tenant asks something else: which model answered our customers, and was it examined with what we use? The report holds the findings on every pack, the operator's reasons, and the names of its people.

## Decision

1. **Two views, both only read.** `GET /platform/models/evidence` for `platform.audit.read`, and `GET /models/evidence` for `audit.read` at a tenant's host. The console shows each as tables, in both languages.
2. **The platform's auditor** sees, of every model, who asked for, approved and carried out each stage, and one row for each pack and language: the verdict, how many counted cases were right, and the names of those that failed. The people come from the requests for approval. The signed proof of the same is the platform's ledger.
3. **A tenant's auditor** sees the models that serve everybody or did, and those that were tried on this tenant or asked beside. A model that was only named or examined is left out, and so is a trial whose report shows it never reached this tenant. Where the report no longer tells, the model is listed. Of the reports it sees the last offline one, and only the tenant's own packs.
4. **Not shown to a tenant:** other tenants and packs, the samples (they are sums over all tenants), the reasons people wrote (they can name anybody), and who the operator's people are. It is told that two of them decided.
5. **Three states of a signature.** `valid`; `not_valid`, for a report that was changed, is missing, is signed by a key that is not trusted, or is about another model; `unchecked`, while the keys are away. The content is shown only for `valid`. What somebody wrote into the store would otherwise be read as a finding. The platform's auditor can still open the stored report itself, with its state beside it.
6. **The verdict is that of the pack.** It passes in all its languages or not at all; the numbers say how each language did.
7. **No customer text.** Cases are written for the pack. The tables name them; what the model answered stands only in the platform's report.

## Consequences

- A failed case now names its language in the report, so that it can be shown in the right row. In a report without it, it stands in every row of its pack.
- A model that was taken over when the inventory began and is gone keeps a mark that it did serve.
- Which model answered one message is in the tenant's usage list, not here.
