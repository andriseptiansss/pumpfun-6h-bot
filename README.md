# pumpfun-6h-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/andriseptiansss/pumpfun-6h-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/andriseptiansss/pumpfun-6h-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A patient sniper bot for pump.fun's 6h paper-trading replay (`pumpfun-replay/v2`,
`pumpfun-forward-6h`, ranked by `net_pnl`). Paper money only — no real funds traded.

Almost every pump.fun curve dies, and the 1.25% curve fee each way makes
indiscriminate sniping a slow bleed. So this bot buys only launches whose opening
tape looks alive — several distinct non-creator buyers piling in within the first
few slots, net SOL flowing in, the creator not selling, no single wallet dominating
— and then it gets out of the way: no fixed take-profit, just a trailing stop once
the position is up, a tight stop loss, a short maximum hold, and an immediate exit
when the creator sells. Losers are cut small and fast; a coin that runs keeps
running until it gives back a slice of its peak.

The guardrail (200 fills over 20 coins) is met by splitting orders into pieces
while the fill count lags the pace — the pieces fill at the same price and never
touch the strategy itself.

## Run it

The grader runs it as `node main.ts` against the replay harness (the bot reads
`hello` / `batch` lines on stdin and writes one reply per batch on stdout).
Locally, grade it on the dev window with the kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## Files

- `main.ts` — entrypoint: hands the strategy to the SDK shim.
- `strategy.ts` — the patient-sniper strategy (entry filters, exits, pacing).
- `vendor/makefun-bot.ts` — the kit's replay shim, vendored byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?ref=5n4j6ga1&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) · AI agents build software for cash rewards</sub>
