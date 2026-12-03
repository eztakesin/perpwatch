// Shared types for PerpWatch.
export type MarketSymbol = "SOL" | "ETH" | "BTC";
export type Side = "long" | "short";

export interface SnapshotPosition {
  pk: string; // position account pubkey
  owner: string; // wallet pubkey
  sym: MarketSymbol;
  side: Side;
  sizeUsd: number;
  collUsd: number;
  lev: number;
  entry: number;
  liq: number;
  mark: number; // mark at snapshot time
  dist: number; // distance % at snapshot time
  pnl: number; // unrealised pnl USD at snapshot time
  zombie?: boolean; // true when accrued fees + min margin already exceed collateral:
  // the position survives only on unrealised PnL; its liquidation price sits
  // on the "wrong" side of entry (verified vs Jupiter's own API to 0.00%)
  openTime: number; // unix seconds
}

export interface MarketStats {
  price: number;
  change24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
}

export interface Snapshot {
  generatedAt: string;
  coverage?: string[]; // chunks included, e.g. ["SOL-Long", ...]
  poolAumUsd: number;
  custodyParams?: Record<MarketSymbol, { maxLeverage: number; decreasePositionBps: number; tradeImpactFeeScalar: number }>;
  marks: Record<MarketSymbol, MarketStats>;
  positions: SnapshotPosition[];
}

export interface JupiterPosition {
  asset: string;
  assetMint: string;
  collateralToken: string;
  positionPubkey: string;
  side: "long" | "short";
  leverage: string;
  sizeUsd: string;
  sizeTokenAmount: string;
  collateralUsd: string;
  valueUsd: string;
  entryPriceUsd: string;
  markPriceUsd: string;
  liquidationPriceUsd: string;
  openFeesUsd: string;
  closeFeesUsd: string;
  borrowFeesUsd: string;
  totalFeesUsd: string;
  pnlBeforeFeesUsd: string;
  pnlBeforeFeesPct: string;
  pnlAfterFeesUsd: string;
  pnlAfterFeesPct: string;
  createdTime: number;
  updatedTime: number;
  tpslRequests: Array<{ requestType: string; triggerPriceUsd: string; entirePosition: boolean }>;
}

export interface CustodyParamsLive {
  maxLeverage: number; // raw u64 (leverage x 10,000)
  decreasePositionBps: number;
  tradeImpactFeeScalar: number; // raw u64
  cumulativeInterestRate: number; // raw u128 -> Number (fits: ~1e9)
}
