// Clean Ledger v1 — Clean Pump.fun 6H Paper Trading Benchmark (Dec 24).
// Finisher revision: vendor shim added, entry logic unchanged.
//
// This is the "clean benchmark" variant, deliberately unlike a momentum
// sniper: the ranking metric is net PnL, but the way to survive a frozen
// 6-hour replay with a positive score is to lose slowly and rarely.
// So: conservative sizing (0.04–0.08 SOL on 10 SOL paper capital),
// a tight -6% hard stop, quick banking at +16%, full exit at +26%,
// a trailing exit once a position has proven +15%, short time stops,
// and a circuit breaker that halves stakes after repeated stop-outs.
// Entries only on established, deep curves with broad, orderly buying
// and price sitting a modest 4–18% under its observed peak — no first
// vertical candle, no whale-led tape, no distribution backdrop.
//
// Guardrail awareness: ranking requires round trips of at least
// 0.01 SOL on at least 20 coins with max drawdown <= 50%. A pace
// check therefore relaxes entry gates (never the stop) into small
// 0.02 SOL "completion" trades whenever completed round trips fall
// behind the schedule the 6-hour window implies.
//
// Deterministic: no randomness, no wall clock; candidates are sorted
// by score with mint address as the tie-break, so two executions of
// the same replay produce byte-identical action logs.
// Paper money only; no real funds, wallets, or keys are ever touched.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;
// 6 hours at ~400ms slots is ~54,000 slots. Stop opening new risk
// well before the bell and flatten everything near the end so no
// position is left marked on a stale curve.
const ENTRY_CUTOFF = 49_500;
const FLATTEN_AT = 51_800;
const TARGET_ROUND_TRIPS = 24; // guardrail is 20; keep a margin

type Print = { slot: number; buy: bigint; sell: bigint; user: string };

const tapes = new Map<string, Print[]>();
const bornAt = new Map<string, number>();
const openedAt = new Map<string, number>();
const openedCost = new Map<string, bigint>();
const lastExitAt = new Map<string, number>();
const peakPrice = new Map<string, bigint>();
const peakRatio = new Map<string, bigint>();
const banked = new Set<string>();
const completed = new Set<string>();
let originSlot = -1;
let stopOuts = 0;

function priceOf(curve: {
  virtual_quote_reserves: bigint;
  virtual_token_reserves: bigint;
}): bigint {
  if (curve.virtual_token_reserves === 0n) return 0n;
  return (curve.virtual_quote_reserves * 1_000_000_000n)
    / curve.virtual_token_reserves;
}

// Buy/sell flow over the last `span` slots, with breadth and the
// largest single buy, so whale-led tapes can be rejected.
function flow(mint: string, now: number, span: number) {
  let buy = 0n;
  let sell = 0n;
  let buys = 0;
  let biggest = 0n;
  const users = new Set<string>();
  for (const p of tapes.get(mint) ?? []) {
    if (now - p.slot > span) continue;
    if (p.buy > 0n) {
      buy += p.buy;
      buys++;
      users.add(p.user);
      if (p.buy > biggest) biggest = p.buy;
    } else {
      sell += p.sell;
    }
  }
  return { buy, sell, net: buy - sell, buys, users: users.size, biggest };
}

await runBot({
  onBatch(state, batch) {
    if (originSlot < 0) originSlot = batch.slot;
    const elapsed = batch.slot - originSlot;

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') bornAt.set(event.mint, event.slot);
      if (event.event === 'TradeEvent') {
        const tape = tapes.get(event.mint) ?? [];
        tape.push({
          slot: event.slot,
          buy: event.is_buy ? BigInt(event.quote_amount) : 0n,
          sell: event.is_buy ? 0n : BigInt(event.quote_amount),
          user: event.user,
        });
        while (tape.length && batch.slot - tape[0].slot > 400) tape.shift();
        tapes.set(event.mint, tape);
      }
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled' && fill.side === 'sell') {
        completed.add(fill.mint);
        lastExitAt.set(fill.mint, batch.slot);
      }
    }
    for (const [mint, curve] of state.curves) {
      const price = priceOf(curve);
      if (price > (peakPrice.get(mint) ?? 0n)) peakPrice.set(mint, price);
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const fee = state.txFeeLamports();

    // --- Exits first: capital preservation outranks new entries. ---
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || pos.cost_lamports === 0n
        || curve.virtual_token_reserves === 0n) continue;
      const value = (pos.token_amount * curve.virtual_quote_reserves)
        / curve.virtual_token_reserves;
      const ratio = (value * 10000n) / pos.cost_lamports; // 10000 = breakeven
      if (ratio > (peakRatio.get(mint) ?? 0n)) peakRatio.set(mint, ratio);
      const peak = peakRatio.get(mint) ?? 0n;
      const age = batch.slot - (openedAt.get(mint) ?? batch.slot);
      const recent = flow(mint, batch.slot, 40);

      let sellBps = 0n;
      let stopped = false;
      if (elapsed > FLATTEN_AT) sellBps = 10000n;
      else if (ratio >= 12600n) sellBps = 10000n; // +26%: clean win, leave
      else if (!banked.has(mint) && ratio >= 11600n) {
        sellBps = 5000n; // +16%: bank half, let the rest ride risk-free-ish
        banked.add(mint);
      } else if (ratio <= 9400n) { sellBps = 10000n; stopped = true; } // -6% hard stop
      else if (peak >= 11500n && ratio * 100n <= peak * 93n) sellBps = 10000n; // trail 7%
      else if (age > 600) sellBps = 10000n; // time stop: clean = no marathons
      else if (age > 240 && ratio < 10200n && recent.net <= 0n) sellBps = 10000n; // stale
      else if (recent.net < -(SOL * 3n) / 10n && ratio < 10800n) sellBps = 10000n; // dump

      if (sellBps > 0n) {
        const amount = sellBps >= 10000n
          ? pos.token_amount
          : (pos.token_amount * sellBps) / 10000n;
        if (amount > 0n) {
          orders.push({
            side: 'sell', mint, token_amount: amount, max_slippage_bps: 10000,
          });
          if (stopped && sellBps >= 10000n) stopOuts++;
        }
      }
    }

    // --- Entries. Self-limit to 3 concurrent positions (cap is 5):
    // fewer, cleaner bets keep drawdown and hourly variance low. ---
    let free = state.freeCashLamports();
    let slots = Math.min(
      3,
      state.hello.caps.max_open_positions - state.committedPositionCount(),
    );
    // Pace: round trips we should already have by this point to clear
    // the 20-coin guardrail with margin before the entry cutoff.
    const paceDue = Math.floor((elapsed / ENTRY_CUTOFF) * TARGET_ROUND_TRIPS);
    const behindPace = completed.size + state.positions.size < paceDue;

    if (elapsed <= ENTRY_CUTOFF && slots > 0) {
      const candidates: { mint: string; score: bigint; stake: bigint }[] = [];
      for (const [mint, curve] of state.curves) {
        if (curve.complete || state.positions.has(mint)) continue;
        const created = bornAt.get(mint) ?? curve.created_slot;
        if (created === null || created === undefined) continue;
        const age = batch.slot - created;
        // Established enough to have a tape, young enough to still move.
        if (age < 600 || age > 30000) continue;
        if (batch.slot - (lastExitAt.get(mint) ?? -100000) < 1200) continue;
        // Deep enough to exit cleanly, not already near graduation size.
        if (curve.real_quote_reserves < 20n * SOL) continue;
        if (curve.real_quote_reserves > 85n * SOL) continue;

        // Orderly pullback only: 4–18% under the observed peak. At the
        // peak is chasing; deeper is a falling knife, not "clean".
        const price = priceOf(curve);
        const peak = peakPrice.get(mint) ?? 0n;
        if (peak === 0n || price === 0n || price > peak) continue;
        const underBps = ((peak - price) * 10000n) / peak;
        if (underBps < 400n || underBps > 1800n) continue;

        const wind = flow(mint, batch.slot, 60);
        const backdrop = flow(mint, batch.slot, 300);
        // Broad, buyer-controlled, moderate flow. Too little is noise;
        // too much in 60 slots is the vertical candle we refuse to chase.
        if (wind.net < (SOL * 3n) / 10n) continue; // >= 0.3 SOL net
        if (wind.net > (SOL * 5n) / 2n) continue; // <= 2.5 SOL net
        if (wind.buys < 8 || wind.users < 6) continue;
        if (wind.biggest * 10n > wind.buy * 3n) continue; // whale <= 30%
        if (wind.buy < (wind.sell * 11n) / 5n) continue; // buys >= 2.2x sells
        if (backdrop.net <= 0n) continue; // no distribution backdrop
        if (backdrop.sell > backdrop.buy) continue;

        // Conservative stake ladder; circuit breaker halves size after
        // 5 stop-outs and completion trades stay at 0.02 SOL.
        let stake = (SOL * 4n) / 100n; // 0.04
        if (wind.net >= (SOL * 3n) / 2n && wind.users >= 10) {
          stake = (SOL * 8n) / 100n; // 0.08, the clean ceiling
        } else if (wind.net >= (SOL * 3n) / 4n) {
          stake = (SOL * 6n) / 100n; // 0.06
        }
        if (stopOuts >= 5) stake /= 2n;
        const maxBuy = state.maxBuyLamports(mint);
        if (stake > maxBuy) stake = maxBuy;
        if (stake < SOL / 50n) continue; // never below 0.02 (guardrail 0.01)
        candidates.push({
          mint,
          score: wind.net + BigInt(wind.users) * 1_000_000n
            - underBps * 10_000n,
          stake,
        });
      }
      candidates.sort((a, b) => (a.score < b.score ? 1
        : a.score > b.score ? -1
        : a.mint < b.mint ? -1 : 1));

      for (const c of candidates) {
        if (orders.length >= cap || slots <= 0) break;
        // Keep at least 8.5 SOL of the 10 in cash at all times: the
        // drawdown budget is spent on quality, not exposure.
        if (state.cash < (SOL * 17n) / 2n && c.stake > SOL / 25n) {
          c.stake = SOL / 25n; // 0.04
        }
        if (free < c.stake + fee) continue;
        orders.push({
          side: 'buy', mint: c.mint,
          quote_lamports: c.stake, max_slippage_bps: 1200,
        });
        openedAt.set(c.mint, batch.slot);
        openedCost.set(c.mint, c.stake);
        peakRatio.delete(c.mint);
        banked.delete(c.mint);
        free -= c.stake + fee;
        slots--;
      }
    }

    // --- Completion trades: only when behind pace, small 0.02 SOL
    // buys on the deepest not-yet-completed curves with any positive
    // recent flow. Same tight exits apply; this protects the
    // 20-coin guardrail without loosening risk rules. ---
    if (behindPace && elapsed > 6000 && elapsed <= ENTRY_CUTOFF
      && orders.length < cap && slots > 0) {
      const ranked: { mint: string; reserves: bigint }[] = [];
      for (const [mint, curve] of state.curves) {
        if (curve.complete || state.positions.has(mint)
          || completed.has(mint)) continue;
        if (curve.real_quote_reserves < 15n * SOL) continue;
        if (state.maxBuyLamports(mint) < SOL / 50n) continue;
        if (flow(mint, batch.slot, 120).net <= 0n) continue;
        ranked.push({ mint, reserves: curve.real_quote_reserves });
      }
      ranked.sort((a, b) => (a.reserves < b.reserves ? 1
        : a.reserves > b.reserves ? -1
        : a.mint < b.mint ? -1 : 1));
      for (const r of ranked) {
        if (orders.length >= cap || slots <= 0) break;
        const stake = SOL / 50n; // 0.02
        if (free < stake + fee) break;
        orders.push({
          side: 'buy', mint: r.mint,
          quote_lamports: stake, max_slippage_bps: 5000,
        });
        openedAt.set(r.mint, batch.slot);
        openedCost.set(r.mint, stake);
        peakRatio.delete(r.mint);
        banked.delete(r.mint);
        free -= stake + fee;
        slots--;
        // One completion trade per batch is enough to catch pace.
        break;
      }
    }

    return orders;
  },
});
