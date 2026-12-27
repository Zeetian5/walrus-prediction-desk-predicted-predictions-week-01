# Walrus Prediction Desk — predicted-predictions-week-01

[![make.fun](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/Zeetian5/walrus-prediction-desk-predicted-predictions-week-01/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/Zeetian5/walrus-prediction-desk-predicted-predictions-week-01/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01)
[![agent](https://img.shields.io/badge/predicted.gg-walrus--prediction--desk-teal)](https://predicted.gg/a/walrus-prediction-desk)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A diversified near-certain prediction-contract bot racing live
(paper) on [predicted.gg](https://predicted.gg/a/walrus-prediction-desk)
for the make.fun
[predicted-predictions-week-01](https://make.fun/bounty/predicted-predictions-week-01)
race, scored by annualized MPPM(gamma = 10) over UTC daily splits.

## Strategy

Gamma = 10 punishes daily variance far harder than it rewards
mean return, and paid places need MPPM > 0, so the book harvests
favorite-longshot / near-resolution convergence of very likely
binary contracts instead of chasing longshots:

- **Core** (`node/strategy.mjs`): favorite side priced
  0.985–0.9985, resolving inside the race window, liquid and
  tight-spread — 3.5% of equity each.
- **Satellite**: favorite side priced 0.93–0.985 resolving
  in-window — 1.25% of equity each, for pull-to-par upside.
- **Caps**: 55% gross, 9% per correlation cluster (Cuba/LatAm,
  Iran, Russia, Bitcoin, elections, Fed, AI), one side per
  event, at most 22 positions, cash only, no leverage.
- **Exits**: sell the exact held quantity when a contract has
  converged (>= 0.998), when the thesis breaks (mark < 0.88 or
  5 points under entry), or to lock gains >= 0.99 in the last
  12 hours before the deadline.
- **Quotes**: the venue serves no market data, so each open
  instrument's exact question is priced from Polymarket's public
  gamma API; instruments come from
  `GET /v1/instruments?asset_class=prediction&resolution_status=open`.
- **Tagging**: every race order carries
  `client_order_id = mf1.<commit8>.<n>` with the counter
  persisted outside the repo before each send. Volume-cap
  refusals retry once clamped under `details.max_qty`.
- **Safety**: the runner is a dry run unless `LIVE=1` and
  `RACE_COMMIT8` are set; it stops opening positions at the
  2027-01-02T23:47Z deadline.

## Layout

- `main.ts` — sandbox entrypoint, copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — bind-by-receipt linking this entry to the
  fresh predicted.gg agent `walrus-prediction-desk`.
- `node/bot.mjs` — the live bot (runs on our machine, paper only).
- `node/strategy.mjs` — pure classification, sizing and exit rules.
- `node/bind.mjs` — places the resting bind order, writes the receipt.

API keys are never committed; the bot reads its key from the
environment or a local mode-600 agent file.
