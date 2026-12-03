// Chunked snapshot generator — the egress proxy kills very large responses,
// so the position scan is split into 6 chunks (custody x side), each retried.
// Phase 1 per chunk: dataSlice scan (sizeUsd only) -> open pubkeys.
// Phase 2: batch getMultipleAccountsInfo for full position data.
// Run in background: node snapshot-chunked.mjs > snapshot-chunked.log 2>&1
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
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
const CUSTODY_OFFSET = 72;
const SIDE_OFFSET = 152;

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
// Returns { price, zombie }: zombie = accrued fees + minimum margin already
// exceed the collateral, so the position survives only on unrealised PnL
// (verified against Jupiter's own API: our price matches to 0.00% even here).
function liquidationPrice(pos, custody, collCustody) {
  const priceImpactFeeBps = divCeil(pos.sizeUsd * BPS_POWER, custody.pricing.tradeImpactFeeScalar);
  const totalFeeBps = custody.decreasePositionBps + priceImpactFeeBps;
  const closeFeeUsd = (pos.sizeUsd * totalFeeBps) / BPS_POWER;
  const borrowFeeUsd = ((collCustody.fundingRateState.cumulativeInterestRate - pos.cumulativeInterestSnapshot) * pos.sizeUsd) / RATE_POWER;
  const totalFeeUsd = closeFeeUsd + borrowFeeUsd;
  const maxLossUsd = (pos.sizeUsd * BPS_POWER) / custody.pricing.maxLeverage + totalFeeUsd;
  const marginUsd = pos.collateralUsd;
  const zombie = maxLossUsd > marginUsd;
  let diff = zombie ? maxLossUsd - marginUsd : marginUsd - maxLossUsd;
  diff = (diff * pos.price) / pos.sizeUsd;
  const isLong = pos.side.variant === "Long";
  const price = isLong
    ? (zombie ? pos.price + diff : pos.price - diff)
    : (zombie ? pos.price - diff : pos.price + diff);
  return { price, zombie };
}
const usd = (bn) => Number(bn) / 1e6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetry(label, fn, tries = 8) {
  for (let i = 1; i <= tries; i++) {
    try { return await fn(); }
    catch (e) {
      console.log(`  ${label}: attempt ${i} failed (${e.message?.slice(0, 80)})`);
      if (i === tries) throw e;
      await sleep(5000 * i);
    }
  }
}

async function main() {
  const t0 = Date.now();
  const idl = JSON.parse(readFileSync("./src/idl.json", "utf8"));
  const connection = new Connection(RPC, "confirmed");
  const disc = base58encode(createHash("sha256").update("account:Position").digest().subarray(0, 8));

  const openKeys = [];
  const doneChunks = [];
  mkdirSync("snapshot-progress", { recursive: true });
  for (const [sym, custodyPk] of Object.entries(CUSTODIES).slice(0, 3)) {
    for (const [sideName, sideByte] of [["Long", 1], ["Short", 2]]) {
      const label = `${sym}-${sideName}`;
      const progFile = `snapshot-progress/${label}.json`;
      if (existsSync(progFile)) {
        const saved = JSON.parse(readFileSync(progFile, "utf8"));
        console.log(`  chunk ${label}: RESUMED from disk (${saved.length} open)`);
        openKeys.push(...saved.map((s) => new PublicKey(s)));
        doneChunks.push(label);
        continue;
      }
      let scan;
      try {
        scan = await withRetry(label, () =>
          connection.getProgramAccounts(PROGRAM_ID, {
            commitment: "confirmed",
            dataSlice: { offset: SIZE_USD_OFFSET, length: 8 },
            filters: [
              { memcmp: { offset: 0, bytes: disc } },
              { memcmp: { offset: CUSTODY_OFFSET, bytes: custodyPk.toBase58() } },
              { memcmp: { offset: SIDE_OFFSET, bytes: base58encode(Buffer.from([sideByte])) } },
            ],
          })
        );
      } catch (e) {
        console.log(`  chunk ${label}: FAILED after retries, skipped (${e.message?.slice(0, 60)})`);
        continue;
      }
      const open = scan.filter((it) => it.account.data.readBigUInt64LE(0) > 0n).map((it) => it.pubkey);
      console.log(`  chunk ${label}: ${scan.length} accounts, ${open.length} open (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
      writeFileSync(progFile, JSON.stringify(open.map((k) => k.toBase58())));
      openKeys.push(...open);
      doneChunks.push(label);
    }
  }
  console.log(`  TOTAL open positions: ${openKeys.length} (chunks done: ${doneChunks.join(", ") || "none"})`);

  const positions = [];
  const BATCH = 100;
  for (let i = 0; i < openKeys.length; i += BATCH) {
    const batch = openKeys.slice(i, i + BATCH);
    const infos = await withRetry(`batch ${i}`, () => connection.getMultipleAccountsInfo(batch));
    infos.forEach((info, j) => {
      if (info) positions.push({ pubkey: batch[j], account: decodeAccount(idl, "Position", info.data) });
    });
  }
  console.log(`  decoded ${positions.length} positions (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

  const keys = [...Object.values(CUSTODIES), POOL];
  const infos = await connection.getMultipleAccountsInfo(keys);
  const custodyData = {};
  Object.keys(CUSTODIES).forEach((sym, i) => {
    custodyData[CUSTODIES[sym].toBase58()] = decodeAccount(idl, "Custody", infos[i].data);
  });
  const pool = decodeAccount(idl, "Pool", infos[infos.length - 1].data);

  const mints = {
    SOL: "So11111111111111111111111111111111111111112",
    ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
    BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  };
  const marks = {};
  for (const [sym, mint] of Object.entries(mints)) {
    const j = await (await fetch(`https://perps-api.jup.ag/v2/market-stats?mint=${mint}`)).json();
    marks[sym] = { price: parseFloat(j.price), change24h: parseFloat(j.priceChange24H), high24h: parseFloat(j.priceHigh24H), low24h: parseFloat(j.priceLow24H), volume24h: parseFloat(j.volume) };
  }

  const rows = [];
  for (const p of positions) {
    const a = p.account;
    if (a.sizeUsd === 0n) continue; // closed between scan and fetch
    const sym = CUSTODY_SYMBOL[a.custody.toBase58()];
    if (!sym) continue;
    const custody = custodyData[a.custody.toBase58()];
    const collCustody = custodyData[a.collateralCustody.toBase58()];
    if (!custody || !collCustody) continue;
    const { price: liqRaw, zombie } = liquidationPrice(a, custody, collCustody);
    const liqUsd = usd(liqRaw);
    const entryUsd = usd(a.price);
    const mark = marks[sym].price;
    const distPct = a.side.variant === "Long" ? ((mark - liqUsd) / mark) * 100 : ((liqUsd - mark) / mark) * 100;
    rows.push({
      pk: p.pubkey.toBase58(), owner: a.owner.toBase58(), sym,
      side: a.side.variant === "Long" ? "long" : "short",
      sizeUsd: +usd(a.sizeUsd).toFixed(2), collUsd: +usd(a.collateralUsd).toFixed(2),
      lev: +(usd(a.sizeUsd) / Math.max(usd(a.collateralUsd), 1)).toFixed(2),
      entry: +entryUsd.toFixed(4), liq: +liqUsd.toFixed(4), zombie, mark: +mark.toFixed(4),
      dist: +distPct.toFixed(2),
      pnl: +((a.side.variant === "Long" ? (mark - entryUsd) : (entryUsd - mark)) * usd(a.sizeUsd) / entryUsd).toFixed(2),
      openTime: Number(a.openTime),
    });
  }
  rows.sort((a, b) => b.sizeUsd - a.sizeUsd);
  const badLong = rows.filter((r) => r.side === "long" && r.liq >= r.entry).length;
  const badShort = rows.filter((r) => r.side === "short" && r.liq <= r.entry).length;
  console.log(`  rows: ${rows.length}, sanity badLong=${badLong} badShort=${badShort}`);

  const custodyParams = {};
  for (const sym of ["SOL", "ETH", "BTC"]) {
    const c = custodyData[CUSTODIES[sym].toBase58()];
    custodyParams[sym] = {
      maxLeverage: Number(c.pricing.maxLeverage),
      decreasePositionBps: Number(c.decreasePositionBps),
      tradeImpactFeeScalar: Number(c.pricing.tradeImpactFeeScalar),
    };
  }
  const snap = {
    generatedAt: new Date().toISOString(),
    coverage: doneChunks,
    poolAumUsd: +usd(pool.aumUsd).toFixed(2),
    custodyParams,
    marks,
    positions: rows,
  };
  mkdirSync("app/public/data", { recursive: true });
  writeFileSync("app/public/data/snapshot.json", JSON.stringify(snap));
  const sampleOwners = [...new Set(rows.slice(0, 200).map((r) => r.owner))].slice(0, 10);
  writeFileSync("sample-owners.json", JSON.stringify(sampleOwners, null, 2));
  console.log(`  snapshot written: ${rows.length} positions, ${(JSON.stringify(snap).length / 1024).toFixed(0)} KB`);
  console.log(`  sample owners: ${sampleOwners.join(", ")}`);
  console.log(`  TOTAL TIME: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
main().catch((e) => { console.error("SNAPSHOT FAILED:", e); process.exit(1); });
