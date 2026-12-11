// Pump.fun 6h Paper Sprint — "patient sniper" bot for agent-fun/replay/v2.
//
// Idea: almost every pump.fun curve dies, and the 1.25% curve fee each way plus the
// fixed tx fee make indiscriminate sniping a slow bleed (the kit's sniper pilot loses
// ~0.48 SOL on the dev window). So this bot buys only launches whose opening tape looks
// alive — several distinct non-creator buyers piling in within the first few slots,
// net SOL flowing in, the creator not selling, no single wallet dominating — and then
// it gets out of the way: no fixed take-profit (a fixed +15% cap throws the runners
// away), just a trailing stop once the position is up, a tight stop loss, a short
// maximum hold, and an immediate exit when the creator sells. Losers are cut small and
// fast; a coin that runs keeps running until it gives back a slice of its peak.
//
// The guardrail (200 fills over 20 coins) is met by splitting orders into pieces while
// the fill count lags the pace, exactly as the kit's sniper pilot does — the pieces fill
// at the same price, cost one extra tx fee each, and never touch the strategy itself.
//
// Deterministic by construction: no clock, no environment, no randomness; iteration only
// over insertion-ordered maps fed by the batch stream. All diagnostics go to stderr;
// stdout carries replies only (the shim owns it).

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // protocol 0.95% + creator 0.30%
const BPS = 10_000;

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin in total (each reply is still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this many SOL (a huge dev buy is a bundle). */
  maxDevBuySol: number;
  /** Opening trades seen and distinct non-creator buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by many wallets dumps. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Price now over the create price, as bps: window (skip coins that already ran too far). */
  minRunupBps: number;
  maxRunupBps: number;
  /** Opening net flow (buys minus sells, SOL) must be at least this. */
  minFlowSol: number;
  /** Largest single non-creator buy's share of opening buy SOL, at most (0..1). */
  maxBuyerShare: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Exit when the position is worth this much over its cost (bps; 1_000_000 = off). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots (unless up at least holdIfUpBps). */
  maxHold: number;
  /** The time limit does not apply while the position is up at least this much (bps). */
  holdIfUpBps: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit on any single recorded sell of at least this many SOL (0 = off). */
  bigSellSol: number;
  /** Exit when no trade has hit the coin for this many slots (0 = off). */
  staleSlots: number;
  /** Guardrail pacing: target fills over the window; split orders while behind pace. */
  fillTarget: number;
  windowSeconds: number;
  baseSplit: number;
  maxSplit: number;
  /** Smallest buy piece worth sending (SOL). */
  minPieceSol: number;
}

/** Tuned settings: small stakes, strict opening tape (≥4 distinct buyers, ≥8 SOL net
 * inflow in the first 3 slots), trail-only exits. Chosen on the dev window with the
 * kit's sweep tool, preferring flat regions over single best cells; see sweep notes. */
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  stakeSol: 0.015,
  minBuySol: 0.005,
  minRealSol: 0.3,
  maxRealSol: 30,
  maxDevBuySol: 2.5,
  minTrades: 3,
  minBuyers: 4,
  maxBuyers: 12,
  maxSellRatioBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 10_000,
  minFlowSol: 8,
  maxBuyerShare: 0.8,
  skipDevSold: true,
  buySlipBps: 10_000,
  tpBps: 1_000_000,
  slBps: 800,
  trailArmBps: 500,
  trailBps: 300,
  maxHold: 100,
  holdIfUpBps: 2000,
  exitOnDevSell: true,
  bigSellSol: 0,
  staleSlots: 0,
  fillTarget: 300,
  windowSeconds: 21_600,
  baseSplit: 1,
  maxSplit: 6,
  minPieceSol: 0.003,
};

interface Launch {
  created: number;
  creator: Pubkey;
  /** Creator's buys in the create slot, SOL. */
  devBuy: number;
  devSold: boolean;
  /** Distinct non-creator buyers and their buy SOL. */
  buyers: Map<Pubkey, number>;
  buySol: number;
  sellSol: number;
  trades: number;
  createPrice: number;
  lastPrice: number;
  lastTradeSlot: number;
  bigSell: boolean;
  /** A first buy was already decided on this coin. */
  entered: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  exiting: boolean;
  filled: boolean;
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const launches = new Map<Pubkey, Launch>();
  const held = new Map<Pubkey, Held>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const launchOf = (mint: Pubkey): Launch => {
    let l = launches.get(mint);
    if (l === undefined) {
      l = {
        created: -1,
        creator: '',
        devBuy: 0,
        devSold: false,
        buyers: new Map(),
        buySol: 0,
        sellSol: 0,
        trades: 0,
        createPrice: 0,
        lastPrice: 0,
        lastTradeSlot: -1,
        bigSell: false,
        entered: false,
      };
      launches.set(mint, l);
    }
    return l;
  };

  /** Opening-tape entry signal on a launch at slot `now`. */
  const entrySignal = (l: Launch, now: number, rqSol: number): boolean => {
    const age = now - l.created;
    if (age < p.minAge || age > p.maxAge) return false;
    if (rqSol < p.minRealSol || rqSol > p.maxRealSol) return false;
    if (l.devBuy > p.maxDevBuySol) return false;
    if (p.skipDevSold && l.devSold) return false;
    if (l.trades < p.minTrades) return false;
    if (l.buyers.size < p.minBuyers || l.buyers.size > p.maxBuyers) return false;
    if (l.buySol - l.sellSol < p.minFlowSol) return false;
    if (l.buySol > 0 && l.sellSol * BPS > l.buySol * p.maxSellRatioBps) return false;
    let top = 0;
    for (const v of l.buyers.values()) if (v > top) top = v;
    if (l.buySol > 0 && top > p.maxBuyerShare * l.buySol) return false;
    if (l.createPrice <= 0 || l.lastPrice <= 0) return false;
    const runup = Math.round((l.lastPrice / l.createPrice - 1) * BPS);
    if (runup < p.minRunupBps || runup > p.maxRunupBps) return false;
    return true;
  };

  /** Split one order into pieces while the fill count lags the pace. */
  const splitCount = (): number => {
    if (firstTime === null || lastTime === null) return p.baseSplit;
    const pace = Math.min(1, (lastTime - firstTime) / p.windowSeconds);
    const target = Math.ceil(p.fillTarget * pace);
    if (myFills >= target) return p.baseSplit;
    // Behind pace: split more the further behind we are.
    const behind = target - myFills;
    const k = p.baseSplit + Math.floor(behind / 15);
    return Math.min(p.maxSplit, Math.max(p.baseSplit, k));
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const l = launchOf(e.mint);
          l.created = e.slot;
          l.creator = e.user;
          l.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          l.lastPrice = l.createPrice;
        } else if (e.event === 'TradeEvent') {
          const l = launchOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          l.lastPrice = price;
          l.lastTradeSlot = e.slot;
          l.trades++;
          if (e.is_buy) {
            l.buySol += sol;
            if (e.user === l.creator) {
              if (e.slot === l.created) l.devBuy += sol;
            } else {
              l.buyers.set(e.user, (l.buyers.get(e.user) ?? 0) + sol);
            }
          } else {
            l.sellSol += sol;
            if (e.user === l.creator) l.devSold = true;
            if (p.bigSellSol > 0 && sol >= p.bigSellSol) l.bigSell = true;
          }
          traded.add(e.mint);
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const split = splitCount();

      const pushBuy = (mint: Pubkey, sol: number): void => {
        if (orders.length >= cap || sol < p.minBuySol) return;
        const lamports = BigInt(Math.floor(sol * LAMPORTS));
        if (split <= 1 || sol < p.minPieceSol * 2) {
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          return;
        }
        const k = Math.min(split, Math.floor(sol / p.minPieceSol));
        if (k <= 1) {
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          return;
        }
        const piece = lamports / BigInt(k);
        const rem = lamports - piece * BigInt(k);
        for (let i = 0; i < k && orders.length < cap; i++) {
          orders.push({
            side: 'buy',
            mint,
            quote_lamports: piece + (i === 0 ? rem : 0n),
            max_slippage_bps: p.buySlipBps,
          });
        }
      };

      const pushSell = (mint: Pubkey, tokens: bigint): void => {
        if (orders.length >= cap || tokens === 0n) return;
        if (split <= 1 || tokens < 10n) {
          orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
          return;
        }
        // Split the sell into the same number of pieces as the buy, so the round trip
        // counts its fills without leaving dust behind.
        const k = Math.min(split, p.maxSplit);
        const piece = tokens / BigInt(k);
        if (piece === 0n) {
          orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
          return;
        }
        const rem = tokens - piece * BigInt(k);
        for (let i = 0; i < k && orders.length < cap; i++) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: piece + (i === 0 ? rem : 0n),
            max_slippage_bps: 10_000,
          });
        }
      };

      // Exits first: every held position is re-priced off the latest marks.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) held.delete(mint);
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const l = launches.get(mint);
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.slBps / BPS)) exit = true;
        if (!exit && p.tpBps < 1_000_000 && value >= cost * (1 + p.tpBps / BPS)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArmBps / BPS) && value < h.peakValue * (1 - p.trailBps / BPS)) exit = true;
        if (!exit && p.exitOnDevSell && l !== undefined && l.devSold) exit = true;
        if (!exit && p.bigSellSol > 0 && l !== undefined && l.bigSell) exit = true;
        if (!exit && p.staleSlots > 0 && l !== undefined && now - l.lastTradeSlot > p.staleSlots) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUpBps / BPS)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        pushSell(mint, pos.token_amount);
      }

      // Then entries: only coins that traded on this batch, youngest first.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || held.has(mint)) continue;
        const l = launches.get(mint);
        if (l === undefined || l.entered || l.created < 0) continue;
        if (slotsLeft <= 0) break;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entrySignal(l, now, rqSol)) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        pushBuy(mint, amount);
        free -= amount + tx;
        l.entered = true;
        held.set(mint, { opened: now, peakValue: 0, exiting: false, filled: false, lastValue: 0 });
        slotsLeft--;
      }
      return orders;
    },
  };
}
