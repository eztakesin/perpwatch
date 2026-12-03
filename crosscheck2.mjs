// Check the "wrong-side" (zombie) positions against Jupiter's own API.
import { readFileSync } from "fs";
const snap = JSON.parse(readFileSync("app/public/data/snapshot.json", "utf8"));
const bad = snap.positions.filter((r) => (r.side === "long" && r.liq >= r.entry) || (r.side === "short" && r.liq <= r.entry));
console.log(`zombie positions: ${bad.length}`);
// group a few by owner and compare with Jupiter's API
const byOwner = {};
for (const r of bad) (byOwner[r.owner] ??= []).push(r);
const owners = Object.keys(byOwner).slice(0, 5);
let n = 0, agree = 0;
for (const owner of owners) {
  const r = await fetch(`https://perps-api.jup.ag/v2/positions?walletAddress=${owner}`);
  const j = await r.json();
  for (const p of j.dataList ?? []) {
    const mine = byOwner[owner].find((x) => x.pk === p.positionPubkey);
    if (!mine) continue;
    const jLiq = parseFloat(p.liquidationPriceUsd) / 1e6;
    const delta = ((mine.liq - jLiq) / jLiq) * 100;
    n++;
    if (Math.abs(delta) < 1) agree++;
    console.log(`  ${mine.sym} ${mine.side} lev ${mine.lev} entry ${mine.entry} mine $${mine.liq} jupiter $${jLiq} delta ${delta.toFixed(2)}% borrow $${(parseFloat(p.borrowFeesUsd) / 1e6).toFixed(0)}`);
  }
}
console.log(`zombie cross-check: ${agree}/${n} agree within 1%`);
