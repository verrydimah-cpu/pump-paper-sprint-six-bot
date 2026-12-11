# pump-paper-sprint-six-bot

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/verrydimah-cpu/pump-paper-sprint-six-bot/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/verrydimah-cpu/pump-paper-sprint-six-bot/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A paper-trading bot for the make.fun bounty "Pump.fun Paper Sprint: Free Entry, Six
Hours, Top 10 Paid": it trades pump.fun bonding curves on a forward replay of six
hours of Solana chain data that does not exist yet when entries close, ranked on net
PnL in SOL. Entry point is `main.ts` (Node 22, zero dependencies, TypeScript run
as-is); the strategy is in `strategy.ts` and the protocol shim is the kit's SDK
vendored byte for byte in `vendor/makefun-bot.ts`.

## Strategy

A round trip pays the curve fee twice (about 1.25% a side), a fixed transaction fee
per order, and roughly 2% of transactions fail after paying that fee — so on mature
curves, where the tape has usually already moved, momentum chasing and dip-buying
cannot clear the toll. The one window with a structural edge is the launch itself.
This bot trades only that window, and only its first slot:

- **Create-slot entries only.** A coin is bought only on the batch that carries its
  CreateEvent, and only if that slot already shows real demand: at least ~2 SOL in
  the real reserve, two to four distinct buyers besides the creator (not a
  one-wallet bundle, not yet a crowd), a modest creator buy (≤ 1 SOL), the creator
  has not sold, selling is still a small share of buying, and the price has not
  already more than doubled off the create price. Waiting even a few slots means
  buying after the first dump has started.
- **Zero slippage tolerance.** If the price rises at all during the two-slot fill
  latency, the fill is refused rather than chased; only launches whose price holds
  or dips into the fill are actually bought.
- **Small fixed tickets, no pyramiding.** The harness caps one reply at 1% of the
  real reserve, and that cap is the position size (aim 0.12 SOL). Adding into a
  launch consistently bought the top of the first pump in local replay tests, so
  positions are never added to: every false start stays cheap, while a runner still
  pays several tickets over.
- **Fast mechanical exits.** 8% stop loss against cost, 25% take-profit lock, a
  trailing stop armed at +15% (15% below the peak close value), immediate exit if
  the creator sells, and a maximum holding time of 120 slots (about a minute).

## Risk guardrails

- At most four launch positions open at once; the fifth harness slot is reserved for
  guardrail probes (below). Total SOL at cost is capped at 0.6 SOL of the 10 SOL
  starting capital, so maximum drawdown stays in low single digits.
- An equity brake halves new ticket size below 90% of starting capital and stops
  new entries below 82%.
- The run must round-trip at least 0.01 SOL on at least 20 coins. Launch trades
  count toward that; if distinct bought coins lag a block-time schedule that reaches
  26 coins by 80% of the six hours, the bot buys 0.012 SOL of the most liquid curve
  that traded in the current batch and sells it all as soon as the buy lands. Each
  probe costs only the fee toll on 0.012 SOL, and a failed probe buy is retried on
  a later batch.
- Fully deterministic: no clock, no network, no randomness — every decision is a
  function of the batch stream, so two executions produce byte-identical order logs.

## Run

```sh
node main.ts   # speaks agent-fun/replay/v2 on stdin/stdout
```
