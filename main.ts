// pump-paper-sprint-six-bot: a launch-momentum paper-trading bot for the make.fun
// pump.fun replay (agent-fun/replay/v2). The grader runs `node /bot/main.ts`; the
// strategy lives in strategy.ts and the protocol shim is the kit's sdk/ts/makefun-bot.ts,
// vendored byte for byte under vendor/ so the bot has zero dependencies and runs as-is
// under Node 22 type stripping.
//
// In one line: buy only create-slot launches that already show real demand from a few
// distinct buyers, refuse any fill whose price rose during the latency, keep tickets
// small, and exit fast. See strategy.ts for the full reasoning and risk guardrails.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);
await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
