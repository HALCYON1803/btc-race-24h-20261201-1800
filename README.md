# Dip-180 — a single-shot dip-buy BTC bot

Entry for `btc-race-24h-20261201-1800` ("Race a BTC trading bot live for 24 hours", $100 pool, top 50 paid).
Simulation only: $1,000 of paper money trading CBBTC/USDC on 1-minute on-chain bars. Nothing is traded for real.
This is a reuse of the Dip-180 bot that raced `btc-race-24h-20261130-0200`, rewritten from scratch (restructured, same behaviour) for this competition's dev window.

## The idea

One idea, executed once or twice a day: **buy the first real dip of a recovery and ride it to a fixed take profit.**

- **Entry (flat only):** the close sits at least **60 bps under its prior 15-bar high**, the bar **bounces** (close above the previous bar's close), and **RSI(14) is 20–60**. Buys with **all cash** in one order. No trend gate: on every day observed so far the winning dip sits below its slow EMA, so any EMA gate would have blocked it.
- **Exits (in order):** 480-bar max hold, **+1.80% take profit**, **−3.00% hard stop**, **−2.50% trailing stop** under the peak close since entry. 60-bar cooldown after any exit.
- **No entries in the last 120 bars** of the 1,440-bar window: a dip bought that late is flattened at the window end before it can recover (measured −$8.07 on the 20261130 dev window without it).

## Measured results

### This competition's dev window (20261201) — grade-local with this kit

| Metric | Value |
|---|---|
| Net PnL | **+$17.292846** |
| Trades | 3 |
| Max drawdown | 1.42% |
| 2x fees | +$15.67 |

Dev-gate: **PASS**. The rewrite is behaviour-identical to the original Dip-180 — same entry/exit arithmetic, same parameters — so the grade-local numbers above reproduce the pre-rewrite measurement on this dev window exactly.

### Provenance — the original Dip-180 (fast simulator, exact fill model: 4 bps fee, 2 bps slippage, constant-product impact vs open depth)

| Window | Net PnL | Drawdown | Trades | Reversed | 2x fees |
|---|---|---|---|---|---|
| Dev 20261130 (V-shape 59,200 → 58,476 → 59,291) | **+$16.90** | 1.01% | 1 round trip | −$10.93 | +$15.68 |
| Previous day 20261118 (slow decline) | **+$17.84** | 1.51% | 1 round trip | +$13.02 | +$16.62 |

Dev trade (20261130): buy bar 639 at $58,836.20 → sell bar 1013 at $59,878.40.

Selection: a 4,374-combination grid around this family plus a 2,000-variant random sweep (seed 20261130) on the dev window, every variant also graded on the previous day and on both windows reversed. TP 180 bps is the sweet spot — TP 120 leaves money on the table (worst-day +$11.17), TP 250 misses the old day's recovery (worst-day +$13.80); TP 180 wins on worst-day (+$16.90) and on average (+$17.37). The breakout baseline (v2) loses −$8.50 on the 20261130 dev window and fails the gate; the 4h-race bot A2 makes +$3.02.

## Files

- `main.ts` — the bot (Node 22, TypeScript, standard library only). Deterministic: plain float math on closes seen so far, no wall clock, no randomness.
- `vendor/makefun-bars.ts` — byte-for-byte copy of this kit's `sdk/makefun-bars.ts` shim (sha256 `9677370b…`).

## Run locally

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kitdir> --bot . --driver process
```

Expected output: net PnL +$17.292846, 3 trades, max drawdown ≈ 1.42%. Any deviation means the rewrite changed behaviour — do not submit until it matches.
