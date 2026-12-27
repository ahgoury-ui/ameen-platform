# 0092. A pack says what its amounts are counted in

Status: accepted. Work package 13.

## Context

An amount in another currency than the one that was asked for is another amount, so the runtime took a figure with a currency beside it only where the pattern of a hint named that currency. "500 AED" as an answer to "How much, in AED?" was therefore not understood, and has never been, and an amount a model had rightly read from "transfer 500 AED" was lost.

## Decision

1. **The pack says it.** `currency` in `pack.json` holds the code, and the words and signs customers write for it. The engine has a list of words that name some currency, and does not know which of them is meant by an action.
2. **The own currency may stand on either side of an amount**, in an answer, in a first message, and beside a figure a model gave. Nothing else about reading a figure changes: a minus, a magnitude or a part of a longer figure is still not taken.
3. **Another currency is never taken for it.** The customer is told the code the amount has to be in and is asked again. Nothing is converted. Where one word names two currencies, the pack lists the full name of the other one under `others`: a bare "dirham" is the pack's own, "درهم مغربي" is not.
4. **A form the pack's pattern does not know** ("1,500.50 AED", "٥٠٠ درهم") is found by the currency beside it, where the pack looks for exactly one amount in a text and exactly one figure in the text has a currency.

## Consequences

- An action a tenant added runs on its own system, and the pack does not speak for it. Its amounts are taken as bare figures, as before.
- The engine only recognises other currencies by its list. One that is not in it, written after a figure in a longer message, is not noticed. As an answer it is not taken, whatever it is.
- The bank pack was signed again.
