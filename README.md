# PerpWatch — Jupiter Perps Liquidation Radar

Live liquidation radar for **Jupiter Perpetuals** on Solana: every open position's
liquidation price, its distance to liquidation, and where liquidations cluster
if the market moves. Read-only, no wallet connection, no sign-up.

Built for the **Solana Foundation Perps and Prediction Markets hackathon**
(Dec 2026, $50,000 main track). Submission deadline: Dec 8, 21:00 UTC.

## What it does

- **Market radar** — all open Jupiter Perps positions (SOL/ETH/BTC), ranked by
  distance to liquidation, with live mark prices. Filter by market, side, and
  distance; sort by risk or size.
- **Liquidation map** — how much size liquidates at each 1% price band below
  (longs) and above (shorts) the current mark. The "where does the cascade
  start" view.
- **Wallet watch** — paste any Solana wallet; shows its live positions with
  liquidation prices computed by **Jupiter's own API**, plus our engine's
  independent recomputation from live on-chain custody parameters, so you can
  see whether the two agree.
- **What-if calculator** — price your own liquidation before opening a
  position, using live on-chain custody parameters (max leverage, close fee,
  price-impact scalar) and accrued borrow fees.

## Data sources (all public, no keys)

| Data | Source | Freshness |
|---|---|---|
| Open positions + liquidation prices (radar) | On-chain `Position` accounts of the Jupiter Perpetuals program (`PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu`), decoded with the program's public Anchor IDL, precomputed into `app/public/data/snapshot.json` | Every 15 min (GitHub Actions) |
| Mark prices, 24h stats | Jupiter public API `perps-api.jup.ag/v2/market-stats` | Every 30 s, live |
| Wallet positions + Jupiter's liquidation prices | Jupiter public API `perps-api.jup.ag/v2/positions` | On demand |
| Custody params, JLP pool AUM | Live on-chain reads via public Solana RPC (6 accounts, one batch call) | Every 60 s, live |

## Why a snapshot?

The Jupiter Perpetuals program owns ~893,000 `Position` accounts (most are
closed positions that were never reclaimed on-chain); ~5,400 are open. A full
`getProgramAccounts` scan is ~200 MB and takes ~2 minutes even on a good RPC
— far too heavy for a browser. So the scan runs on a schedule
(`scripts/refresh-snapshot.mjs`, GitHub Actions every 15 min) and the
dashboard reads the compact result (~1 MB). Live prices are still fetched
live in the browser, and distances are recomputed against the live mark.

## Liquidation math

Jupiter's published formula (from the program's public IDL examples):

```
priceImpactFeeBps = ceil(sizeUsd * 10000 / tradeImpactFeeScalar)
totalFeeBps       = decreasePositionBps + priceImpactFeeBps
closeFeeUsd       = sizeUsd * totalFeeBps / 10000
borrowFeeUsd      = (currentCumulativeRate - snapshot) * sizeUsd / 1e9
maxLossUsd        = sizeUsd * 10000 / maxLeverage + closeFeeUsd + borrowFeeUsd
maxPriceDiff      = |maxLossUsd - collateralUsd| * entryPrice / sizeUsd
long:  liq = entry - diff (normally; + if under-collateralised)
short: liq = entry + diff (normally; - if under-collateralised)
```

Live custody parameters (read from chain 2026-12-03): max leverage 500x on all
three markets, close fee 6 bps, trade-impact scalars SOL 3.75e15 / ETH 7.5e15 /
BTC 1.5e16. The engine is unit-tested (`app/src/risk.test.ts`, 11 tests) and
cross-checked against Jupiter's own `liquidationPriceUsd` in the wallet view.

## Scope and honesty

- **Off-chain, read-only analytics.** No trades, no funds, no wallet
  connection, no signatures. Not financial advice.
- **Jupiter Perpetuals only (SOL/ETH/BTC).** Drift is excluded: its program
  has been paused since the April 2026 exploit and its data APIs
  (`data.api.drift.trade`, `dlob.drift.trade`) no longer resolve. We verified
  this live rather than shipping a dead integration.
- **No Solana on-chain development is claimed.** The author has no production
  Solana program experience; this project is off-chain tooling that reads
  public Solana state.
- The PREDICT Spark sponsor bounty ($1,000) is **not** pursued: it requires
  the pm-AMM as a core part of the product plus real on-chain traction
  (users/trades/volume), which an analytics dashboard cannot credibly claim.

## Run it

```bash
# app
cd app && npm install && npm run dev      # dev server
npm run build && npm run preview          # production build

# tests
npm test

# regenerate the snapshot (takes ~3-5 min; chunked + resumable)
node scripts/refresh-snapshot.mjs
```

## Layout

- `app/` — Vite + TypeScript dashboard (no framework)
  - `src/risk.ts` — liquidation engine + formatting
  - `src/idl-decode.ts` — IDL-driven Borsh decoder (browser-safe, no Anchor)
  - `src/solana.ts` — live custody/pool reads via public RPC
  - `src/jupiter.ts` — Jupiter public REST API client
  - `src/idl.json` — Jupiter Perpetuals program IDL (public interface spec)
  - `public/data/snapshot.json` — precomputed open positions (generated)
- `scripts/refresh-snapshot.mjs` — snapshot generator (also the Actions job)
- `.github/workflows/refresh-snapshot.yml` — refresh every 15 min
- `decode.mjs`, `probe*.mjs`, `snapshot*.mjs`, `custody-print.mjs` — build-time
  probes used to verify data sources (not part of the shipped app)
