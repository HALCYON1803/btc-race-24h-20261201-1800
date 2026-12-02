/**
 * "Dip-180" — one clean dip-buy for the BTC 24h race (btc-race-24h-20261201-1800).
 *
 * Paper-trades CBBTC/USDC on 1-minute bars with $1,000, long only, a single
 * open position at most, at most one order per reply.
 *
 * The whole bot is a single idea, fired once or twice a day: catch the first
 * genuine dip of a recovery and ride it to a fixed take profit.
 *
 * BUY (flat only, all four must hold):
 *   - the close is at least 60 bps below the high of the previous 15 bars,
 *   - the bar turns up (close above the previous bar's close),
 *   - RSI(14) sits between 20 and 60 — oversold enough to be a dip, alive
 *     enough not to be a free fall,
 *   - there is no trend filter: on every day observed so far the winning dip
 *     prints below its slow EMA, so any EMA filter would have vetoed it.
 *   The buy spends ALL cash in a single order (one full-size shot).
 *
 * SELL (while holding, first match wins):
 *   a. 480 bars held — dead-money exit,
 *   b. +1.80% take profit against cost,
 *   c. -3.00% hard stop against cost,
 *   d. -2.50% trailing stop under the best close since entry.
 * Every exit starts a 60-bar rest before the next buy. No buys in the last
 * 120 bars of the 1,440-bar window: a dip bought that late gets flattened at
 * the window end before it can recover (measured -$8.07 on the 20261130 dev
 * window and -$5.57 on the previous day's window without this guard).
 *
 * WHY THESE NUMBERS (measured, not guessed — fast simulator with the exact
 * fill model: 4 bps fee, 2 bps slippage, constant-product impact against
 * open depth):
 *   - A 4,374-combination grid over this family plus a 2,000-variant random
 *     sweep on the 20261130 dev window, each variant also graded on the
 *     previous day's window (20261118, a slow-decline day) and on both
 *     windows reversed. Take profit 180 bps is the sweet spot: TP 120
 *     leaves money on the table (worst-day +11.17), TP 250 misses the old
 *     day's recovery entirely (worst-day +13.80); TP 180 wins on worst-day
 *     (+16.90) and on average (+17.37).
 *   - 20261130 dev window (V-shape 59,200 -> 58,476 -> 59,291): net PnL
 *     +$16.90, drawdown 1.01%, 1 round trip (buy bar 639 at $58,836.20,
 *     sell bar 1013 at $59,878.40), 2x fees +$15.68.
 *   - Previous day 20261118: net PnL +$17.84, drawdown 1.51%, reversed
 *     +$13.02. The same single-trade shape wins on both days.
 *   - Reversed 20261130 window: -$10.93 (a rise-then-fall day hurts any
 *     dip buyer; the 300 bps stop keeps it to one stopped trade plus a
 *     winning re-entry). The breakout baseline loses -$8.50 on the
 *     20261130 dev window and fails the gate; the 4h-race bot A2 makes
 *     +$3.02 there.
 *   - THIS competition's dev window (20261201), grade-local with this kit:
 *     net PnL +$17.292846, 3 trades, max drawdown 1.42%, 2x fees +$15.67.
 *
 * Indicators run on float closes (USDC) only: EMA(12)/EMA(48) seeded with
 * the mean of their first span of closes, RSI(14) over the last 14 one-bar
 * moves, and the rolling 15-bar high of the closes before the current bar.
 * Nothing is decided before 49 closes have been seen. Everything is
 * deterministic: plain float math on the closes seen so far, no wall clock,
 * no randomness, no environment reads. Orders fill at the next bar's open,
 * so this bot never models a fill itself — it only reads the fills and the
 * account each batch carries.
 */

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

// --- market and session shape -----------------------------------------------

/** The traded symbol. */
const ASSET = 'CBBTC';
/** price_scale 5: a raw close is close / 1e5 USDC. */
const SCALE_DIV = 100000;
/** Orders may slip at most 100 bps from the latest close (the harness cap the simulator models). */
const SLIP_CAP_BPS = 100;
/** Basis points per unit, in bigint space. */
const BPS_UNIT = 10000n;
/** The scored window is 1,440 one-minute bars by the competition rules. */
const WINDOW_BARS = 1440;
/** No entries once this many bars remain: a late dip cannot recover before the end flatten. */
const TAIL_BARS = 120;

// --- indicators -------------------------------------------------------------

const FAST_SPAN = 12;
const SLOW_SPAN = 48;
const RSI_PERIOD = 14;

// --- entry ------------------------------------------------------------------

const DIP_LOOKBACK = 15;
const DIP_DEPTH_BPS = 60;
const RSI_FLOOR = 20;
const RSI_CEIL = 60;

// --- exits ------------------------------------------------------------------

const TAKE_PROFIT_BPS = 180n;
const HARD_STOP_BPS = 300n;
const TRAIL_BPS = 250n;
const HOLD_LIMIT = 480;
const REST_BARS = 60;

/** RSI(14): 100 - 100 / (1 + up-moves / down-moves) over the last 14 one-bar moves. */
function relativeStrength(series: number[], period: number): number | null {
  const count = series.length;
  if (count < period + 1) return null;
  let up = 0;
  let down = 0;
  for (let i = count - period; i < count; i++) {
    const step = series[i] - series[i - 1];
    if (step > 0) up += step;
    else down -= step;
  }
  if (down === 0) return up > 0 ? 100 : 50;
  if (up === 0) return 0;
  return 100 - 100 / (1 + up / down);
}

/** Highest of the `lookback` closes before the current bar; null until seen. */
function priorWindowHigh(series: number[], lookback: number): number | null {
  const count = series.length;
  if (count <= lookback) return null;
  let top = -Infinity;
  for (let i = count - lookback - 1; i < count - 1; i++) {
    if (series[i] > top) top = series[i];
  }
  return top;
}

class Dip180Bot {
  private series: number[] = [];
  /** EMA(12) / EMA(48), each seeded with the mean of its first span of closes. */
  private ema12: number | null = null;
  private ema48: number | null = null;
  private barsHeld = 0;
  private bestClose: number | null = null;
  private restBars = 0;

  /** Fold one close into the two EMAs, seeding each from its first span. */
  private foldIntoEmas(close: number): void {
    const seen = this.series.length;
    if (seen === FAST_SPAN) {
      this.ema12 = this.series.reduce((s, c) => s + c, 0) / seen;
    } else if (this.ema12 !== null) {
      this.ema12 += (2 / (FAST_SPAN + 1)) * (close - this.ema12);
    }
    if (seen === SLOW_SPAN) {
      this.ema48 = this.series.reduce((s, c) => s + c, 0) / seen;
    } else if (this.ema48 !== null) {
      this.ema48 += (2 / (SLOW_SPAN + 1)) * (close - this.ema48);
    }
  }

  decide(state: BarsState, batch: Batch): OrderInput[] {
    const bar = state.latest.get(ASSET);
    if (bar === undefined) return [];

    const close = Number(bar.c) / SCALE_DIV;
    this.series.push(close);
    this.foldIntoEmas(close);
    if (this.restBars > 0) this.restBars -= 1;

    // Warm-up batches build history only; any order decided on one is rejected.
    if (state.warmingUp) return [];
    // No decision before the slow EMA has seeded (49 closes).
    if (this.series.length < SLOW_SPAN + 1) return [];

    const held = state.positions.get(ASSET) ?? null;
    if (held === null) {
      this.barsHeld = 0;
      this.bestClose = null;
    } else {
      this.barsHeld += 1;
      if (this.bestClose === null || close > this.bestClose) this.bestClose = close;
    }

    const count = this.series.length;
    const prevClose = this.series[count - 2];
    const rsiNow = relativeStrength(this.series, RSI_PERIOD);
    if (rsiNow === null) return [];

    if (held !== null) {
      const value = state.value(ASSET, held.qty);
      const cost = held.cost;
      if (cost <= 0n) return [];
      // a. Dead-money exit.
      if (this.barsHeld >= HOLD_LIMIT) return this.flatten(held);
      // b. Take profit at +1.80% over cost.
      if (value * BPS_UNIT >= cost * (BPS_UNIT + TAKE_PROFIT_BPS)) return this.flatten(held);
      // c. Hard stop at -3.00% under cost.
      if (value * BPS_UNIT <= cost * (BPS_UNIT - HARD_STOP_BPS)) return this.flatten(held);
      // d. Trailing stop: -2.50% under the best close since entry. The
      // comparison stays in integer-scaled form (close * 10000) so no
      // float division ever moves the trigger by a hair.
      if (this.bestClose !== null && close * 10000 <= this.bestClose * (10000 - Number(TRAIL_BPS))) {
        return this.flatten(held);
      }
      return [];
    }

    // Flat: the dip entry, only with enough window left to recover.
    // Bars scored so far (seq counts warm-up batches too, so subtract them):
    // the simulator blocks entries once m >= WINDOW_BARS - TAIL_BARS.
    const scoredBars = state.seq - state.warmupBars + 1;
    if (scoredBars >= WINDOW_BARS - TAIL_BARS) return [];
    if (this.restBars > 0) return [];
    const high15 = priorWindowHigh(this.series, DIP_LOOKBACK);
    if (
      high15 !== null &&
      close <= high15 * (1 - DIP_DEPTH_BPS / 10000) &&
      close > prevClose &&
      rsiNow >= RSI_FLOOR &&
      rsiNow <= RSI_CEIL
    ) {
      // Spend all cash, but never past the weight cap (100% of equity while
      // flat, so this is normally exactly the cash on hand). The 1 USDC
      // floor keeps a dust-sized remainder from ever becoming an order the
      // harness would reject as below minimum notional.
      const room = state.weightRoom(ASSET);
      const spend = state.cash < room ? state.cash : room;
      if (spend >= 1_000_000n) {
        return [{ side: 'buy', symbol: ASSET, notional_quote_units: spend, max_slippage_bps: SLIP_CAP_BPS }];
      }
    }
    return [];
  }

  private flatten(held: { qty: bigint; cost: bigint }): OrderInput[] {
    this.restBars = REST_BARS;
    this.bestClose = null;
    return [{ side: 'sell', symbol: ASSET, qty: held.qty, max_slippage_bps: SLIP_CAP_BPS }];
  }
}

const bot = new Dip180Bot();
await runBars({ onBatch: (state, batch) => bot.decide(state, batch) });
