// Pump.fun 6h Paper Sprint — entrypoint for agent-fun/replay/v2.
//
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK
// shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte under vendor/.
//
// The bot talks to the harness over stdin/stdout: the shim reads one `hello` line, then
// one `batch` line per slot (each batch carries that slot's events, marks and fills),
// calls the strategy's onBatch, and writes exactly one reply per batch with the orders
// decided on that slot. See strategy.ts for the trading idea.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
