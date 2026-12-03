// Probe: fetch ALL open Jupiter Perps positions on-chain via public RPC,
// decode with the Anchor IDL, and compute liquidation prices.
// This validates the data pipeline for the PerpWatch dashboard.
// Reference for the liquidation formula: Jupiter's public IDL examples
// (julianfssen/jupiter-perps-anchor-idl-parsing, get-liquidation-price.ts).
// This probe is my own code; the formula is the program's published math.
import { Connection, PublicKey } from "@solana/web3.js";
import { AnchorProvider, Program, Wallet, BN } from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { readFileSync } from "fs";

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
// custody pubkey -> market symbol (position.custody tells the traded market)
const CUSTODY_SYMBOL = {
  "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz": "SOL",
  "AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn": "ETH",
  "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm": "BTC",
};
const BPS_POWER = new BN(10_000);
const RATE_POWER = new BN(1_000_000_000);
const USDC_DECIMALS = 6;

const divCeil = (a, b) => {
  const dm = a.divmod(b);
  if (dm.mod.isZero()) return dm.div;
  return dm.div.isNeg() ? dm.div.subn(1) : dm.div.addn(1);
};

// Jupiter perps liquidation price (program's published math).
// All money values are BN with 6 decimals (USDC); price is BN with 6 decimals.
function liquidationPrice(pos, custody, collateralCustody) {
  const priceImpactFeeBps = divCeil(
    pos.sizeUsd.mul(BPS_POWER),
    custody.pricing.tradeImpactFeeScalar
  );
  const totalFeeBps = custody.decreasePositionBps.add(priceImpactFeeBps);
  const closeFeeUsd = pos.sizeUsd.mul(totalFeeBps).div(BPS_POWER);
  const borrowFeeUsd = collateralCustody.fundingRateState.cumulativeInterestRate
    .sub(pos.cumulativeInterestSnapshot)
    .mul(pos.sizeUsd)
    .div(RATE_POWER);
  const totalFeeUsd = closeFeeUsd.add(borrowFeeUsd);
  const maxLossUsd = pos.sizeUsd
    .mul(BPS_POWER)
    .div(custody.pricing.maxLeverage)
    .add(totalFeeUsd);
  const marginUsd = pos.collateralUsd;
  let maxPriceDiff = maxLossUsd.sub(marginUsd).abs();
  maxPriceDiff = maxPriceDiff.mul(pos.price).div(pos.sizeUsd);
  if (pos.side.long) {
    return maxLossUsd.gt(marginUsd)
      ? pos.price.add(maxPriceDiff)
      : pos.price.sub(maxPriceDiff);
  }
  return maxLossUsd.gt(marginUsd)
    ? pos.price.sub(maxPriceDiff)
    : pos.price.add(maxPriceDiff);
}

const usd = (bn, decimals = USDC_DECIMALS) =>
  Number(bn.toString()) / 10 ** decimals;

async function main() {
  const t0 = Date.now();
  const connection = new Connection(RPC, "confirmed");
  const idl = JSON.parse(readFileSync("./src/idl.json", "utf8"));
  idl.address = PROGRAM_ID.toBase58(); // anchor 0.32 reads program id from idl.address
  const provider = new AnchorProvider(
    connection,
    new Wallet(Keypair.generate()),
    AnchorProvider.defaultOptions()
  );
  const program = new Program(idl, provider);

  console.log("fetching all Position accounts via getProgramAccounts...");
  const gpa = await connection.getProgramAccounts(PROGRAM_ID, {
    commitment: "confirmed",
    filters: [{ memcmp: program.coder.accounts.memcmp("position") }],
  });
  console.log(`  got ${gpa.length} Position accounts in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const positions = gpa
    .map((item) => ({
      pubkey: item.pubkey,
      account: program.coder.accounts.decode("position", item.account.data),
    }))
    .filter((p) => p.account.sizeUsd.gtn(0));
  console.log(`  open positions (sizeUsd > 0): ${positions.length}`);

  // Custodies + pool in one batch
  const keys = [...Object.values(CUSTODIES), POOL];
  const infos = await connection.getMultipleAccountsInfo(keys);
  const custodyData = {};
  Object.keys(CUSTODIES).forEach((sym, i) => {
    custodyData[CUSTODIES[sym].toBase58()] = program.coder.accounts.decode(
      "custody",
      infos[i].data
    );
  });
  const pool = program.coder.accounts.decode("pool", infos[infos.length - 1].data);
  console.log(`  pool AUM: $${usd(pool.aumUsd).toLocaleString()}  longOi: $${usd(pool.longPositions).toLocaleString()}? (raw fields vary)`);

  // Mark prices from Jupiter's public market-stats API
  const mints = {
    SOL: "So11111111111111111111111111111111111111112",
    ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
    BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  };
  const marks = {};
  for (const [sym, mint] of Object.entries(mints)) {
    const r = await fetch(`https://perps-api.jup.ag/v2/market-stats?mint=${mint}`);
    const j = await r.json();
    marks[sym] = parseFloat(j.price);
  }
  console.log("  mark prices:", marks);

  // Compute liquidation prices + distance for every open position
  const rows = [];
  for (const p of positions) {
    const a = p.account;
    const sym = CUSTODY_SYMBOL[a.custody.toBase58()];
    if (!sym) continue; // skip non SOL/ETH/BTC (shouldn't happen)
    const custody = custodyData[a.custody.toBase58()];
    const collCustody = custodyData[a.collateralCustody.toBase58()];
    if (!custody || !collCustody) continue;
    const liq = liquidationPrice(a, custody, collCustody);
    const liqUsd = usd(liq);
    const entryUsd = usd(a.price);
    const mark = marks[sym];
    const distPct = a.side.long
      ? ((mark - liqUsd) / mark) * 100
      : ((liqUsd - mark) / mark) * 100;
    rows.push({
      pubkey: p.pubkey.toBase58(),
      owner: a.owner.toBase58(),
      sym,
      side: a.side.long ? "LONG" : "SHORT",
      sizeUsd: usd(a.sizeUsd),
      collateralUsd: usd(a.collateralUsd),
      leverage: usd(a.sizeUsd) / Math.max(usd(a.collateralUsd), 1),
      entryUsd,
      liqUsd,
      mark,
      distPct,
    });
  }
  console.log(`  positions with computed liq price: ${rows.length}`);

  // Aggregate OI
  const oi = {};
  for (const r of rows) {
    oi[r.sym] = oi[r.sym] || { LONG: 0, SHORT: 0, n: 0 };
    oi[r.sym][r.side] += r.sizeUsd;
    oi[r.sym].n += 1;
  }
  console.log("  OI by market (USD):", JSON.stringify(oi, null, 2));

  // Nearest to liquidation
  const atRisk = [...rows].sort((a, b) => a.distPct - b.distPct).slice(0, 10);
  console.log("  TOP 10 closest to liquidation:");
  for (const r of atRisk) {
    console.log(
      `    ${r.sym} ${r.side} ${r.leverage.toFixed(1)}x size $${r.sizeUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })} entry $${r.entryUsd.toFixed(2)} liq $${r.liqUsd.toFixed(2)} mark $${r.mark.toFixed(2)} dist ${r.distPct.toFixed(2)}% owner ${r.owner.slice(0, 6)}…`
    );
  }

  // Liquidation clusters: positions that would liquidate on a 1/2/5% adverse move
  for (const pct of [1, 2, 5, 10]) {
    const n = rows.filter((r) => r.distPct <= pct).length;
    const usdSum = rows.filter((r) => r.distPct <= pct).reduce((s, r) => s + r.sizeUsd, 0);
    console.log(`  within ${pct}% move: ${n} positions, $${usdSum.toLocaleString(undefined, { maximumFractionDigits: 0 })} size`);
  }
  console.log(`  total time: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((e) => {
  console.error("PROBE FAILED:", e);
  process.exit(1);
});
