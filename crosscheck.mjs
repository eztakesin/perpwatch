// Cross-check my engine's liquidation prices vs Jupiter's own /v2/positions API.
import { readFileSync } from "fs";
const snap = JSON.parse(readFileSync("app/public/data/snapshot.json", "utf8"));
const owners = JSON.parse(readFileSync("sample-owners.json", "utf8"));

// 1. profile the "wrong-side" positions in the snapshot
const bad = snap.positions.filter((r) => (r.side === "long" && r.liq >= r.entry) || (r.side === "short" && r.liq <= r.entry));
console.log(`wrong-side positions: ${bad.length}/${snap.positions.length}`);
const levs = bad.map((r) => r.lev).sort((a, b) => a - b);
console.log("bad leverage: min", levs[0], "median", levs[Math.floor(levs.length / 2)], "max", levs[levs.length - 1]);
console.log("bad dist range:", Math.min(...bad.map((r) => r.dist)).toFixed(2), "to", Math.max(...bad.map((r) => r.dist)).toFixed(2));
console.log("sample bad:", JSON.stringify(bad.slice(0, 3), null, 1));

// 2. fetch Jupiter's own numbers for sample owners and compare
const byPk = new Map(snap.positions.map((r) => [r.pk, r]));
let compared = 0, agree = 0, disagree = [];
for (const owner of owners) {
  const r = await fetch(`https://perps-api.jup.ag/v2/positions?walletAddress=${owner}`);
  const j = await r.json();
  for (const p of j.dataList ?? []) {
    const mine = byPk.get(p.positionPubkey);
    if (!mine) continue;
    const jLiq = parseFloat(p.liquidationPriceUsd) / 1e6;
    const delta = ((mine.liq - jLiq) / jLiq) * 100;
    compared++;
    if (Math.abs(delta) < 1) agree++;
    else disagree.push({ pk: p.positionPubkey.slice(0, 8), sym: mine.sym, side: mine.side, mine: mine.liq, jupiter: jLiq, deltaPct: +delta.toFixed(2), lev: mine.lev });
  }
}
console.log(`compared ${compared} positions vs Jupiter API: agree(<1%) ${agree}, disagree ${disagree.length}`);
console.log("disagreements:", JSON.stringify(disagree.slice(0, 10), null, 1));
