# Solana Fresh-Pool Backtester: what actually happens if you buy the launch

A trading tool that backtests "buy the fresh Solana launch" rules on real CoinGecko price history — built for the **CoinGecko × Superteam Long Tail hackathon, Trading & Financial Markets track** (1–15 Dec 2026).

**The question:** every minute, new tokens launch on Solana. If you buy them with a simple rule — at launch, at discovery, only the liquid ones, hold 15 minutes, cut losses at −25% — do you make money?

**The answer (from live CoinGecko data):** see [Results snapshot](#results-snapshot) below, or open `index.html` and try a rule yourself.

This is a **new project built for the Trading track** (December 2026). It is not the Analytics-track entry ("Solana Long Tail: The Launch Funnel"); the two entries share no code path beyond the public CoinGecko fetch pattern, and this one has its own fresh dataset, its own backtest engine, and its own dashboard.

## What it is

A static, self-contained tool (`index.html`, no build step, no server) backed by a frozen dataset captured live from the CoinGecko API (`data/dataset.json`):

1. **The backtester** — pick trade size ($25/$100/$500), entry (launch / discovery), filter (any / liquidity ≥ $1k / ≥ $5k / FDV ≤ $50k / ≤ $100k), hold (5 / 15 / 30 min / to last candle) and stop-loss (none / −25% / −50%). The page re-runs the rule live against every pool's minute-by-minute price path, with fees and slippage included.
2. **The rule grid** — expected value per $100 staked for every simple rule, side by side.
3. **The graveyard and the lucky few** — the best and worst 15-minute trades, pool by pool, plus a pool explorer.
4. **The LP planner** — providing $100 of liquidity instead of buying: fee income vs impermanent loss by venue (Raydium, Orca, Meteora, PumpSwap) and hold window. pump.fun bonding-curve pools are excluded — they are not constant-product pools.
5. **What "making it" looks like** — CoinGecko's trending Solana pools vs the fresh launches, plus SOL's 30-day price.

## Results snapshot

<!--RESULTS: filled by scripts/build.mjs from data/summary.json-->

- **140 fresh Solana pools backtested** (captured 2026-12-09, two rounds 26 min apart). Median age at discovery 3 minute(s); median liquidity $1.4K; median FDV $1.8K; 21.4% already dead.
- **The plain rule loses money**: buy at discovery, hold 15 minutes, $100 — expected value **−$37.99** per $100 staked, win rate **4%**, median trade **-13.5%**.
- **Best rule in the whole grid**: launch entry, r5k filter, to-last-trade hold, −25% stop — EV **−$4.95** per $100. Worst rule: discovery entry, any filter, 5-min hold, −50% stop — EV **−$57.92** per $100.
- **Providing liquidity is no better than buying**: the median LP makes money on no venue and no hold (fee income cannot cover impermanent loss when fresh-pool prices only fall).
- **Trending pools are a different species**: median FDV $893.8K vs $1.8K for fresh launches. SOL -29.4% over 30 days.

Full numbers: `data/summary.json`. Captured live from the CoinGecko API with the hackathon Analyst key.

## How CoinGecko API is used

CoinGecko data is the core of the product, not decoration:

- **Onchain pools** (`/onchain/networks/solana/new_pools`, `trending_pools`) — pool creation time, DEX/venue, FDV, reserve (liquidity), 24h volume, transactions and price change. This defines the backtest universe.
- **Per-pool OHLCV** (`/onchain/networks/solana/pools/{address}/ohlcv/minute`) — the minute-by-minute price path of every pool from launch. This is the backtest itself: entries, exits, stops and drawdowns are all read off these candles.
- **Single-pool snapshots** (`/onchain/networks/solana/pools/{address}`) — a round-2 reserve reading for exit slippage and for calling a pool dead.
- **Market chart** (`/coins/solana/market_chart`) — SOL's 30-day price history for context.

All figures are computed from the frozen dataset by `scripts/backtest.mjs`; nothing on the page is hand-written. The backtest math in `scripts/backtest-core.mjs` is shared verbatim with the dashboard (inlined by `scripts/build.mjs`), so the live numbers and the tables always agree. Data is attributed wherever it is shown ("Data: CoinGecko API"), per the CoinGecko attribution guide.

## How Solana is used

The whole tool is Solana onchain data: pools on Solana DEXs (pump.fun, PumpSwap, Meteora, Raydium, Orca), Solana ecosystem context, and SOL market data. No wallet connection is needed to use it — it reads public onchain data and simulates trades off-chain.

## Setup

No build step, no dependencies to use the tool:

```bash
# just open it
open index.html
# or serve it
python3 -m http.server 8000
```

To refresh the dataset (re-fetch live from CoinGecko, re-compute, rebuild):

```bash
node scripts/fetch.mjs      # ~35 min: 2 sampling rounds ~25 min apart + per-pool OHLCV
node scripts/backtest.mjs   # data/dataset.json + data/summary.json
node scripts/build.mjs      # index.html (self-contained, data embedded)
```

Screenshots (1440×900):

```bash
~/turnstile-route/venv/bin/python scripts/shots.py
```

Demo video (≤3 min):

```bash
~/turnstile-route/venv/bin/python scripts/video.py   # writes screenshots/demo.mp4
```

### API key (required for the fetch)

The OHLCV and single-pool endpoints need the complimentary Analyst key: claim it via the hackathon access form — **https://tally.so/r/4arjxO, by 12 Dec 2026 23:59 UTC** — and put it in a `.env` file (see `.env.example`); `scripts/fetch.mjs` reads `COINGECKO_API_KEY`. Never commit a real key. Without a key the fetch only gets the pool lists (pages 1–2) and no price paths, so no backtest is possible.

## Method and limits

- **Trade model:** $25/$100/$500 size; 0.3% swap fee per side + $0.20 network/priority for the round trip; constant-product slippage against the pool's reserve at discovery (exit reserve = round-2 reserve when known). Stops are checked on 1-minute candle closes only.
- **Dead pools are included:** a pool with no OHLCV, fewer than 2 candles, a last close at or below zero, or a round-2 reserve under $100 with zero volume counts as −100% in every rule. Dropping dead pools would lie about the launch game.
- **Observation window is minutes, not days:** round-1 pools are at most ~26 minutes older at round 2 than at round 1, and 24-hour outcomes are not measured here. CoinGecko's OHLCV is trade-based — it only has a candle for a minute in which the pool traded — so the median pool has 2 candles spanning 2 minutes; exits are found by timestamp, not by candle count. Only round-1 pools (75 of 140) are in the rule grid and LP table, because round-2-only pools were discovered minutes before their OHLCV was fetched and almost none of their trades could ever exit. Trades with no price after entry are marked at their entry price and counted as "no exit observed", never hidden.
- **Reserves are observed twice** (discovery and round 2), not every candle, so slippage uses those two points. OHLCV is minute closes; intra-minute moves are invisible, so stop-losses trigger late by up to a minute.
- **LP model:** $100 provided at discovery, 0.25% of the pool's volume as fee income pro-rata by share, impermanent loss from the CPMM formula on the price move. pump.fun bonding-curve pools are excluded (not CPMM).
- Full method note is in section 06 of the tool.

## Files

- `index.html` — the tool (self-contained; generated by `scripts/build.mjs`)
- `data/dataset.json`, `data/summary.json` — frozen dataset + computed summary
- `data/raw/` — raw CoinGecko responses, one file per call
- `scripts/fetch.mjs`, `scripts/backtest.mjs`, `scripts/backtest-core.mjs`, `scripts/build.mjs`, `scripts/shots.py`, `scripts/video.py`
- `screenshots/` — 3 screenshots at 1440×900 + `demo.mp4`
