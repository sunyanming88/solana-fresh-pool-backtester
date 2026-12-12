// build.mjs — embed data/dataset.json + the shared backtest core into
// template.html -> index.html (self-contained), and fill the Results
// snapshot in README.md from data/summary.json
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const root = new URL("../", import.meta.url).pathname;
const data = readFileSync(root + "data/dataset.json", "utf8");
const summary = JSON.parse(readFileSync(root + "data/summary.json", "utf8"));
const tpl = readFileSync(root + "template.html", "utf8");
if (!tpl.includes("/*DATA_JSON*/")) throw new Error("template placeholder missing");
if (!tpl.includes("/*BACKTEST_CORE*/")) throw new Error("backtest core placeholder missing");
// The core is an ES module; strip the `export ` keywords so it inlines as a
// classic script. The functions are top-level declarations, so this is exact.
const core = readFileSync(root + "scripts/backtest-core.mjs", "utf8").replace(/^export /gm, "");
let out = tpl.replace("/*DATA_JSON*/", () => data.replace(/<\//g, "<\\/"));
out = out.replace("/*BACKTEST_CORE*/", () => core.replace(/<\//g, "<\\/"));
writeFileSync(root + "index.html", out);
console.log("wrote index.html (" + (out.length / 1024).toFixed(1) + " KB)");

const C = summary.cohort, R = summary.rules, T = summary.trending;
const fmtUsd = (v) => (v == null ? "n/a" : v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${Math.round(v)}`);
const fmtPct = (v, d = 1) => (v == null ? "n/a" : (v > 0 ? "+" : "") + v.toFixed(d) + "%");
const fmtEv = (v) => (v == null ? "n/a" : v === 0 ? "$0.00" : (v > 0 ? "+$" : "−$") + Math.abs(v).toFixed(2));
const ruleTxt = (r) => (r ? `${r.entry} entry, ${r.filter} filter, ${r.holdMin === 0 ? "to-last-trade" : r.holdMin + "-min"} hold${r.stop ? `, −${r.stop}% stop` : ""}` : "n/a");
const results = [
  `- **${C.pools_tracked} fresh Solana pools backtested** (captured ${summary.generated_at.slice(0, 10)}, two rounds ${summary.window.gap_min} min apart). Median age at discovery ${C.median_age_at_discovery_min} minute(s); median liquidity ${fmtUsd(C.median_reserve_usd)}; median FDV ${fmtUsd(C.median_fdv_usd)}; ${C.dead_pct}% already dead.`,
  `- **The plain rule loses money**: buy at discovery, hold 15 minutes, $100 — expected value **${fmtEv(R.default15.evPer100)}** per $100 staked, win rate **${R.default15.winPct}%**, median trade **${fmtPct(R.default15.medianRetPct)}**.`,
  `- **Best rule in the whole grid**: ${ruleTxt(R.best)} — EV **${fmtEv(R.best?.evPer100)}** per $100. Worst rule: ${ruleTxt(R.worst)} — EV **${fmtEv(R.worst?.evPer100)}** per $100.`,
  `- **Providing liquidity is no better than buying**: the median LP makes money on no venue and no hold (fee income cannot cover impermanent loss when fresh-pool prices only fall).`,
  `- **Trending pools are a different species**: median FDV ${fmtUsd(T.median_fdv_usd)} vs ${fmtUsd(C.median_fdv_usd)} for fresh launches. SOL ${fmtPct(summary.sol.change_30d_pct)} over 30 days.`,
  ``,
  `Full numbers: \`data/summary.json\`. Captured live from the CoinGecko API with the hackathon Analyst key.`,
].join("\n");
const readmePath = root + "README.md";
if (existsSync(readmePath)) {
  const readme = readFileSync(readmePath, "utf8");
  const marker = "<!--RESULTS: filled by scripts/build.mjs from data/summary.json-->";
  const next = readme.replace(
    new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]*?(?=\\n## )"),
    () => marker + "\n\n" + results + "\n"
  );
  writeFileSync(readmePath, next);
  console.log("filled README results snapshot");
}
