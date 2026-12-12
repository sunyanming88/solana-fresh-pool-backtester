// backtest-core.mjs — shared backtest math for the Solana Fresh-Pool Backtester.
// Used by scripts/backtest.mjs (Node) AND inlined verbatim into template.html
// (scripts/build.mjs strips the `export` keywords), so the dashboard's live
// numbers are computed by exactly the same code as the precomputed grid.
// No imports, no I/O: pure functions over a pool "path".
//
// A path: { closes:[price...], vols:[usd volume...], ts:[candle ts ms...],
//   t0: first candle ts (ms), discIdx: index of first candle at/after discovery,
//   reserve: USD at discovery, reserveExit: USD at round 2 (or null),
//   fdv: USD at discovery, dex, dead: bool }
// Candles are 1-minute closes, but ONLY for minutes with trades (CoinGecko's
// OHLCV is trade-based): the median pool in this dataset has 2 candles spanning
// 2 minutes. So candle index is NOT minutes — exits are found by TIMESTAMP:
// the first candle at/after entryTs + holdMin, else the last candle. A trade
// whose exit candle is the entry candle ("no exit observed") is marked at its
// entry price (it loses only slippage + fees) and COUNTED, never hidden.
//
// Trade model (stated next to every result on the dashboard):
//   - Trade size S in USD. Swap fee 0.3% per side + $0.20 network/priority for the round trip.
//   - Slippage via constant-product math: buying S into a pool with reserve R moves the
//     effective entry price to P * (1 + S/R); selling V moves the exit price to P * R/(R+V).
//     R at entry is the pool's reserve at discovery; R at exit is the round-2 reserve when
//     known, else the entry reserve. This is an approximation — real reserves move
//     candle to candle — and it is the conservative direction for tiny pools.
//   - Stops are checked on candle closes only (no intra-candle data).
//   - A dead pool (no OHLCV, <2 candles, or last close <= 0) is a total loss: -100%.
//     Dead pools are INCLUDED in every rule's numbers — no survivorship bias.

export const FEE_RATE = 0.003; // 0.3% swap fee per side
export const NETWORK_FEE_USD = 0.2; // $0.10 per trade x 2
export const LP_FEE_RATE = 0.0025; // 0.25% of volume goes to LPs (Raydium/PumpSwap-style)

export function filterPass(path, filter) {
  if (filter === "any") return true;
  if (filter === "r1k") return path.reserve != null && path.reserve >= 1000;
  if (filter === "r5k") return path.reserve != null && path.reserve >= 5000;
  if (filter === "fdv50k") return path.fdv != null && path.fdv <= 50000;
  if (filter === "fdv100k") return path.fdv != null && path.fdv <= 100000;
  return true;
}

// Simulate one trade. Returns { skipped, dead, retPct, netUsd, exitIdx, reason,
//   exitElapsedMin, noExit }.
export function simulateTrade(path, o) {
  // o: { size, entry:'launch'|'discovery', filter, holdMin (0 = to last candle), stop (0|25|50) }
  if (!filterPass(path, o.filter)) return { skipped: true };
  if (path.dead || !path.closes || path.closes.length < 2) {
    return { skipped: false, dead: true, retPct: -100, netUsd: -o.size, exitIdx: -1, reason: "dead", exitElapsedMin: 0, noExit: false };
  }
  const last = path.closes.length - 1;
  const entryIdx = o.entry === "launch" ? 0 : Math.min(path.discIdx ?? last, last);
  const p0 = path.closes[entryIdx];
  if (!(p0 > 0)) return { skipped: false, dead: true, retPct: -100, netUsd: -o.size, exitIdx: -1, reason: "dead", exitElapsedMin: 0, noExit: false };
  const entryTs = path.ts[entryIdx];
  // Exit by TIMESTAMP: first candle at/after entry + hold, else the last candle.
  let exitIdx = last;
  let reason = o.holdMin > 0 ? "last" : "last";
  if (o.holdMin > 0) {
    const targetTs = entryTs + o.holdMin * 60000;
    for (let i = entryIdx + 1; i <= last; i++) {
      if (path.ts[i] >= targetTs) { exitIdx = i; reason = "hold"; break; }
    }
  }
  if (o.stop > 0) {
    const stopPrice = p0 * (1 - o.stop / 100);
    for (let i = entryIdx + 1; i <= exitIdx; i++) {
      if (path.closes[i] <= stopPrice) { exitIdx = i; reason = "stop"; break; }
    }
  }
  const noExit = exitIdx === entryIdx;
  const exitElapsedMin = Math.round(((path.ts[exitIdx] - entryTs) / 60000) * 10) / 10;
  const p1 = path.closes[exitIdx];
  const R = path.reserve != null && path.reserve > 0 ? path.reserve : 1000;
  const Rexit = path.reserveExit != null && path.reserveExit > 0 ? path.reserveExit : R;
  // Buy: effective entry price with constant-product impact.
  const tokens = o.size / (p0 * (1 + o.size / R));
  // Sell: proceeds with constant-product impact on the way out.
  const v = tokens * p1;
  const proceeds = v * (Rexit / (Rexit + v));
  const netUsd = proceeds * (1 - FEE_RATE) - o.size * (1 + FEE_RATE) - NETWORK_FEE_USD;
  return {
    skipped: false, dead: false,
    retPct: (netUsd / o.size) * 100, netUsd,
    exitIdx, reason, exitElapsedMin, noExit,
  };
}

// Aggregate one rule over many paths. Returns the cell the grid/table shows.
export function aggregatePaths(paths, o) {
  const rets = [], elapsed = [];
  let deadN = 0, skippedN = 0, noExitN = 0, wins = 0, sumNet = 0;
  for (const p of paths) {
    const r = simulateTrade(p, o);
    if (r.skipped) { skippedN++; continue; }
    if (r.dead) deadN++;
    if (r.noExit) noExitN++;
    rets.push(r.retPct);
    elapsed.push(r.exitElapsedMin ?? 0);
    sumNet += r.netUsd;
    if (r.retPct > 0) wins++;
  }
  const n = rets.length;
  const sorted = [...rets].sort((a, b) => a - b);
  const med = n ? (n % 2 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2) : null;
  const medElapsed = n ? [...elapsed].sort((a, b) => a - b)[Math.floor(n / 2)] : null;
  return {
    n, skipped: skippedN, dead: deadN,
    deadPct: n ? Math.round((deadN / n) * 1000) / 10 : null,
    noExit: noExitN,
    noExitPct: n ? Math.round((noExitN / n) * 1000) / 10 : null,
    medianExitElapsedMin: medElapsed,
    evPer100: n ? Math.round(((sumNet / n) * (100 / o.size)) * 100) / 100 : null,
    winPct: n ? Math.round((wins / n) * 1000) / 10 : null,
    medianRetPct: med == null ? null : Math.round(med * 10) / 10,
    meanRetPct: n ? Math.round((rets.reduce((a, b) => a + b, 0) / n) * 10) / 10 : null,
    worstRetPct: n ? Math.round(sorted[0] * 10) / 10 : null,
    bestRetPct: n ? Math.round(sorted[n - 1] * 10) / 10 : null,
  };
}

// LP simulation: provide `size` USD of liquidity at discovery, hold `holdMin` minutes.
// Fee income = share of pool volume over the window x LP_FEE_RATE, share = size / (reserve + size)
// (the post-deposit share, capped at 100%). Impermanent loss from the price ratio (CPMM formula). pump.fun bonding-curve pools
// are NOT CPMM pools and must be excluded by the caller (dex === 'pump-fun').
export function simulateLP(path, o) {
  // o: { size, holdMin (0 = to last candle) }
  if (!filterPass(path, o.filter || "any")) return { skipped: true };
  if (path.dead || !path.closes || path.closes.length < 2) {
    return { skipped: false, dead: true, retPct: -100, netUsd: -o.size, feeUsd: 0, ilPct: -100 };
  }
  const last = path.closes.length - 1;
  const entryIdx = Math.min(path.discIdx ?? last, last);
  const p0 = path.closes[entryIdx];
  if (!(p0 > 0)) return { skipped: false, dead: true, retPct: -100, netUsd: -o.size, feeUsd: 0, ilPct: -100, noExit: false, exitElapsedMin: 0 };
  const entryTs = path.ts[entryIdx];
  let exitIdx = last;
  if (o.holdMin > 0) {
    const targetTs = entryTs + o.holdMin * 60000;
    for (let i = entryIdx + 1; i <= last; i++) {
      if (path.ts[i] >= targetTs) { exitIdx = i; break; }
    }
  }
  const noExit = exitIdx === entryIdx;
  const exitElapsedMin = Math.round(((path.ts[exitIdx] - entryTs) / 60000) * 10) / 10;
  const p1 = path.closes[exitIdx];
  const R = path.reserve != null && path.reserve > 0 ? path.reserve : 1000;
  let volSum = 0;
  for (let i = entryIdx; i <= exitIdx; i++) volSum += path.vols[i] || 0;
  // Share of the pool AFTER depositing: size / (R + size). Using size / R would
  // claim more than 100% of a pool smaller than the stake (some fresh pools hold
  // only a few dollars) and explode fee income — the share can never exceed 1.
  const share = o.size / (R + o.size);
  const feeUsd = volSum * LP_FEE_RATE * share;
  const ratio = p1 / p0;
  const ilPct = (2 * Math.sqrt(ratio) / (1 + ratio) - 1) * 100;
  const ilUsd = (ilPct / 100) * o.size;
  const netUsd = feeUsd + ilUsd;
  return {
    skipped: false, dead: false,
    retPct: (netUsd / o.size) * 100, netUsd, feeUsd,
    ilPct: Math.round(ilPct * 100) / 100, noExit, exitElapsedMin,
  };
}

export function aggregateLP(paths, o) {
  const rets = [], fees = [], ils = [];
  let skippedN = 0, wins = 0, sumNet = 0;
  for (const p of paths) {
    const r = simulateLP(p, o);
    if (r.skipped) { skippedN++; continue; }
    rets.push(r.retPct);
    fees.push(r.feeUsd * (100 / o.size));
    ils.push(r.ilPct);
    sumNet += r.netUsd;
    if (r.retPct > 0) wins++;
  }
  const n = rets.length;
  const medOf = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y);
    return s.length % 2 ? s[Math.floor(s.length / 2)] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const med = medOf(rets);
  return {
    n, skipped: skippedN,
    evPer100: n ? Math.round(((sumNet / n) * (100 / o.size)) * 100) / 100 : null,
    winPct: n ? Math.round((wins / n) * 1000) / 10 : null,
    medianRetPct: med == null ? null : Math.round(med * 10) / 10,
    medianFeeUsd: medOf(fees) == null ? null : Math.round(medOf(fees) * 100) / 100,
    medianIlPct: medOf(ils) == null ? null : Math.round(medOf(ils) * 100) / 100,
  };
}
