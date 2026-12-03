// Probe v3: two-phase position fetch.
// Phase 1: getProgramAccounts with dataSlice {offset:161, length:8} — fetches
// ONLY the sizeUsd field of every Position account (~7MB instead of ~190MB).
// Phase 2: batch getMultipleAccountsInfo for the ~5k open positions only.
// Position layout offsets (after 8-byte discriminator):
//   owner 8..40, pool 40..72, custody 72..104, collateralCustody 104..136,
//   openTime 136..144, updateTime 144..152, side 152, price 153..161,
//   sizeUsd 161..169, collateralUsd 169..177, realisedPnlUsd 177..185,
//   cumulativeInterestSnapshot 185..201, lockedAmount 201..209, bump 209.
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync } from "fs";
import { createHash } from "crypto";

const RPC = "https://api.mainnet-beta.solana.com";
const PROGRAM_ID = new PublicKey("PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu");
const POOL = new PublicKey("5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq");
const CUSTODIES = {
  SOL: new PublicKey("7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz"),
  ETH: new PublicKey("AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn"),
  BTC: new PublicKey("5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm"),
  USDC: new PublicKey("G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa"),
  USDT: new PublicKey("4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk"),
};
const CUSTODY_SYMBOL = {
  "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz": "SOL",
  "AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn": "ETH",
  "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm": "BTC",
};
const BPS_POWER = 10_000n;
const RATE_POWER = 1_000_000_000n;
const SIZE_USD_OFFSET = 161;

// ---------- minimal Borsh reader driven by the IDL (same as probe2) ----------
class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  u8() { return this.b.readUInt8(this.o++); }
  bool() { return this.u8() !== 0; }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  u64() { const v = this.b.readBigUInt64LE(this.o); this.o += 8; return v; }
  u128() { const lo = this.b.readBigUInt64LE(this.o); const hi = this.b.readBigUInt64LE(this.o + 8); this.o += 16; return (hi << 64n) | lo; }
  i64() { const v = this.b.readBigInt64LE(this.o); this.o += 8; return v; }
  f32() { const v = this.b.readFloatLE(this.o); this.o += 4; return v; }
  f64() { const v = this.b.readDoubleLE(this.o); this.o += 8; return v; }
  pubkey() { const v = new PublicKey(this.b.subarray(this.o, this.o + 32)); this.o += 32; return v; }
  string() { const len = this.u32(); const v = this.b.toString("utf8", this.o, this.o + len); this.o += len; return v; }
}
function decodeType(r, t, types) {
  if (typeof t === "string") {
    switch (t) {
      case "bool": return r.bool();
      case "u8": return r.u8();
      case "u16": return r.u16();
      case "u32": return r.u32();
      case "u64": return r.u64();
      case "u128": return r.u128();
      case "i64": return r.i64();
      case "f32": return r.f32();
      case "f64": return r.f64();
      case "string": return r.string();
      case "publicKey": return r.pubkey();
      default: throw new Error("unknown primitive " + t);
    }
  }
  if (t.vec) { const n = r.u32(); const out = []; for (let i = 0; i < n; i++) out.push(decodeType(r, t.vec, types)); return out; }
  if (t.array) { const out = []; for (let i = 0; i < t.array[1]; i++) out.push(decodeType(r, t.array[0], types)); return out; }
  if (t.option) { if (r.u8() === 0) return null; return decodeType(r, t.option, types); }
  if (t.defined) {
    const def = types[t.defined];
    if (!def) throw new Error("type not found: " + t.defined);
    if (def.type.kind === "struct") {
      const obj = {};
      for (const f of def.type.fields) obj[f.name] = decodeType(r, f.type, types);
      return obj;
    }
    if (def.type.kind === "enum") {
      const idx = r.u8();
      const variant = def.type.variants[idx];
      const fields = {};
      if (variant.fields) for (const f of variant.fields) {
        if (typeof f === "string") fields[f] = decodeType(r, f, types);
        else fields[f.name] = decodeType(r, f.type, types);
      }
      return { variant: variant.name, ...fields };
    }
    throw new Error("unsupported kind " + def.type.kind);
  }
  throw new Error("unsupported type " + JSON.stringify(t));
}
function base58encode(buf) {
  const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = "1" + s; else break; }
  return s;
}
function decodeAccount(idl, name, buf) {
  const types = Object.fromEntries(idl.types.map((t) => [t.name, t]));
  const acc = idl.accounts.find((a) => a.name === name);
  const r = new Reader(buf);
  r.o = 8;
  const obj = {};
  for (const f of acc.type.fields) obj[f.name] = decodeType(r, f.type, types);
  return obj;
}
const divCeil = (a, b) => { const q = a / b, m = a % b; if (m === 0n) return q; return q < 0n ? q - 1n : q + 1n; };
function liquidationPrice(pos, custody, collCustody) {
  const priceImpactFeeBps = divCeil(pos.sizeUsd * BPS_POWER, custody.pricing.tradeImpactFeeScalar);
  const totalFeeBps = custody.decreasePositionBps + priceImpactFeeBps;
  const closeFeeUsd = (pos.sizeUsd * totalFeeBps) / BPS_POWER;
  const borrowFeeUsd = ((collCustody.fundingRateState.cumulativeInterestRate - pos.cumulativeInterestSnapshot) * pos.sizeUsd) / RATE_POWER;
  const totalFeeUsd = closeFeeUsd + borrowFeeUsd;
  const maxLossUsd = (pos.sizeUsd * BPS_POWER) / custody.pricing.maxLeverage + totalFeeUsd;
  const marginUsd = pos.collateralUsd;
  let diff = maxLossUsd > marginUsd ? maxLossUsd - marginUsd : marginUsd - maxLossUsd;
  diff = (diff * pos.price) / pos.sizeUsd;
  const isLong = pos.side.variant === "Long";
  if (isLong) return maxLossUsd > marginUsd ? pos.price + diff : pos.price - diff;
  return maxLossUsd > marginUsd ? pos.price - diff : pos.price + diff;
}
const usd = (bn) => Number(bn) / 1e6;

async function main() {
  const t0 = Date.now();
  const idl = JSON.parse(readFileSync("./src/idl.json", "utf8"));
  const connection = new Connection(RPC, "confirmed");
  const disc = createHash("sha256").update("account:Position").digest().subarray(0, 8);

  console.log("phase 1: sizeUsd-only scan...");
  const scan = await connection.getProgramAccounts(PROGRAM_ID, {
    commitment: "confirmed",
    dataSlice: { offset: SIZE_USD_OFFSET, length: 8 },
    filters: [{ memcmp: { offset: 0, bytes: base58encode(disc) } }],
  });
  console.log(`  scanned ${scan.length} accounts in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const openKeys = scan
    .filter((it) => it.account.data.readBigUInt64LE(0) > 0n)
    .map((it) => it.pubkey);
  console.log(`  open positions: ${openKeys.length}`);

  console.log("phase 2: batch-fetch full position data...");
  const BATCH = 100;
  const positions = [];
  for (let i = 0; i < openKeys.length; i += BATCH) {
    const batch = openKeys.slice(i, i + BATCH);
    const infos = await connection.getMultipleAccountsInfo(batch);
    infos.forEach((info, j) => {
      if (info) positions.push({ pubkey: batch[j], account: decodeAccount(idl, "Position", info.data) });
    });
    if (i % 1000 === 0) console.log(`  ...${Math.min(i + BATCH, openKeys.length)}/${openKeys.length}`);
  }
  console.log(`  decoded ${positions.length} positions in ${((Date.now() - t0) / 1000).toFixed(1)}s total`);

  const keys = [...Object.values(CUSTODIES), POOL];
  const infos = await connection.getMultipleAccountsInfo(keys);
  const custodyData = {};
  Object.keys(CUSTODIES).forEach((sym, i) => {
    custodyData[CUSTODIES[sym].toBase58()] = decodeAccount(idl, "Custody", infos[i].data);
  });
  const pool = decodeAccount(idl, "Pool", infos[infos.length - 1].data);
  console.log(`  pool AUM: $${usd(pool.aumUsd).toLocaleString()}`);

  const mints = {
    SOL: "So11111111111111111111111111111111111111112",
    ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
    BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  };
  const marks = {};
  for (const [sym, mint] of Object.entries(mints)) {
    const j = await (await fetch(`https://perps-api.jup.ag/v2/market-stats?mint=${mint}`)).json();
    marks[sym] = parseFloat(j.price);
  }
  console.log("  mark prices:", marks);

  const rows = [];
  for (const p of positions) {
    const a = p.account;
    const sym = CUSTODY_SYMBOL[a.custody.toBase58()];
    if (!sym) continue;
    const custody = custodyData[a.custody.toBase58()];
    const collCustody = custodyData[a.collateralCustody.toBase58()];
    if (!custody || !collCustody) continue;
    const liqUsd = usd(liquidationPrice(a, custody, collCustody));
    const entryUsd = usd(a.price);
    const mark = marks[sym];
    const distPct = a.side.variant === "Long" ? ((mark - liqUsd) / mark) * 100 : ((liqUsd - mark) / mark) * 100;
    rows.push({ pubkey: p.pubkey.toBase58(), owner: a.owner.toBase58(), sym, side: a.side.variant.toUpperCase(), sizeUsd: usd(a.sizeUsd), collateralUsd: usd(a.collateralUsd), leverage: usd(a.sizeUsd) / Math.max(usd(a.collateralUsd), 1), entryUsd, liqUsd, mark, distPct });
  }
  console.log(`  rows: ${rows.length}`);
  const oi = {};
  for (const r of rows) { oi[r.sym] = oi[r.sym] || { LONG: 0, SHORT: 0, n: 0 }; oi[r.sym][r.side] += r.sizeUsd; oi[r.sym].n += 1; }
  console.log("  OI by market:", JSON.stringify(oi, null, 2));
  const atRisk = [...rows].sort((a, b) => a.distPct - b.distPct).slice(0, 10);
  console.log("  TOP 10 closest to liquidation:");
  for (const r of atRisk) console.log(`    ${r.sym} ${r.side} ${r.leverage.toFixed(1)}x size $${r.sizeUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })} entry $${r.entryUsd.toFixed(2)} liq $${r.liqUsd.toFixed(2)} mark $${r.mark.toFixed(2)} dist ${r.distPct.toFixed(2)}% owner ${r.owner.slice(0, 6)}…`);
  for (const pct of [1, 2, 5, 10]) {
    const hit = rows.filter((r) => r.distPct <= pct);
    console.log(`  within ${pct}% adverse move: ${hit.length} positions, $${hit.reduce((s, r) => s + r.sizeUsd, 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} size`);
  }
  // sanity: every long liq < entry and every short liq > entry?
  const badLong = rows.filter((r) => r.side === "LONG" && r.liqUsd >= r.entryUsd).length;
  const badShort = rows.filter((r) => r.side === "SHORT" && r.liqUsd <= r.entryUsd).length;
  console.log(`  sanity: longs with liq>=entry: ${badLong}, shorts with liq<=entry: ${badShort}`);
  console.log(`  TOTAL TIME: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
main().catch((e) => { console.error("PROBE FAILED:", e); process.exit(1); });
