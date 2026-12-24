# Clean Pump.fun 6H Paper Trading Benchmark (Dec 24)

[![make.fun](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![rank](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/rizalarkana77/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![reward](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/rizalarkana77/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)

Clean Ledger v1, a make.fun paper-trading strategy for the
[Clean Pump.fun 6H Paper Trading Benchmark](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280).

This is the clean-benchmark variant, built for a smooth equity curve
rather than a lottery ticket. It only buys established, deep
bonding curves (20–85 SOL real reserves) sitting an orderly 4–18%
under their observed peak, with broad buyer-controlled flow from at
least six distinct wallets, no whale above 30% of recent buys, and
no distribution backdrop. Sizing is conservative — 0.04 to 0.08 SOL
per trade on 10 SOL of paper capital, at most three positions at
once, and at least 8.5 SOL kept in cash. Exits are mechanical and
tight: bank half at +16%, take profit at +26%, hard stop at -6%,
trailing exit after +15%, short time and stale stops, and a circuit
breaker that halves stakes after five stop-outs. A pace check adds
small 0.02 SOL completion trades only if round trips fall behind
the schedule needed for the 20-coin guardrail.

The bot is deterministic — no randomness, no wall clock, mint
address as the sort tie-break — so the harness's two executions
produce identical action logs. Runs on Node 22 through the
`pumpfun-replay` harness. Paper money only; no real funds, wallets,
or keys are ever touched.
