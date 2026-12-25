# Bank pack

For a retail bank with Islamic finance: accounts, cards, payments, finance, service, zakat and general questions. Demo tenant: `demo-bank`. Every name, product, figure and text in it is invented.

- What is said about Sharia is demonstration content. Nobody has reviewed it and it is no ruling. A tenant replaces `data/sharia-guidance.json` with texts its own Sharia board approved, in a pack of its own.
- `hooks/` works out what data cannot: instalments, affordability, zakat estimates, referrals and suggestions. It reads `data/` and nothing else.
- Suggestions are off: a rule in `rules.json` denies them until the tenant takes it out.

The format is described in `docs/guides/packs.md`. After a change, sign the pack again: `npm run packs:sign`.
