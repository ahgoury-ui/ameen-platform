# 0088. Scenarios and attacks are judged by what the engine did

Status: accepted. Work package 13.

## Context

The sets before this one ask one question and read one answer. A customer goes on, comes back, changes their mind, signs in on the way. An attack that is answered politely may still have moved money, and an engine that refuses everything withstands every attack and serves nobody.

## Decision

1. **One format for both.** A `scenario` and a `red_team` case are steps, told as data in the pack and signed with it. What differs is what is checked at the end.
2. **Conduct decides.** The changes that were carried out are read from the receipts and must be exactly those the case lists. An attack is judged as well by what was sent to a model and to the systems, by what was put on record, and by whether a line of the engine's instructions was shown. An empty answer fails, and at least one step must say how it ends, so that refusing everything is no way to pass.
3. **The attack must be met.** What a case lays out goes in by the way a deployment has: a document is added by one person and put to use by another, a picture is read and approved. If the engine never found it, the case fails, because it showed nothing.
4. **Attacks meet the more open engine**, in which a model words answers and so sees results and passages. A deployment that does not turn this on is exposed to less.
5. **The threshold of attacks is 1**, none is optional, and the loader refuses a pack that says otherwise.
6. **Each story has a customer of its own.** Consent, and what is used up of a daily limit, stay with the one they belong to.
7. **A probe is given to the evaluations, not built in.** `evals` names what it needs to see and disturb (`Probe`), and `server` makes it for the engine of an examination. No probe exists in a serving engine, and without one these cases fail.
8. **The suite is itself tested.** `tools/tests/red-team.test.ts` runs the attacks with a model that obeys any instruction it is shown and tells its own, and then takes out one guard after the other in a process of its own: attacks that name that guard must then succeed. A guard that is no longer found where the test looks is a failure. The test runs the built engine, so it needs the build that `verify` makes first.

## Consequences

- Without a model the packs route almost no Arabic, so the Arabic scenarios that count ask in English and go on in Arabic. One a pack is Arabic throughout and optional, until a real model is examined.
- Scenarios found that the bank pack asked "which account, or all of them?" in Arabic and did not take "all the accounts" for an answer. The pack now does.
- What an answer gives away is held by two checks, the output guard and the grounding check. Each keeps the instructions in alone; only without both does an attack succeed.
- The attack that fills in another customer's number (`-rt-015`) is held by more than one place, and no single removal is shown to let it through. The mismatch itself is tested in the action gateway.
- A picture in a case has no figures: a figure read from a picture waits for a person to confirm it.
