// Tests for the PerpWatch risk engine.
// Golden values use LIVE custody params read from chain on 2026-12-03:
//   SOL: maxLeverage 5,000,000 (= 500x), tradeImpactFeeScalar 3.75e15,
//        decreasePositionBps 6.
// Golden case (hand-computed, see risk.ts formula):
//   long, entry $66.65, size $100,000, collateral $10,000 (10x), borrow fee $0
//   priceImpactFeeBps = ceil(1e11*1e4/3.75e15) = 1
//   closeFee = $100,000 * 7bps = $70
//   maxLoss = $100,000*10000/5,000,000 + $70 = $270
//   diff = ($10,000-$270) * $66.65/$100,000 = $6.485045
//   liq = $66.65 - $6.485045 = $60.164955
import { describe, it, expect } from "vitest";
import { liquidationPrice, distancePct, unrealisedPnl, leverage, marginHealth, } from "./risk";
const SOL = {
    maxLeverage: 5_000_000,
    decreasePositionBps: 6,
    tradeImpactFeeScalar: 3.75e15,
};
describe("liquidationPrice", () => {
    it("golden: 10x SOL long liquidates ~$60.16", () => {
        const liq = liquidationPrice({
            entryPrice: 66.65,
            sizeUsd: 100_000,
            collateralUsd: 10_000,
            side: "long",
            custody: SOL,
        });
        expect(liq).toBeCloseTo(60.164955, 2);
    });
    it("golden: same position short liquidates ~$73.13", () => {
        const liq = liquidationPrice({
            entryPrice: 66.65,
            sizeUsd: 100_000,
            collateralUsd: 10_000,
            side: "short",
            custody: SOL,
        });
        expect(liq).toBeCloseTo(73.134955, 2);
    });
    it("long always liquidates below entry, short above", () => {
        for (const lev of [2, 5, 10, 25, 50]) {
            const size = 100_000;
            const coll = size / lev;
            const longLiq = liquidationPrice({ entryPrice: 100, sizeUsd: size, collateralUsd: coll, side: "long", custody: SOL });
            const shortLiq = liquidationPrice({ entryPrice: 100, sizeUsd: size, collateralUsd: coll, side: "short", custody: SOL });
            expect(longLiq).toBeLessThan(100);
            expect(shortLiq).toBeGreaterThan(100);
        }
    });
    it("higher leverage pulls liquidation closer to entry", () => {
        const liq5 = liquidationPrice({ entryPrice: 100, sizeUsd: 100_000, collateralUsd: 20_000, side: "long", custody: SOL });
        const liq20 = liquidationPrice({ entryPrice: 100, sizeUsd: 100_000, collateralUsd: 5_000, side: "long", custody: SOL });
        expect(liq20).toBeGreaterThan(liq5); // closer to entry from below
        expect(liq5).toBeLessThan(100);
    });
    it("more collateral pushes liquidation further away", () => {
        const a = liquidationPrice({ entryPrice: 100, sizeUsd: 100_000, collateralUsd: 10_000, side: "long", custody: SOL });
        const b = liquidationPrice({ entryPrice: 100, sizeUsd: 100_000, collateralUsd: 50_000, side: "long", custody: SOL });
        expect(b).toBeLessThan(a);
    });
    it("accrued borrow fees pull liquidation closer", () => {
        const fresh = liquidationPrice({ entryPrice: 100, sizeUsd: 100_000, collateralUsd: 10_000, side: "long", custody: SOL, borrowFeeUsd: 0 });
        const aged = liquidationPrice({ entryPrice: 100, sizeUsd: 100_000, collateralUsd: 10_000, side: "long", custody: SOL, borrowFeeUsd: 500 });
        expect(aged).toBeGreaterThan(fresh);
    });
    it("returns NaN for nonsense inputs", () => {
        expect(liquidationPrice({ entryPrice: 0, sizeUsd: 1000, collateralUsd: 100, side: "long", custody: SOL })).toBeNaN();
    });
});
describe("distancePct / pnl / leverage / health", () => {
    it("distance: long 10% below liq at mark", () => {
        expect(distancePct(100, 90, "long")).toBeCloseTo(10, 9);
        expect(distancePct(100, 110, "short")).toBeCloseTo(10, 9);
        expect(distancePct(100, 100, "long")).toBeCloseTo(0, 9);
    });
    it("unrealised pnl signs", () => {
        expect(unrealisedPnl(100, 110, 10_000, "long")).toBeCloseTo(1000, 9);
        expect(unrealisedPnl(100, 110, 10_000, "short")).toBeCloseTo(-1000, 9);
        expect(unrealisedPnl(100, 90, 10_000, "short")).toBeCloseTo(1000, 9);
    });
    it("leverage is size/collateral", () => {
        expect(leverage(100_000, 10_000)).toBe(10);
    });
    it("margin health > 1 for a safe position, ~1 at the edge", () => {
        const safe = marginHealth({ entryPrice: 66.65, sizeUsd: 100_000, collateralUsd: 10_000, side: "long", custody: SOL });
        expect(safe).toBeGreaterThan(1);
        // collateral exactly equal to max loss => health 1
        const edge = marginHealth({ entryPrice: 66.65, sizeUsd: 100_000, collateralUsd: 270, side: "long", custody: SOL });
        expect(edge).toBeCloseTo(1, 6);
    });
});
