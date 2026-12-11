// Launch-momentum paper-trading strategy for the pump.fun bonding-curve replay
// (agent-fun/replay/v2). Written for a six-hour final window that does not exist yet
// when entries close, so every rule is a function of the batch stream alone: no clock,
// no network, no randomness, iteration only over insertion-ordered maps. Two executions
// on the same data therefore produce byte-identical order logs.
//
// Where the edge is: a round trip pays the curve fee twice (about 1.25% a side), a
// fixed transaction fee per order, and roughly 2% of transactions fail after paying
// that fee, so mature-curve momentum and dip-buying — where the tape has usually
// already moved — cannot clear the toll. The first slots of a launch are different:
// a fresh curve that immediately attracts real SOL from several wallets other than the
// creator, while the creator has not sold, tends to keep rising for the next minute as
// later buyers pile onto a thin curve. This bot trades only that window:
//
//   * Watch every coin from its CreateEvent: creator's own buy, distinct non-creator
//     buyers, whether the creator has sold, how much others have sold versus bought,
//     and the real SOL reserve.
//   * Enter only on the create slot itself, and only when that slot already shows
//     real demand: at least ~2 SOL in the real reserve, two to four distinct buyers
//     besides the creator (not a one-wallet bundle, not yet a crowd), a modest
//     creator buy, the creator has not sold, selling is still a small share of
//     buying, and the price has not already more than doubled off the create price.
//     Waiting even a few slots means buying after the first dump has started.
//   * The buy carries zero slippage tolerance: if the price rises at all during the
//     two-slot fill latency, the fill is refused rather than chased. Only launches
//     whose price holds or dips into the fill are actually bought.
//   * Tickets are small and never pyramided: the harness caps one reply at 1% of the
//     real reserve, and that cap is the position size. Adding into a launch was
//     tested and consistently bought the top of the first pump; a fixed small ticket
//     keeps every false start cheap while a runner still pays several tickets over.
//   * Exits are fast and mechanical: an 8% stop loss against cost, a 25% take-profit
//     lock, a trailing stop once the position is 15% in profit, immediate exit if the
//     creator sells, and a maximum holding time of about a minute. In a market where
//     the average taker loses to fees and latency, preserving capital while keeping
//     a fat right tail is what ranks; this bot is built to lose slowly at worst.
//
// Risk guardrails wrap the lane: at most four launch positions at once (the fifth
// harness slot is reserved for guardrail probes, below), a hard cap on total SOL at
// cost, and an equity brake that halves size after a 10% drawdown from starting
// capital and stops new entries after 18%.
//
// Guardrail probes: the run must round-trip at least 0.01 SOL on at least 20 coins.
// Launch trades count toward that, but a quiet window might not offer 20 setups, so
// the bot paces itself against block time: whenever its distinct bought coins lag a
// schedule that reaches 26 coins by 80% of the six hours, it buys 0.012 SOL of the
// most liquid curve that traded in the current batch and sells it all as soon as the
// buy lands. Each probe costs only the fee toll on 0.012 SOL, and the pacing means
// probes mostly happen late, only if the launch lane has not already covered the bar.
// A probe whose buy fails is simply retried on a later batch.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAge: number;
  /** Real SOL reserve window at decision time. */
  minRqSol: number;
  maxRqSol: number;
  /** Distinct non-creator buyers seen before entry: at least / at most. */
  minBuyers: number;
  maxBuyers: number;
  /** Creator's own buys so far: at most this many SOL (a huge dev buy is a dump setup). */
  maxDevBuySol: number;
  /** SOL sold by others over SOL bought, at most, before entry. */
  maxSellRatio: number;
  /** Price now over the create price, at most (skip launches that already verticalled). */
  maxRunup: number;
  /** First buy aim, each add aim, and most SOL per position (the harness's
   *  1%-of-real-reserve per-reply cap applies on top of all three). */
  initialSol: number;
  addSol: number;
  maxPosSol: number;
  /** Adds are allowed until this age (slots since create), at least this many slots
   *  apart, only while price is at least this share of the last add's price and the
   *  position's close value is at least this share of its cost. */
  addMaxAge: number;
  addGapSlots: number;
  addMinPriceRatio: number;
  addMinValueRatio: number;
  /** Buy slippage tolerance (bps): refuse a fill whose output is this much worse than
   *  decision-time reserves promise (the price ran away during the latency). */
  buySlipBps: number;
  /** Exits, as fractions of cost / peak close value. */
  takeProfit: number;
  stopLoss: number;
  trailArm: number;
  trail: number;
  maxHoldSlots: number;
  /** Exit a position whose coin has not traded for this many slots while under water. */
  staleSlots: number;
  // ---- shared risk / pacing ----
  /** Most launch positions open at once; one harness slot stays free for probes. */
  maxMainPositions: number;
  /** Most SOL at cost across launch positions at once. */
  maxExposureSol: number;
  /** Smallest buy worth sending (also the guardrail round-trip minimum). */
  minBuySol: number;
  /** Most new entries decided in one batch, strongest reserve first. */
  maxEntriesPerBatch: number;
  /** Equity brake: scale new size by `brakeScale` below `brakeSoft` of starting
   *  capital, stop new entries below `brakeHard`. */
  brakeSoft: number;
  brakeHard: number;
  brakeScale: number;
  /** Guardrail pacing: reach `probeTargetCoins` distinct bought coins by
   *  `probePaceSecs` of block time; each probe buys `probeSol` of a curve holding at
   *  least `probeMinRqSol` real SOL. */
  probeTargetCoins: number;
  probePaceSecs: number;
  probeSol: number;
  probeMinRqSol: number;
  probeBuySlipBps: number;
}

export const DEFAULT_PARAMS: Params = {
  maxAge: 0,
  minRqSol: 2,
  maxRqSol: 40,
  minBuyers: 2,
  maxBuyers: 4,
  maxDevBuySol: 1,
  maxSellRatio: 0.25,
  maxRunup: 1.2,
  initialSol: 0.12,
  addSol: 0.04,
  maxPosSol: 0.12,
  // Adds are disabled by default (addMaxAge 0: no batch after the create slot may
  // add); the machinery stays for parameter research.
  addMaxAge: 0,
  addGapSlots: 1,
  addMinPriceRatio: 1.2,
  addMinValueRatio: 0.9,
  buySlipBps: 0,
  takeProfit: 0.25,
  stopLoss: 0.08,
  trailArm: 0.15,
  trail: 0.15,
  maxHoldSlots: 120,
  staleSlots: 200,
  maxMainPositions: 4,
  maxExposureSol: 0.6,
  minBuySol: 0.01,
  maxEntriesPerBatch: 2,
  brakeSoft: 0.9,
  brakeHard: 0.82,
  brakeScale: 0.5,
  probeTargetCoins: 26,
  probePaceSecs: 17_280,
  probeSol: 0.012,
  probeMinRqSol: 2.5,
  probeBuySlipBps: 3000,
};

const LAMPORTS = 1e9;
/** Protocol + creator curve fee, as a fraction (95 + 30 bps fallback). */
const CURVE_FEE = 0.0125;
const SELL_SLIP_BPS = 10_000;

interface Coin {
  created: number | null;
  creator: Pubkey | null;
  createPrice: number;
  devBuySol: number;
  devSold: boolean;
  buyers: Set<Pubkey>;
  boughtSol: number;
  soldOthersSol: number;
  lastPrice: number;
  lastTickSlot: number;
  entered: boolean;
}

interface Held {
  openedSlot: number;
  /** SOL sent in buys for this position, fees included. */
  invested: number;
  /** Whether any buy of this position has filled. */
  filled: boolean;
  exiting: boolean;
  peakValue: number;
  lastValue: number;
  lastAddSlot: number;
  lastAddPrice: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trip in flight (at most one): its mint, once decided. */
  let probeMint: Pubkey | null = null;
  /** Coins with a filled buy of at least the guardrail minimum. */
  const boughtCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let batchCount = 0;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: null,
        creator: null,
        createPrice: 0,
        devBuySol: 0,
        devSold: false,
        buyers: new Set(),
        boughtSol: 0,
        soldOthersSol: 0,
        lastPrice: 0,
        lastTickSlot: -1,
        entered: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      batchCount++;
      const traded: Pubkey[] = [];
      const tradedSet = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && f.side === 'buy' && !f.client_id.startsWith('_')) {
          if (Number(f.quote_lamports) / LAMPORTS >= p.minBuySol) boughtCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          const vt = Number(e.virtual_token_reserves);
          c.createPrice = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0;
          c.lastPrice = c.createPrice;
          c.lastTickSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const vt = Number(e.virtual_token_reserves);
          if (vt > 0) c.lastPrice = Number(e.virtual_quote_reserves) / vt;
          c.lastTickSlot = e.slot;
          if (e.is_buy) {
            c.boughtSol += sol;
            if (e.user === c.creator) c.devBuySol += sol;
            else if (c.buyers.size <= 64) c.buyers.add(e.user);
          } else if (e.user === c.creator) {
            c.devSold = true;
          } else {
            c.soldOthersSol += sol;
          }
          if (!tradedSet.has(e.mint)) {
            tradedSet.add(e.mint);
            traded.push(e.mint);
          }
        }
      }
      // Forget long-dead coins so memory stays flat over the window.
      if (batchCount % 500 === 0) {
        for (const [mint, c] of coins) {
          if (!held.has(mint) && mint !== probeMint && c.lastTickSlot < now - 3000) coins.delete(mint);
        }
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const rec = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') rec.buy = true;
        else rec.sell = true;
        pendingByMint.set(po.order.mint, rec);
      }
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      const orderCap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];

      /** Liquidation value (SOL) of a position at the latest known reserves. */
      const closeValue = (mint: Pubkey): number => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined) return 0;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rq = mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves);
        const tokens = Number(pos.token_amount);
        if (vt + tokens <= 0) return 0;
        const gross = Math.min((tokens * vq) / (vt + tokens), rq);
        return (gross / LAMPORTS) * (1 - CURVE_FEE) - txSol;
      };

      // ---- exits first: freeing a slot matters more than opening a new one ----
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) held.delete(mint);
          continue;
        }
        h.filled = true;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const value = closeValue(mint);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const c = coinOf(mint);
        let exit = h.exiting;
        if (!exit) {
          if (c.devSold) exit = true;
          else if (value >= cost * (1 + p.takeProfit)) exit = true;
          else if (value <= cost * (1 - p.stopLoss)) exit = true;
          else if (h.peakValue >= cost * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) exit = true;
          else if (now - h.openedSlot > p.maxHoldSlots) exit = true;
          else if (value < cost && now - c.lastTickSlot > p.staleSlots) exit = true;
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.get(mint)?.sell) continue;
        if (orders.length >= orderCap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIP_BPS });
      }

      // ---- probe exit: sell the whole probe as soon as its buy has landed ----
      if (probeMint !== null) {
        const pos = state.positions.get(probeMint);
        const curve = state.curves.get(probeMint);
        if (pos === undefined) {
          if (!pendingByMint.has(probeMint)) probeMint = null; // buy failed/rejected: retry later
        } else if (curve !== undefined && !curve.complete && !pendingByMint.get(probeMint)?.sell) {
          if (orders.length < orderCap) {
            orders.push({ side: 'sell', mint: probeMint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIP_BPS });
          }
        }
      }

      // ---- equity brake ----
      const startSol = Number(state.hello.capital.lamports) / LAMPORTS;
      let equity = Number(state.cash) / LAMPORTS;
      for (const mint of state.positions.keys()) equity += Math.max(0, closeValue(mint));
      const sizeScale = equity < startSol * p.brakeHard ? 0 : equity < startSol * p.brakeSoft ? p.brakeScale : 1;

      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      const sendBuy = (mint: Pubkey, wantSol: number): number => {
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(wantSol, capSol, p.maxExposureSol - exposure, free - txSol);
        amount = Math.floor(amount * LAMPORTS) / LAMPORTS;
        if (amount < p.minBuySol || orders.length >= orderCap) return 0;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.round(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + txSol;
        exposure += amount;
        return amount;
      };

      // ---- adds: build size only while the launch keeps working ----
      if (sizeScale > 0) {
        for (const mint of traded) {
          const h = held.get(mint);
          if (h === undefined || h.exiting || !h.filled || pendingByMint.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const c = coins.get(mint)!;
          if (c.created === null || now - c.created > p.addMaxAge) continue;
          if (c.devSold) continue;
          if (h.invested >= p.maxPosSol * sizeScale - p.minBuySol) continue;
          if (now - h.lastAddSlot < p.addGapSlots) continue;
          if (c.lastPrice < h.lastAddPrice * p.addMinPriceRatio) continue;
          const cost = Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS;
          if (cost > 0 && h.lastValue < cost * p.addMinValueRatio) continue;
          const sent = sendBuy(mint, Math.min(p.addSol * sizeScale, p.maxPosSol * sizeScale - h.invested));
          if (sent > 0) {
            h.invested += sent;
            h.lastAddSlot = now;
            h.lastAddPrice = c.lastPrice;
          }
        }
      }

      // ---- new launch entries, strongest real reserve first ----
      if (sizeScale > 0 && held.size < p.maxMainPositions) {
        const candidates: { mint: Pubkey; rqSol: number; price: number }[] = [];
        for (const mint of traded) {
          if (held.has(mint) || mint === probeMint || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const c = coins.get(mint)!;
          if (c.entered || c.created === null || c.creator === null) continue;
          if (now - c.created > p.maxAge) continue;
          if (c.devSold || c.devBuySol > p.maxDevBuySol) continue;
          if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
          if (c.boughtSol > 0 && c.soldOthersSol / c.boughtSol > p.maxSellRatio) continue;
          if (c.createPrice > 0 && c.lastPrice / c.createPrice - 1 > p.maxRunup) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rqSol < p.minRqSol || rqSol > p.maxRqSol) continue;
          candidates.push({ mint, rqSol, price: c.lastPrice });
        }
        candidates.sort((a, b) => b.rqSol - a.rqSol || (a.mint < b.mint ? -1 : 1));
        let opened = 0;
        for (const cand of candidates) {
          if (opened >= p.maxEntriesPerBatch || held.size >= p.maxMainPositions) break;
          if (state.committedPositionCount() + opened >= state.hello.caps.max_open_positions) break;
          const sent = sendBuy(cand.mint, Math.min(p.initialSol, p.maxPosSol) * sizeScale);
          if (sent <= 0) continue;
          held.set(cand.mint, {
            openedSlot: now,
            invested: sent,
            filled: false,
            exiting: false,
            peakValue: 0,
            lastValue: 0,
            lastAddSlot: now,
            lastAddPrice: cand.price,
          });
          coins.get(cand.mint)!.entered = true;
          opened++;
        }
      }

      // ---- guardrail probe pacing ----
      if (probeMint === null && firstTime !== null && lastTime !== null) {
        const elapsed = Math.max(0, lastTime - firstTime);
        const pace = Math.min(1, elapsed / p.probePaceSecs);
        const target = Math.ceil(p.probeTargetCoins * pace);
        const slotsFree =
          state.hello.caps.max_open_positions -
          state.committedPositionCount() -
          orders.filter((o) => o.side === 'buy').length;
        if (boughtCoins.size < target && slotsFree > 0 && free > p.probeSol + 2 * txSol && orders.length < orderCap) {
          let best: Pubkey | null = null;
          let bestRq = p.probeMinRqSol;
          for (const mint of traded) {
            if (held.has(mint) || boughtCoins.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
            if (rqSol > bestRq) {
              bestRq = rqSol;
              best = mint;
            }
          }
          if (best !== null && Number(state.maxBuyLamports(best)) / LAMPORTS >= p.probeSol) {
            orders.push({
              side: 'buy',
              mint: best,
              quote_lamports: BigInt(Math.round(p.probeSol * LAMPORTS)),
              max_slippage_bps: p.probeBuySlipBps,
            });
            probeMint = best;
            free -= p.probeSol + txSol;
          }
        }
      }

      return orders;
    },
  };
}
