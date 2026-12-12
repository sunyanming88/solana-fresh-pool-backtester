// fetch.mjs — collect the dataset for "Solana Fresh-Pool Backtester" (Trading track)
// Round 1: fresh Solana pools (new_pools pages 1-4), trending pools, SOL 30d chart, /global.
// ~25 min later, round 2: fresh pools + trending again, then per-pool minute OHLCV
// (full price path since launch) and a round-2 single-pool snapshot for every
// round-1 pool, so the backtest can price entries, exits, dead pools and LP returns.
// Uses the hackathon Analyst key (CG-... pro key) via COINGECKO_API_KEY env only.
// Never commit a key. Free tier cannot do OHLCV/single-pool (401), the key unlocks them.
import { writeFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";

const OUT = new URL("../data/", import.meta.url).pathname;
mkdirSync(OUT + "raw", { recursive: true });

const API_KEY = process.env.COINGECKO_API_KEY || "";
const IS_PRO_KEY = API_KEY.startsWith("CG-");
const BASE = IS_PRO_KEY
  ? "https://pro-api.coingecko.com/api/v3"
  : "https://api.coingecko.com/api/v3";
const PAGES = API_KEY ? [1, 2, 3, 4] : [1, 2];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJSON(path, tries = 4) {
  const url = BASE + path;
  const headers = { "User-Agent": "coingecko-trading-backtester/1.0" };
  if (API_KEY) headers[IS_PRO_KEY ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = API_KEY;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        console.log(`  ${path.slice(0, 80)} -> ${res.status}, retry ${i + 1} in ${(i + 1) * 15}s`);
        await sleep((i + 1) * 15000);
        continue;
      }
      if (!res.ok) {
        console.log(`  ${path.slice(0, 80)} -> HTTP ${res.status} (no retry)`);
        return null;
      }
      return JSON.parse(text);
    } catch (e) {
      console.log(`  ${path.slice(0, 80)} -> ${e.name}, retry ${i + 1}`);
      await sleep((i + 1) * 10000);
    }
  }
  return null;
}

const save = (name, obj) => {
  writeFileSync(OUT + "raw/" + name, JSON.stringify(obj, null, 2));
  console.log("  saved raw/" + name);
};

async function fetchFresh(tag) {
  const fresh = [];
  for (const page of PAGES) {
    const d = await fetchJSON(`/onchain/networks/solana/new_pools?page=${page}`);
    if (d?.data) fresh.push(...d.data);
    console.log(`  new_pools p${page}: ${d?.data?.length ?? "null"}`);
    await sleep(8000);
  }
  save(`fresh-${tag}.json`, { fetched_at: new Date().toISOString(), pools: fresh });
  return fresh;
}

const ROUND_GAP_MS = 25 * 60 * 1000;

// ---- round 1 ----
console.log(`\n=== round 1 (${new Date().toISOString()}) ===`);
const r1 = await fetchFresh("round-1");
const trend1 = await fetchJSON("/onchain/networks/solana/trending_pools");
console.log(`  trending_pools: ${trend1?.data?.length ?? "null"}`);
save("trending-round-1.json", { fetched_at: new Date().toISOString(), pools: trend1?.data ?? [] });
await sleep(8000);
const sol = await fetchJSON("/coins/solana/market_chart?vs_currency=usd&days=30");
console.log(`  SOL market_chart 30d: ${sol?.prices?.length ?? "null"} points`);
if (sol) save("sol-chart-30d.json", { fetched_at: new Date().toISOString(), ...sol });
await sleep(8000);
const g = await fetchJSON("/global");
console.log(`  global: ${g ? "ok" : "null"}`);
if (g) save("global.json", { fetched_at: new Date().toISOString(), ...g });

// ---- gap ----
console.log(`\n  waiting ${ROUND_GAP_MS / 60000} min for round 2...`);
await sleep(ROUND_GAP_MS);

// ---- round 2 ----
console.log(`\n=== round 2 (${new Date().toISOString()}) ===`);
const r2 = await fetchFresh("round-2");
const trend2 = await fetchJSON("/onchain/networks/solana/trending_pools");
console.log(`  trending_pools: ${trend2?.data?.length ?? "null"}`);
save("trending-round-2.json", { fetched_at: new Date().toISOString(), pools: trend2?.data ?? [] });

// ---- universe: round-1 pools are the backtest cohort; round-2-only pools are a second cohort ----
const byAddr = new Map();
for (const p of [...r1, ...r2]) {
  const addr = p.attributes?.address;
  if (addr && !byAddr.has(addr)) byAddr.set(addr, p);
}
const addrs = [...byAddr.keys()];
console.log(`\n  universe: ${addrs.length} unique pools (${r1.length} round-1, ${r2.length} round-2)`);

// ---- per-pool minute OHLCV (full path since launch, up to 1000 candles) ----
let ohlcvOk = 0, ohlcvFail = 0;
for (const addr of addrs) {
  const d = await fetchJSON(
    `/onchain/networks/solana/pools/${addr}/ohlcv/minute?aggregate=1&limit=1000&currency=usd`
  );
  if (d) {
    save(`ohlcv-${addr}.json`, { fetched_at: new Date().toISOString(), address: addr, response: d });
    ohlcvOk++;
  } else {
    ohlcvFail++;
  }
  await sleep(1200);
}
console.log(`  OHLCV: ${ohlcvOk} ok, ${ohlcvFail} failed`);

// ---- round-2 single-pool snapshot for every round-1 pool (exit reserve + dead check) ----
const r1Addrs = [...new Map(r1.map((p) => [p.attributes?.address, p]).filter(([a]) => a)).keys()];
let snapOk = 0, snapFail = 0;
for (const addr of r1Addrs) {
  const d = await fetchJSON(`/onchain/networks/solana/pools/${addr}`);
  if (d?.data) {
    save(`pool-r2-${addr}.json`, { fetched_at: new Date().toISOString(), address: addr, pool: d.data });
    snapOk++;
  } else {
    snapFail++;
  }
  await sleep(800);
}
console.log(`  round-2 snapshots: ${snapOk} ok, ${snapFail} failed`);

console.log("\nFetch complete. Raw files in data/raw/. Run: node scripts/backtest.mjs");
