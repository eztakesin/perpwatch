// PerpWatch risk engine — Jupiter Perps liquidation math, number-based.
//
// This implements the Jupiter Perpetuals program's published liquidation
// formula (see Jupiter's public IDL examples: get-liquidation-price.ts).
// Units: all money values in USD (floats), prices in USD per token.
//
//   priceImpactFeeBps = ceil(sizeUsd * 10000 / tradeImpactFeeScalar)
//   totalFeeBps       = decreasePositionBps + priceImpactFeeBps
//   closeFeeUsd       = sizeUsd * totalFeeBps / 10000
//   borrowFeeUsd      = (currentCumulativeRate - snapshot) * sizeUsd / 1e9
//   totalFeeUsd       = closeFeeUsd + borrowFeeUsd
//   maxLossUsd        = sizeUsd * 10000 / maxLeverage + totalFeeUsd
//   maxPriceDiff      = |maxLossUsd - collateralUsd| * entryPrice / sizeUsd
//   long:  liq = maxLoss > collateral ? entry + diff : entry - diff
//   short: liq = maxLoss > collateral ? entry - diff : entry + diff
//
// In practice an open position's collateral exceeds size/maxLeverage + fees,
// so a long liquidates BELOW its entry and a short ABOVE it. The other
// branch only matters for degenerate (under-collateralised) states.
//
// Precision: float64 is used deliberately. Position sizes are at most ~1e8
// USD and prices ~1e5; float64 carries ~15-16 significant digits, so the
// liquidation price is accurate to far below a cent. The on-chain reference
// implementation uses u64/u128 integers; this engine is validated against
// Jupiter's own /v2/positions liquidationPriceUsd (see cross-check notes in
// STATUS.md), not against the integer implementation bit-for-bit.

export type Side = "long" | "short";

export interface CustodyParams {
  /** maxLeverage raw u64 from custody.pricing. Units: leverage x 10,000
   *  (live values Dec 2026: 5,000,000 = 500x on SOL/ETH/BTC). */
  maxLeverage: number;
  /** decreasePositionBps from custody (basis points, live: 6 = 0.06%) */
  decreasePositionBps: number;
  /** tradeImpactFeeScalar raw u64 from custody.pricing
   *  (live Dec 2026: SOL 3.75e15, ETH 7.5e15, BTC 1.5e16). */
  tradeImpactFeeScalar: number;
}

export interface LiqInputs {
  entryPrice: number; // USD per token
  sizeUsd: number; // notional USD
  collateralUsd: number; // USD collateral
  side: Side;
  custody: CustodyParams;
  /** accrued borrow fees in USD (default 0 = fresh position) */
  borrowFeeUsd?: number;
}

export function liquidationPrice(inp: LiqInputs): number {
  const { entryPrice, sizeUsd, collateralUsd, side, custody } = inp;
  if (sizeUsd <= 0 || entryPrice <= 0) return NaN;
  const borrowFeeUsd = inp.borrowFeeUsd ?? 0;
  const priceImpactFeeBps = Math.ceil(
    (sizeUsd * 1e6 * 10000) / custody.tradeImpactFeeScalar
  );
  const totalFeeBps = custody.decreasePositionBps + priceImpactFeeBps;
  const closeFeeUsd = (sizeUsd * totalFeeBps) / 10000;
  const totalFeeUsd = closeFeeUsd + borrowFeeUsd;
  const maxLossUsd = (sizeUsd * 10000) / custody.maxLeverage + totalFeeUsd;
  const diff =
    (Math.abs(maxLossUsd - collateralUsd) * entryPrice) / sizeUsd;
  if (side === "long") {
    return maxLossUsd > collateralUsd ? entryPrice + diff : entryPrice - diff;
  }
  return maxLossUsd > collateralUsd ? entryPrice - diff : entryPrice + diff;
}

/** Distance from the mark price to the liquidation price, in percent.
 *  Positive = still alive; 0 = at liquidation; negative = already liquidatable. */
export function distancePct(mark: number, liq: number, side: Side): number {
  if (mark <= 0) return NaN;
  return side === "long"
    ? ((mark - liq) / mark) * 100
    : ((liq - mark) / mark) * 100;
}

/** Unrealised PnL in USD (before fees) for a position at the mark price. */
export function unrealisedPnl(
  entry: number,
  mark: number,
  sizeUsd: number,
  side: Side
): number {
  if (entry <= 0) return 0;
  const move = side === "long" ? mark - entry : entry - mark;
  return (move * sizeUsd) / entry;
}

/** Leverage implied by size / collateral. */
export function leverage(sizeUsd: number, collateralUsd: number): number {
  if (collateralUsd <= 0) return Infinity;
  return sizeUsd / collateralUsd;
}

/** Margin health 0..1+: collateral relative to the loss that would liquidate.
 *  1.0 = exactly at the liquidation boundary; higher = safer. */
export function marginHealth(
  inp: LiqInputs
): number {
  const { sizeUsd, collateralUsd, custody } = inp;
  const borrowFeeUsd = inp.borrowFeeUsd ?? 0;
  const priceImpactFeeBps = Math.ceil(
    (sizeUsd * 1e6 * 10000) / custody.tradeImpactFeeScalar
  );
  const totalFeeBps = custody.decreasePositionBps + priceImpactFeeBps;
  const closeFeeUsd = (sizeUsd * totalFeeBps) / 10000;
  const maxLossUsd =
    (sizeUsd * 10000) / custody.maxLeverage + closeFeeUsd + borrowFeeUsd;
  if (maxLossUsd <= 0) return Infinity;
  return collateralUsd / maxLossUsd;
}

// ---------- formatting ----------
export function fmtUsd(n: number, dp = 2): string {
  if (!isFinite(n)) return "—";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
export function fmtUsdCompact(n: number): string {
  if (!isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return "$" + (n / 1e3).toFixed(1) + "k";
  return fmtUsd(n, 0);
}
export function fmtPrice(n: number): string {
  if (!isFinite(n)) return "—";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}
export function fmtPct(n: number, dp = 2): string {
  if (!isFinite(n)) return "—";
  return n.toFixed(dp) + "%";
}
export function shortAddr(addr: string): string {
  if (addr.length <= 10) return addr;
  return addr.slice(0, 4) + "…" + addr.slice(-4);
}
