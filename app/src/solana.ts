// Live on-chain reads for PerpWatch: Custody + Pool accounts via public RPC.
// These are tiny reads (6 accounts in one batch) — nothing like the full
// position scan, which is why they run live in the browser while the market
// radar reads the precomputed snapshot.
// Program: Jupiter Perpetuals PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu
import { Connection, PublicKey } from "@solana/web3.js";
import { decodeAccount } from "./idl-decode";
import type { CustodyParamsLive, MarketSymbol } from "./types";
import idl from "./idl.json";

// Public RPC endpoints that accept browser (Origin-header) POSTs.
// api.mainnet-beta.solana.com 403s cross-origin browser POSTs, so the
// browser uses PublicNode first and falls back to mainnet-beta (which works
// from Node / non-browser contexts).
const RPC_URLS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];
const POOL = new PublicKey("5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq");

export const CUSTODY_PUBKEYS: Record<MarketSymbol, PublicKey> = {
  SOL: new PublicKey("7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz"),
  ETH: new PublicKey("AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn"),
  BTC: new PublicKey("5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm"),
};
const USDC_CUSTODY = new PublicKey("G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa");
const USDT_CUSTODY = new PublicKey("4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk");

export interface ChainState {
  poolAumUsd: number;
  custody: Record<MarketSymbol, CustodyParamsLive>;
  fetchedAt: string;
}

export async function fetchChainState(): Promise<ChainState> {
  let lastErr: unknown = null;
  for (const rpcUrl of RPC_URLS) {
    try {
      return await fetchChainStateFrom(rpcUrl);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function fetchChainStateFrom(rpcUrl: string): Promise<ChainState> {
  const connection = new Connection(rpcUrl, "confirmed");
  const keys = [
    CUSTODY_PUBKEYS.SOL,
    CUSTODY_PUBKEYS.ETH,
    CUSTODY_PUBKEYS.BTC,
    USDC_CUSTODY,
    USDT_CUSTODY,
    POOL,
  ];
  const infos = await connection.getMultipleAccountsInfo(keys);
  if (!infos[5]) throw new Error("pool account not found");
  const custody: Record<string, CustodyParamsLive> = {};
  (["SOL", "ETH", "BTC"] as MarketSymbol[]).forEach((sym, i) => {
    const info = infos[i];
    if (!info) throw new Error(`custody ${sym} not found`);
    const c = decodeAccount(idl, "Custody", info.data);
    custody[sym] = {
      // u64 -> Number: maxLeverage ~5e6 exact; scalar ~1.5e16 loses integer
      // precision but keeps ~15 significant digits — far more than the fee
      // formula needs (result is in basis points).
      maxLeverage: Number(c.pricing.maxLeverage),
      decreasePositionBps: Number(c.decreasePositionBps),
      tradeImpactFeeScalar: Number(c.pricing.tradeImpactFeeScalar),
      cumulativeInterestRate: Number(c.fundingRateState.cumulativeInterestRate),
    };
  });
  const pool = decodeAccount(idl, "Pool", infos[5].data);
  return {
    poolAumUsd: Number(pool.aumUsd) / 1e6,
    custody: custody as Record<MarketSymbol, CustodyParamsLive>,
    fetchedAt: new Date().toISOString(),
  };
}
