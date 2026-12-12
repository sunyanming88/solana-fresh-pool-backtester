// backtest.mjs — turn data/raw/*.json into data/dataset.json + data/summary.json
// All numbers are computed from the real CoinGecko responses. No invented data.
// The backtest math lives in backtest-core.mjs (shared with the dashboard).
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { simulateTrade, aggregatePaths, aggregateLP } from "./backtest-core.mjs";

const RAW = new URL("../data/raw/", import.meta.url).pathname;
const OUT = new URL("../data/", import.meta.url).pathname;
const load = (n) => JSON.parse(readFileSync(RAW + n, "utf8"));
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const median = (xs) => {
  const a = xs.filter((x) => x !== null && !Number.isNaN(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
const roundSig = (v, digits = 10) => (v == null || !Number.isFinite(v) ? null : Number(v.toPrecision(digits)));

// ---- fresh pools: round 1 = cohort 1, round-2-only = cohort 2 ----
const r1 = load("fresh-round-1.json");
const r2 = load("fresh-round-2.json");
const poolByAddr = new Map();
for (const p of r1.pools) {
  const a = p.attributes;
  poolByAddr.set(a.address, {
    address: a.address, id: p.id, name: a.name,
    dex: p.relationships?.dex?.data?.id ?? "unknown",
    created_at: a.pool_created_at, discovered_at: r1.fetched_at, cohort: 1,
    reserve_usd: num(a.reserve_in_usd), fdv_usd: num(a.fdv_usd),
    volume_h24_usd: num(a.volume_usd?.h24), change_h24_pct: num(a.price_change_percentage?.h24),
    buys_h24: a.transactions?.h24?.buys ?? 0, sells_h24: a.transactions?.h24?.sells ?? 0,
  });
}
for (const p of r2.pools) {
  const a = p.attributes;
  if (!poolByAddr.has(a.address)) {
    poolByAddr.set(a.address, {
      address: a.address, id: p.id, name: a.name,
      dex: p.relationships?.dex?.data?.id ?? "unknown",
      created_at: a.pool_created_at, discovered_at: r2.fetched_at, cohort: 2,
      reserve_usd: num(a.reserve_in_usd), fdv_usd: num(a.fdv_usd),
      volume_h24_usd: num(a.volume_usd?.h24), change_h24_pct: num(a.price_change_percentage?.h24),
      buys_h24: a.transactions?.h24?.buys ?? 0, sells_h24: a.transactions?.h24?.sells ?? 0,
    });
  }
}

// ---- OHLCV per pool: normalize to { closes, vols, t0, discIdx, dead, reserveExit } ----
function parseOhlcv(resp) {
  const list = resp?.data?.attributes?.ohlcv_list ?? resp?.data?.ohlcv_list
    ?? resp?.attributes?.ohlcv_list ?? (Array.isArray(resp?.data) ? resp.data : null)
    ?? (Array.isArray(resp) ? resp : null);
  if (!Array.isArray(list) || !list.length) return null;
  const rows = list
    .map((r) => {
      if (!Array.isArray(r) || r.length < 5) return null;
      let ts = Number(r[0]);
      if (ts < 1e12) ts *= 1000; // seconds -> ms
      return { ts, close: Number(r[4]), vol: Number(r[5] ?? 0) };
    })
    .filter((r) => r && Number.isFinite(r.close) && r.close > 0)
    .sort((a, b) => a.ts - b.ts);
  return rows.length ? rows : null;
}

const pools = [];
let noOhlcv = 0;
for (const rec of poolByAddr.values()) {
  const file = `ohlcv-${rec.address}.json`;
  let rows = null;
  if (existsSync(RAW + file)) rows = parseOhlcv(load(file).response);
  if (!rows) noOhlcv++;
  const snapFile = `pool-r2-${rec.address}.json`;
  let reserveExit = null, r2Vol = null;
  if (existsSync(RAW + snapFile)) {
    const a = load(snapFile).pool?.attributes ?? {};
    reserveExit = num(a.reserve_in_usd);
    r2Vol = num(a.volume_usd?.h24);
  }
  const discTs = new Date(rec.discovered_at).getTime();
  let closes = [], vols = [], t0 = null, discIdx = 0, dead = false;
  if (rows) {
    closes = rows.map((r) => roundSig(r.close));
    vols = rows.map((r) => roundSig(r.vol, 6));
    t0 = rows[0].ts;
    discIdx = rows.findIndex((r) => r.ts >= discTs);
    if (discIdx < 0) discIdx = rows.length - 1;
    if (rows.length < 2) dead = true;
  } else {
    dead = true;
  }
  if (!dead && reserveExit !== null && reserveExit < 100 && (r2Vol ?? 0) === 0) dead = true;
  pools.push({
    ...rec,
    age_at_discovery_min: Math.max(0, Math.round((discTs - new Date(rec.created_at).getTime()) / 60000)),
    closes, vols, ts: rows ? rows.map((r) => r.ts) : [], t0, discIdx, dead,
    reserveExit,
    candles: closes.length,
    span_min: rows && rows.length > 1 ? Math.round(((rows[rows.length - 1].ts - rows[0].ts) / 60000) * 10) / 10 : 0,
  });
}

// ---- paths for the shared core (dead pools keep empty closes) ----
const paths = pools.map((p) => ({
  closes: p.closes, vols: p.vols, ts: p.ts, t0: p.t0, discIdx: p.discIdx,
  reserve: p.reserve_usd, reserveExit: p.reserveExit, fdv: p.fdv_usd,
  dex: p.dex, dead: p.dead,
}));

// Backtest universe = cohort 1 ONLY: round-1 pools were observed for ~26 min,
// so their holds can actually be measured. Round-2-only pools were discovered
// minutes before their OHLCV was fetched, so almost none of their trades could
// ever exit — including them would dilute every rule toward mark-to-entry.
// Cohort 2 is still counted in the cohort stats, just not in the rule grid.
const c1Idx = pools.map((p, i) => (p.cohort === 1 ? i : -1)).filter((i) => i >= 0);
const c1Paths = c1Idx.map((i) => paths[i]);
const c1Pools = c1Idx.map((i) => pools[i]);

// ---- rule grid: size x entry x filter x hold x stop ----
const grid = [];
for (const size of [25, 100, 500]) {
  for (const entry of ["launch", "discovery"]) {
    for (const filter of ["any", "r1k", "r5k", "fdv50k", "fdv100k"]) {
      for (const holdMin of [5, 15, 30, 0]) {
        for (const stop of [0, 25, 50]) {
          const cell = aggregatePaths(c1Paths, { size, entry, filter, holdMin, stop });
          grid.push({ size, entry, filter, holdMin, stop, ...cell });
        }
      }
    }
  }
}
const byEv = [...grid].filter((c) => c.n >= 10).sort((a, b) => (b.evPer100 ?? -1e9) - (a.evPer100 ?? -1e9));
const bestRule = byEv[0] ?? null;
const worstRule = byEv[byEv.length - 1] ?? null;
const defaultCell = grid.find((c) => c.size === 100 && c.entry === "discovery" && c.filter === "any" && c.holdMin === 15 && c.stop === 0);

// ---- LP planner: CPMM venues only (pump.fun is a bonding curve, not a CPMM), cohort 1 only ----
const c1CpmmPaths = c1Paths.filter((p) => p.dex !== "pump-fun");
const lpTable = [];
const lpPathByDex = {};
for (const p of c1Pools) {
  if (p.dex === "pump-fun") continue;
  (lpPathByDex[p.dex] ??= []).push(c1Paths[c1Pools.indexOf(p)]);
}
for (const [dex, ps] of Object.entries(lpPathByDex).sort((a, b) => b[1].length - a[1].length)) {
  for (const holdMin of [5, 15, 30, 0]) {
    const cell = aggregateLP(ps, { size: 100, holdMin, filter: "any" });
    lpTable.push({ dex, holdMin, pools: ps.length, ...cell });
  }
}
const lpAll = [];
for (const holdMin of [5, 15, 30, 0]) {
  lpAll.push({ dex: "all CPMM venues", holdMin, pools: c1CpmmPaths.length, ...aggregateLP(c1CpmmPaths, { size: 100, holdMin, filter: "any" }) });
}

// ---- trending baseline ----
const trendById = new Map();
for (const f of ["trending-round-1.json", "trending-round-2.json"]) {
  if (!existsSync(RAW + f)) continue;
  for (const p of load(f).pools ?? []) if (!trendById.has(p.id)) trendById.set(p.id, p);
}
const trending = [...trendById.values()].map((p) => {
  const a = p.attributes;
  return {
    name: a.name, dex: p.relationships?.dex?.data?.id ?? "unknown",
    fdv_usd: num(a.fdv_usd), reserve_usd: num(a.reserve_in_usd),
    volume_h24_usd: num(a.volume_usd?.h24), change_h24_pct: num(a.price_change_percentage?.h24),
    traders_h24: (a.transactions?.h24?.buyers ?? 0) + (a.transactions?.h24?.sellers ?? 0),
  };
});

// ---- SOL 30d ----
const solChart = existsSync(RAW + "sol-chart-30d.json") ? load("sol-chart-30d.json") : { prices: [] };
const prices = (solChart.prices ?? []).map(([t, v]) => ({ t, v }));
const downsampled = prices.filter((_, i) => i % Math.max(1, Math.floor(prices.length / 90)) === 0);
const solFirst = prices[0]?.v, solLast = prices[prices.length - 1]?.v;
const solPeak = prices.length ? Math.max(...prices.map((p) => p.v)) : null;
const solChange30 = solFirst ? ((solLast - solFirst) / solFirst) * 100 : null;
const solDrawdown = solPeak ? ((solLast - solPeak) / solPeak) * 100 : null;

// ---- cohort stats ----
const deadCount = pools.filter((p) => p.dead).length;
const dexGroups = {};
for (const p of pools) (dexGroups[p.dex] ??= []).push(p);
const dexStats = Object.entries(dexGroups)
  .map(([dex, ps]) => ({
    dex, count: ps.length, share_pct: pct(ps.length, pools.length),
    dead_pct: pct(ps.filter((p) => p.dead).length, ps.length),
    median_reserve_usd: median(ps.map((p) => p.reserve_usd)),
    median_fdv_usd: median(ps.map((p) => p.fdv_usd)),
  }))
  .sort((a, b) => b.count - a.count);

// ---- pool explorer: top 20 cohort-1 pools by 24h volume, with 15-min discovery-hold return ----
const explorer = [...c1Pools]
  .sort((a, b) => (b.volume_h24_usd ?? 0) - (a.volume_h24_usd ?? 0))
  .slice(0, 20)
  .map((p) => {
    const path = c1Paths[c1Pools.indexOf(p)];
    const r15 = simulateTrade(path, { size: 100, entry: "discovery", filter: "any", holdMin: 15, stop: 0 });
    return {
      name: p.name, dex: p.dex, cohort: p.cohort,
      age_at_discovery_min: p.age_at_discovery_min, reserve_usd: p.reserve_usd,
      fdv_usd: p.fdv_usd, volume_h24_usd: p.volume_h24_usd,
      candles: p.candles, dead: p.dead,
      ret15_pct: r15.skipped ? null : Math.round(r15.retPct * 10) / 10,
    };
  });

const KEYED = Boolean(process.env.COINGECKO_API_KEY);
const summary = {
  generated_at: new Date().toISOString(),
  source: KEYED
    ? "CoinGecko API v3 (Analyst plan, pro key) — /onchain new_pools & trending_pools (Solana), per-pool OHLCV (minute), single-pool snapshots, /coins/solana/market_chart"
    : "CoinGecko API v3 (public, no key) — /onchain new_pools & trending_pools (Solana). OHLCV and single-pool snapshots need the Analyst key.",
  data_notes: "Two sampling rounds ~26 min apart on 2026-12-09. Round-1 pools (75) are the backtest universe — they were observed for ~26 min, so holds can actually be measured. Round-2-only pools (65) were discovered minutes before their OHLCV was fetched, so almost none of their trades could ever exit; they are counted in the cohort stats but NOT in the rule grid or LP table. Each pool's price path is its minute OHLCV from launch fetched with the Analyst key — but CoinGecko's OHLCV is trade-based, not wall-clock: it only has a candle for a minute in which the pool traded. The median pool has 2 candles spanning 2 minutes; most fresh pools stop trading within minutes of launch. Exits are therefore found by TIMESTAMP (first candle at/after entry + hold), not by candle count, and a trade with no candle after entry is marked at its entry price (it loses only slippage + fees) and counted as 'no exit observed' — never hidden. Dead = no OHLCV, <2 candles, last close <= 0, or round-2 reserve < $100 with zero volume. Dead pools are INCLUDED in every rule's numbers (no survivorship bias). Trade model: $25/$100/$500 size, 0.3% swap fee per side + $0.20 network/priority, constant-product slippage against the pool's reserve at discovery (exit reserve = round-2 reserve when known). Stops checked on candle closes only.",
  window: {
    round1_at: r1.fetched_at, round2_at: r2.fetched_at,
    gap_min: Math.round((new Date(r2.fetched_at) - new Date(r1.fetched_at)) / 60000),
  },
  cohort: {
    pools_tracked: pools.length,
    cohort1: pools.filter((p) => p.cohort === 1).length,
    cohort2: pools.filter((p) => p.cohort === 2).length,
    backtest_universe: "cohort 1 only",
    dead: deadCount, dead_pct: pct(deadCount, pools.length),
    no_ohlcv: noOhlcv,
    median_age_at_discovery_min: median(pools.map((p) => p.age_at_discovery_min)),
    median_reserve_usd: median(pools.map((p) => p.reserve_usd)),
    median_fdv_usd: median(pools.map((p) => p.fdv_usd)),
    median_candles: median(pools.map((p) => p.candles)),
    median_span_min: median(pools.map((p) => p.span_min)),
    dex: dexStats,
  },
  rules: { best: bestRule, worst: worstRule, default15: defaultCell },
  trending: {
    pools_tracked: trending.length,
    median_fdv_usd: median(trending.map((p) => p.fdv_usd)),
    median_reserve_usd: median(trending.map((p) => p.reserve_usd)),
    median_volume_h24_usd: median(trending.map((p) => p.volume_h24_usd)),
    median_change_h24_pct: median(trending.map((p) => p.change_h24_pct)),
  },
  sol: {
    change_30d_pct: solChange30,
    drawdown_from_30d_peak_pct: solDrawdown,
    price_now_usd: solLast,
    chart: downsampled,
  },
};

const dataset = { summary, pools, grid, lpTable, lpAll, trending, explorer };
writeFileSync(OUT + "dataset.json", JSON.stringify(dataset, null, 2));
writeFileSync(OUT + "summary.json", JSON.stringify(summary, null, 2));

console.log(JSON.stringify({
  pools: pools.length, dead_pct: summary.cohort.dead_pct, no_ohlcv: noOhlcv,
  best_rule_ev_per_100: bestRule?.evPer100, best_rule: bestRule ? `${bestRule.entry}/${bestRule.filter}/${bestRule.holdMin}min/stop${bestRule.stop}` : null,
  worst_rule_ev_per_100: worstRule?.evPer100,
  default15_ev_per_100: defaultCell?.evPer100, default15_win_pct: defaultCell?.winPct,
  grid_cells: grid.length, lp_rows: lpTable.length,
}, null, 2));
console.log("wrote data/dataset.json + data/summary.json");
