# 0091. Tests about time do not depend on the speed of the machine

Status: accepted. Work package 13.

## Context

Some tests failed on a slow machine, or on one that saves its battery, with nothing wrong in the product. A test that is run again until it passes proves little.

## Decision

1. **Wait for the event.** The test of a node that stops with the session in its hands waits until that write is reached. Before, it waited 300 ms.
2. **Compare with a clock that is late together with the product.** A store that closes may work off its queue for a given time. The test begins a timer of the same length just after the store's own, and counts what is still done after it: one call at most. Before, it only had fewer than 1000 calls to show, and none at all on a slow machine.
3. **Bring about first what is not measured.** The PostgreSQL test of a write that waits beside an erasure opens its connection before it begins, and gives a statement two seconds in place of a half.
4. **Count the work and not the time.** Reading a document is measured in processor time of the thread (`packages/knowledge/tests/machine.ts`). When a limit is passed, a fixed piece of work is timed on the spot, and only a machine that is slower at that is given more. The limits themselves are unchanged.

## Consequences

- Each was shown to fail with a broken product: a store that takes twice the time it is given, a runtime that leaves the question open, a reader whose work grows with the square, one that never gives way, and a statement without a limit on its wait for a lock.
- A reader that waited without working would not be seen by the fourth. The readers do nothing but compute.
