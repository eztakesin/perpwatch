# PerpWatch — build status (2026-12-03, ~14:40 NPT)

## What it is
**PerpWatch** — Jupiter Perps liquidation radar. Off-chain, read-only analytics
dashboard: every open Jupiter Perpetuals position, its liquidation price,
distance to liquidation, and liquidation clusters. No wallet connection, no
sign-up, no trades, no funds.

Hackathon: Solana Foundation **Perps and Prediction Markets**, main track
$50,000. Submission deadline **Dec 8, 21:00 UTC** (Dec 9, 02:45 Kathmandu).
Judging to Dec 15. Product answers the judging question directly: "could this
be a real product people actually use?" — perps traders check liquidation
levels daily; this is the Solana-native version of a Coinglass-style
liquidation map, built on public on-chain state.

## Status: WORKING PRODUCT, VERIFIED END-TO-END
- App builds clean (`tsc` + `vite build`, 324 KB JS / 82 KB gzip).
- 11/11 risk-engine unit tests pass (`app/src/risk.test.ts`).
- Snapshot: 5,447 open positions (generated 2026-12-03 08:34 UTC), 71 zombies.
- Live browser test (Playwright, real data): market cards, radar table,
  liquidation map, wallet lookup, calculator all render and compute correctly.
  Status line: "live prices ✓ · on-chain custody ✓".

## Stack decision (why TypeScript, not Rust)
Dawei's strength is Rust, but no Rust toolchain is installed on this machine
and the deliverable is a web dashboard whose hard parts are (a) decoding
Anchor accounts and (b) calling public REST/RPC endpoints — both are TS-native
here. The risk engine is a clean, unit-tested TS module. A Rust backend would
have added deployment complexity with no judging benefit (judges score the
product, not the language). The engine math is Jupiter's published formula;
language doesn't change correctness.

## Data sources — all verified live, no keys
| Data | Source | Evidence |
|---|---|---|
| Open positions | On-chain `Position` accounts, program `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` (verified executable, BPFLoaderUpgradeable) | 892,892 Position accounts; 5,447 open |
| Position decoding | Public Anchor IDL (`src/idl.json`) + hand-rolled Borsh decoder (`decode.mjs` / `src/idl-decode.ts`) — the published IDL is old-format, anchor 0.32 rejects it (`IdlError: Type not found: params`), so no Anchor dep | Pool decoded: name "Pool", AUM $640M ✓ |
| Mark prices | Jupiter public API `perps-api.jup.ag/v2/market-stats` (no key, CORS `*`) | SOL $66.72, ETH $1,573, BTC $56,015 live |
| Wallet positions + Jupiter's liq prices | Jupiter public API `perps-api.jup.ag/v2/positions?walletAddress=` (no key) | Real positions fetched in browser test |
| Custody params + pool AUM | Live on-chain via public RPC (6 accounts, 1 batch) | maxLev 5,000,000 (=500x), close fee 6 bps, scalars SOL 3.75e15 / ETH 7.5e15 / BTC 1.5e16 |
| RPC for browsers | `solana-rpc.publicnode.com` (primary) — `api.mainnet-beta.solana.com` **403s browser POSTs with an Origin header** (verified twice); PublicNode returns 200. App tries PublicNode first, falls back to mainnet-beta. | curl-verified |

## Key pivots (decisions with evidence)
1. **Drift is DEAD — excluded.** Drift's program is paused since the
   2026-04-01 $285M exploit; `data.api.drift.trade` and `dlob.drift.trade`
   do not resolve (verified: curl 000 + three independent sources incl. a
   Superteam skill crawled Dec 2). Any Drift integration would be a dead demo.
   Jupiter Perps is the live venue instead.
2. **Wrong program ID in search results.** Multiple sources cite Jupiter
   Perps program `...BS2verr` — that address is NOT a program on-chain.
   The real ID is `...BS2qQJu` (verified executable via getAccountInfo).
3. **Full scan is too heavy for a browser** (~893k accounts, ~200 MB, ~130 s).
   Solution: precomputed snapshot (`app/public/data/snapshot.json`, 1.5 MB),
   refreshed every 15 min by GitHub Actions (`.github/workflows/`). Live
   prices still refresh every 30 s in the browser; distances recompute against
   the live mark. The egress proxy kills very large responses intermittently,
   so the generator scans in 6 chunks (custody × side) with resume-from-disk
   and retries (`scripts/refresh-snapshot.mjs`).
4. **"Zombie" positions are real (71 found).** Positions whose accrued borrow
   fees + minimum margin already exceed collateral — alive only on unrealised
   PnL, liquidation price on the "wrong" side of entry (e.g. SOL short from
   $251.91, borrow $21,540 > collateral $12,763). Initially suspected a
   formula bug; cross-checked 5/5 against Jupiter's own API — **0.00% delta**.
   The dashboard flags them with 🧟. This is a genuine insight, not a bug.
5. **PREDICT Spark ($1,000) NOT pursued.** It requires the pm-AMM as a core
   product component plus real on-chain traction (users/trades/volume/fees).
   An analytics dashboard cannot credibly claim that. Main track only.

## Verification evidence (numbers)
- Engine vs Jupiter's own `liquidationPriceUsd`: **12/12 general positions
  agree <1%; 5/5 zombie positions agree to 0.00%** (incl. a $3.56M SOL long:
  Jupiter $52.0838 vs engine $52.0838, Δ -0.00%).
- Golden unit test: 10x SOL long, entry $66.65, size $100k, coll $10k →
  liq $60.165 (hand-computed $60.164955).
- Snapshot sanity: longs with liq ≥ entry = 53, shorts with liq ≤ entry = 18
  — exactly the 71 zombies, all explained by borrow-fee accrual.
- Market snapshot (Dec 3, 08:34 UTC): SOL $66.85 (-8.8% 24h), ETH $1,573
  (-7.5%), BTC $56,015 (-7.8%); JLP AUM $640M; total OI $71.05M;
  1,893 positions within 10% of liquidation ($31.6M); nearest: SOL short
  196x at 0.30%.

## Files
- `app/` — Vite + TS dashboard (`src/risk.ts`, `src/idl-decode.ts`,
  `src/solana.ts`, `src/jupiter.ts`, `src/main.ts`, `src/idl.json`,
  `public/data/snapshot.json`)
- `scripts/refresh-snapshot.mjs` — snapshot generator (Actions job)
- `.github/workflows/refresh-snapshot.yml` — refresh every 15 min
- `README.md` — product README (data sources, math, scope, how to run)
- `DEMO-SCRIPT.md` — ≤3 min demo narration outline
- `decode.mjs`, `probe*.mjs`, `snapshot*.mjs`, `crosscheck*.mjs`,
  `custody-print.mjs` — build-time probes (not shipped in the app)

## What remains (before Dec 8, 21:00 UTC)
1. **GitHub repo + push — NEEDS DAWEI.** `gh` is not authenticated on this
   machine. Repo must be created under github.com/eztakesin (public) and
   pushed. Exact commands are in the handoff to the parent agent. Until the
   push happens, the GitHub link for the submission does not exist.
2. **Deploy the live demo.** GitHub Pages deploy workflow is READY (`.github/workflows/deploy-pages.yml` — builds `app/` and deploys `dist/` on every push to main, so the 15-min snapshot refreshes keep the demo fresh; `base: "./"` so it works from any path). After the push, enable Pages once in repo Settings > Pages (Source: GitHub Actions) — one click. Site will be at https://eztakesin.github.io/perpwatch/. Vercel/Netlify are the fallback (need his account).
3. **Demo video (≤3 min, optional but recommended).** Script is in
   DEMO-SCRIPT.md. Screen recording only — no voiceover needed if text
   overlays are used; Dawei can record the voiceover himself if he wants one.
   Do NOT fake a voice.
4. **Register + submit on hackathons.solana.com** — needs Dawei's account
   login (or a browser task with him). Submission needs at least one link
   (GitHub / live demo / video). Editable until the deadline.
5. **Snapshot freshness at submit time.** Re-run `scripts/refresh-snapshot.mjs`
   shortly before submitting so the demo data is current (it takes ~1-5 min
   when chunks resume from disk).
6. **Long Tail (Superteam + CoinGecko, AI agents track, deadline Dec 15,
   23:59 UTC) — NEXT.** Reuse from this build: risk engine, IDL decoder,
   Jupiter API client, dashboard shell, snapshot pipeline. Needs: an AI-agent
   angle (e.g. an agent that watches the radar and explains/alerts on
   liquidation risk in plain language — fits his MCP/RAG/agent experience),
   public GitHub, ≤3 min demo video.

## Known limitations (honest)
- Snapshot is up to 15 min stale by design; live prices are real-time.
- The public RPC is rate-limited; if PublicNode is slow, the app falls back
  to snapshot custody params (max 15 min old — these change rarely).
- Positions that opened/closed after the snapshot time are not in the radar
  until the next refresh; the wallet view is always live.
- Liquidation prices are estimates from public state; borrow fees accrue
  continuously and oracle prices move.
