// PerpWatch — Jupiter Perps liquidation radar (frontend).
// Data:
//   - Market radar: precomputed snapshot (app/public/data/snapshot.json),
//     refreshed every 15 min by a GitHub Actions job (scripts/refresh-snapshot).
//     The full on-chain scan (892k Position accounts) is too heavy for a
//     browser; the snapshot is the honest way to serve it.
//   - Live mark prices: Jupiter public API /v2/market-stats (no key).
//   - Wallet watch: Jupiter public API /v2/positions (no key) — liquidation
//     prices computed by Jupiter itself; our engine cross-checks them.
//   - Custody params + pool AUM: live on-chain reads via public RPC
//     (6 accounts, one batch call).
import "./styles.css";
import {
  liquidationPrice,
  distancePct,
  unrealisedPnl,
  marginHealth,
  fmtUsd,
  fmtUsdCompact,
  fmtPrice,
  fmtPct,
  shortAddr,
  type CustodyParams,
} from "./risk";
import { fetchAllMarketStats, fetchWalletPositions } from "./jupiter";
import { fetchChainState } from "./solana";
import type {
  Snapshot,
  SnapshotPosition,
  MarketStats,
  MarketSymbol,
  JupiterPosition,
  CustodyParamsLive,
} from "./types";
import type { ChainState } from "./solana";

// Fallback custody params = live on-chain values read 2026-12-03.
// Used only if the live RPC read fails; the app prefers live values.
const FALLBACK_CUSTODY: Record<MarketSymbol, CustodyParams> = {
  SOL: { maxLeverage: 5_000_000, decreasePositionBps: 6, tradeImpactFeeScalar: 3.75e15 },
  ETH: { maxLeverage: 5_000_000, decreasePositionBps: 6, tradeImpactFeeScalar: 7.5e15 },
  BTC: { maxLeverage: 5_000_000, decreasePositionBps: 6, tradeImpactFeeScalar: 1.5e16 },
};

const SYMS: MarketSymbol[] = ["SOL", "ETH", "BTC"];
const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

interface State {
  snapshot: Snapshot | null;
  snapshotError: string | null;
  marks: Record<MarketSymbol, MarketStats> | null;
  marksError: string | null;
  chain: ChainState | null;
  chainError: string | null;
  marketFilter: MarketSymbol | "ALL";
  sideFilter: "ALL" | "long" | "short";
  maxDist: number;
  sortBy: "dist" | "size";
  wallet: JupiterPosition[] | null;
  walletError: string | null;
  walletLoading: boolean;
}

const state: State = {
  snapshot: null,
  snapshotError: null,
  marks: null,
  marksError: null,
  chain: null,
  chainError: null,
  marketFilter: "ALL",
  sideFilter: "ALL",
  maxDist: 10,
  sortBy: "dist",
  wallet: null,
  walletError: null,
  walletLoading: false,
};

function custodyFor(sym: MarketSymbol): CustodyParams {
  const live: CustodyParamsLive | undefined = state.chain?.custody[sym];
  if (live) {
    return {
      maxLeverage: live.maxLeverage,
      decreasePositionBps: live.decreasePositionBps,
      tradeImpactFeeScalar: live.tradeImpactFeeScalar,
    };
  }
  const snap = state.snapshot?.custodyParams?.[sym];
  if (snap) return snap;
  return FALLBACK_CUSTODY[sym];
}

function liveMark(sym: MarketSymbol): number | null {
  return state.marks?.[sym]?.price ?? state.snapshot?.marks[sym]?.price ?? null;
}

/** Recompute a snapshot row's distance against the LIVE mark price. */
function liveDist(row: SnapshotPosition): number {
  const mark = liveMark(row.sym);
  if (mark == null) return row.dist;
  return distancePct(mark, row.liq, row.side);
}

function filteredRows(): SnapshotPosition[] {
  if (!state.snapshot) return [];
  return state.snapshot.positions.filter((r) => {
    if (state.marketFilter !== "ALL" && r.sym !== state.marketFilter) return false;
    if (state.sideFilter !== "ALL" && r.side !== state.sideFilter) return false;
    return liveDist(r) <= state.maxDist;
  });
}

// ---------- rendering ----------
function renderStatus() {
  const parts: string[] = [];
  if (state.snapshot) {
    const t = new Date(state.snapshot.generatedAt);
    parts.push(`snapshot ${t.toLocaleTimeString()} (${state.snapshot.positions.length.toLocaleString()} positions${state.snapshot.coverage ? ", coverage: " + state.snapshot.coverage.join(", ") : ""})`);
  } else {
    parts.push(`snapshot: ${state.snapshotError ?? "loading…"}`);
  }
  if (state.marks) parts.push("live prices ✓");
  else parts.push(`live prices: ${state.marksError ?? "loading…"}`);
  if (state.chain) parts.push("on-chain custody ✓");
  else parts.push(`on-chain: ${state.chainError ?? "loading…"}`);
  $("status-line").textContent = parts.join(" · ");
}

function renderMarkets() {
  const el = $("market-cards");
  if (!state.marks && !state.snapshot) {
    el.innerHTML = `<div class="card"><p>Loading market data…</p></div>`;
    return;
  }
  el.innerHTML = SYMS.map((sym) => {
    const m = state.marks?.[sym] ?? state.snapshot?.marks[sym];
    const snapPos = state.snapshot?.positions.filter((p) => p.sym === sym) ?? [];
    const oiLong = snapPos.filter((p) => p.side === "long").reduce((s, p) => s + p.sizeUsd, 0);
    const oiShort = snapPos.filter((p) => p.side === "short").reduce((s, p) => s + p.sizeUsd, 0);
    const chg = m ? m.change24h : NaN;
    const chgCls = chg >= 0 ? "up" : "down";
    return `<div class="card market">
      <div class="market-head"><span class="sym">${sym}-PERP</span><span class="chg ${chgCls}">${chg >= 0 ? "+" : ""}${fmtPct(chg)}</span></div>
      <div class="big-price">${m ? fmtPrice(m.price) : "—"}</div>
      <div class="muted">24h vol ${m ? fmtUsdCompact(m.volume24h) : "—"} · range ${m ? fmtPrice(m.low24h) + " – " + fmtPrice(m.high24h) : "—"}</div>
      <div class="oi"><span>OI long <b>${fmtUsdCompact(oiLong)}</b></span><span>OI short <b>${fmtUsdCompact(oiShort)}</b></span><span>${snapPos.length.toLocaleString()} positions</span></div>
    </div>`;
  }).join("") + `<div class="card market">
      <div class="market-head"><span class="sym">JLP POOL</span></div>
      <div class="big-price">${state.chain ? fmtUsdCompact(state.chain.poolAumUsd) : state.snapshot ? fmtUsdCompact(state.snapshot.poolAumUsd) : "—"}</div>
      <div class="muted">JLP pool AUM (on-chain${state.chain ? ", live" : state.snapshot ? ", snapshot" : ""})</div>
      <div class="oi"><span>Total OI <b>${state.snapshot ? fmtUsdCompact(state.snapshot.positions.reduce((s, p) => s + p.sizeUsd, 0)) : "—"}</b></span></div>
    </div>`;
}

function renderRadar() {
  const rows = filteredRows();
  const sorted = [...rows].sort((a, b) =>
    state.sortBy === "dist" ? liveDist(a) - liveDist(b) : b.sizeUsd - a.sizeUsd
  );
  const top = sorted.slice(0, 50);
  // summary chips
  const all = state.snapshot?.positions ?? [];
  const within = (pct: number) => all.filter((r) => liveDist(r) <= pct);
  const sumUsd = (rs: SnapshotPosition[]) => rs.reduce((s, r) => s + r.sizeUsd, 0);
  const zombies = all.filter((r) => r.zombie);
  $("radar-summary").innerHTML = [1, 2, 5, 10].map((pct) => {
    const hit = within(pct);
    return `<span class="chip">within ${pct}%: <b>${hit.length.toLocaleString()}</b> pos · <b>${fmtUsdCompact(sumUsd(hit))}</b></span>`;
  }).join("") + (zombies.length
    ? `<span class="chip" title="Positions whose accrued borrow fees + minimum margin already exceed their collateral — alive only on unrealised PnL.">🧟 zombies: <b>${zombies.length}</b> pos · <b>${fmtUsdCompact(sumUsd(zombies))}</b></span>`
    : "");

  // liquidation map: 1% bands, longs below mark / shorts above mark
  const bands = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const maxBand = Math.max(
    1,
    ...bands.map((b) => sumUsd(all.filter((r) => r.side === "long" && liveDist(r) > b - 1 && liveDist(r) <= b))),
    ...bands.map((b) => sumUsd(all.filter((r) => r.side === "short" && liveDist(r) > b - 1 && liveDist(r) <= b)))
  );
  const bar = (usd: number) => `<div class="map-bar" style="width:${Math.max(0.5, (usd / maxBand) * 100).toFixed(1)}%"></div>`;
  $("liq-map").innerHTML = `
    <div class="map-col"><h4>Longs liquidate if price falls</h4>
    ${bands.map((b) => {
      const usd = sumUsd(all.filter((r) => r.side === "long" && liveDist(r) > b - 1 && liveDist(r) <= b));
      return `<div class="map-row"><span class="map-label">−${b}%</span>${bar(usd)}<span class="map-val">${fmtUsdCompact(usd)}</span></div>`;
    }).join("")}</div>
    <div class="map-col"><h4>Shorts liquidate if price rises</h4>
    ${bands.map((b) => {
      const usd = sumUsd(all.filter((r) => r.side === "short" && liveDist(r) > b - 1 && liveDist(r) <= b));
      return `<div class="map-row"><span class="map-label">+${b}%</span>${bar(usd)}<span class="map-val">${fmtUsdCompact(usd)}</span></div>`;
    }).join("")}</div>`;

  // at-risk table
  $("risk-count").textContent = `${rows.length.toLocaleString()} positions within ${state.maxDist}% · showing top ${top.length}`;
  $("risk-table").innerHTML = top.length === 0
    ? `<tr><td colspan="9">No positions match — try a wider distance or a different filter.${state.snapshot ? "" : " (No snapshot loaded yet.)"}</td></tr>`
    : top.map((r) => {
      const mark = liveMark(r.sym) ?? r.mark;
      const d = liveDist(r);
      const cls = d < 1 ? "crit" : d < 3 ? "warn" : "ok";
      return `<tr>
        <td><b>${r.sym}</b></td>
        <td class="${r.side}">${r.side.toUpperCase()}</td>
        <td>${r.lev.toFixed(1)}x</td>
        <td class="num">${fmtUsdCompact(r.sizeUsd)}</td>
        <td class="num">${fmtPrice(r.entry)}</td>
        <td class="num">${fmtPrice(r.liq)}</td>
        <td class="num">${fmtPrice(mark)}</td>
        <td><span class="dist ${cls}">${d.toFixed(2)}%</span>${r.zombie ? ` <span class="zombie" title="Accrued fees exceed collateral — survives only on unrealised PnL">🧟</span>` : ""}<div class="distbar"><div style="width:${Math.min(100, Math.max(2, d * 10))}%"></div></div></td>
        <td><a href="https://solscan.io/account/${esc(r.owner)}" target="_blank" rel="noopener">${shortAddr(r.owner)}</a></td>
      </tr>`;
    }).join("");
}

function renderWallet() {
  const el = $("wallet-results");
  if (state.walletLoading) {
    el.innerHTML = `<p>Loading positions from Jupiter's API…</p>`;
    return;
  }
  if (state.walletError) {
    el.innerHTML = `<p class="err">${esc(state.walletError)}</p>`;
    return;
  }
  if (!state.wallet) {
    el.innerHTML = `<p class="muted">Paste any Solana wallet address to see its live Jupiter Perps positions — liquidation prices are computed by Jupiter's own API; our engine cross-checks each one against live on-chain custody parameters.</p>`;
    return;
  }
  if (state.wallet.length === 0) {
    el.innerHTML = `<p>No open Jupiter Perps positions for this wallet.</p>`;
    return;
  }
  el.innerHTML = `<table class="tbl"><thead><tr>
    <th>Market</th><th>Side</th><th>Lev</th><th>Size</th><th>Entry</th><th>Mark</th>
    <th>Liq (Jupiter)</th><th>Liq (our engine)</th><th>Δ</th><th>Dist</th><th>PnL</th><th>TP/SL</th>
  </tr></thead><tbody>` + state.wallet.map((p) => {
    const sym = (p.asset ?? "").toUpperCase() as MarketSymbol;
    const size = parseFloat(p.sizeUsd) / 1e6;
    const coll = parseFloat(p.collateralUsd) / 1e6;
    const entry = parseFloat(p.entryPriceUsd) / 1e6;
    const mark = parseFloat(p.markPriceUsd) / 1e6;
    const liqJ = parseFloat(p.liquidationPriceUsd) / 1e6;
    const borrow = parseFloat(p.borrowFeesUsd) / 1e6;
    const liqMine = liquidationPrice({
      entryPrice: entry, sizeUsd: size, collateralUsd: coll,
      side: p.side, custody: custodyFor(sym), borrowFeeUsd: borrow,
    });
    const delta = isFinite(liqMine) && liqJ > 0 ? ((liqMine - liqJ) / liqJ) * 100 : NaN;
    const d = distancePct(mark, liqJ, p.side);
    const pnl = parseFloat(p.pnlAfterFeesUsd) / 1e6;
    const cls = d < 1 ? "crit" : d < 3 ? "warn" : "ok";
    return `<tr>
      <td><b>${esc(p.asset ?? "?")}</b></td>
      <td class="${p.side}">${p.side.toUpperCase()}</td>
      <td>${parseFloat(p.leverage).toFixed(1)}x</td>
      <td class="num">${fmtUsdCompact(size)}</td>
      <td class="num">${fmtPrice(entry)}</td>
      <td class="num">${fmtPrice(mark)}</td>
      <td class="num">${fmtPrice(liqJ)}</td>
      <td class="num">${fmtPrice(liqMine)}</td>
      <td class="num">${isFinite(delta) ? delta.toFixed(2) + "%" : "—"}</td>
      <td><span class="dist ${cls}">${d.toFixed(2)}%</span></td>
      <td class="num ${pnl >= 0 ? "up" : "down"}">${pnl >= 0 ? "+" : ""}${fmtUsd(pnl)}</td>
      <td>${p.tpslRequests?.length ? p.tpslRequests.map((t) => `${t.requestType.toUpperCase()} @ ${fmtPrice(parseFloat(t.triggerPriceUsd) / 1e6)}`).join("<br>") : "—"}</td>
    </tr>`;
  }).join("") + `</tbody></table>
  <p class="muted">Δ = our engine's liquidation price vs Jupiter's own number. Small deltas (&lt;1%) mean the on-chain formula and Jupiter's indexer agree; larger ones usually come from borrow-fee accrual between reads.</p>`;
}

function renderCalc() {
  const sym = ($("calc-market") as HTMLSelectElement).value as MarketSymbol;
  const side = ($("calc-side") as HTMLSelectElement).value as "long" | "short";
  const entry = parseFloat(($("calc-entry") as HTMLInputElement).value);
  const size = parseFloat(($("calc-size") as HTMLInputElement).value);
  const coll = parseFloat(($("calc-coll") as HTMLInputElement).value);
  const borrow = parseFloat(($("calc-borrow") as HTMLInputElement).value) || 0;
  const out = $("calc-out");
  if (!isFinite(entry) || entry <= 0 || !isFinite(size) || size <= 0 || !isFinite(coll) || coll <= 0) {
    out.innerHTML = `<p class="muted">Enter entry price, size and collateral to see the liquidation price.</p>`;
    return;
  }
  const liq = liquidationPrice({ entryPrice: entry, sizeUsd: size, collateralUsd: coll, side, custody: custodyFor(sym), borrowFeeUsd: borrow });
  const mark = liveMark(sym);
  const d = mark != null ? distancePct(mark, liq, side) : NaN;
  const health = marginHealth({ entryPrice: entry, sizeUsd: size, collateralUsd: coll, side, custody: custodyFor(sym), borrowFeeUsd: borrow });
  const pnlAt = (m: number) => unrealisedPnl(entry, m, size, side);
  out.innerHTML = `
    <div class="calc-grid">
      <div><div class="muted">Liquidation price</div><div class="big-price">${fmtPrice(liq)}</div></div>
      <div><div class="muted">Distance at live mark ${mark != null ? fmtPrice(mark) : "—"}</div><div class="big-price">${fmtPct(d)}</div></div>
      <div><div class="muted">Leverage</div><div class="big-price">${(size / coll).toFixed(1)}x</div></div>
      <div><div class="muted">Margin health</div><div class="big-price">${health.toFixed(2)}x</div></div>
    </div>
    <table class="tbl"><thead><tr><th>If mark moves to</th><th>Price</th><th>Distance</th><th>Unrealised PnL</th></tr></thead><tbody>
    ${mark != null ? [-10, -5, -2, -1, 0, 1, 2, 5, 10].map((pct) => {
      const m = mark * (1 + pct / 100);
      const dd = distancePct(m, liq, side);
      return `<tr><td>${pct >= 0 ? "+" : ""}${pct}%</td><td class="num">${fmtPrice(m)}</td><td class="num ${dd < 0 ? "crit" : ""}">${fmtPct(dd)}</td><td class="num ${pnlAt(m) >= 0 ? "up" : "down"}">${pnlAt(m) >= 0 ? "+" : ""}${fmtUsd(pnlAt(m))}</td></tr>`;
    }).join("") : `<tr><td colspan="4">Live mark unavailable.</td></tr>`}
    </tbody></table>
    <p class="muted">Uses live on-chain custody parameters for ${sym} (max leverage ${(custodyFor(sym).maxLeverage / 10000).toFixed(0)}x, close fee ${custodyFor(sym).decreasePositionBps} bps + price-impact fee).${state.chain ? "" : " Live RPC read failed — showing fallback parameters from 2026-12-03."}</p>`;
}

function renderAll() {
  renderStatus();
  renderMarkets();
  renderRadar();
  renderWallet();
  renderCalc();
}

// ---------- data loading ----------
async function loadSnapshot() {
  try {
    const r = await fetch("./data/snapshot.json");
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    state.snapshot = (await r.json()) as Snapshot;
  } catch (e) {
    state.snapshotError = e instanceof Error ? e.message : String(e);
  }
  renderAll();
}

async function loadMarks() {
  try {
    state.marks = await fetchAllMarketStats();
    state.marksError = null;
  } catch (e) {
    state.marksError = e instanceof Error ? e.message : String(e);
  }
  renderAll();
}

async function loadChain() {
  try {
    state.chain = await fetchChainState();
    state.chainError = null;
  } catch (e) {
    state.chainError = e instanceof Error ? e.message : String(e);
  }
  renderAll();
}

async function lookupWallet() {
  const addr = ($("wallet-input") as HTMLInputElement).value.trim();
  if (!addr) return;
  state.walletLoading = true;
  state.walletError = null;
  state.wallet = null;
  renderWallet();
  try {
    const { positions } = await fetchWalletPositions(addr);
    state.wallet = positions;
  } catch (e) {
    state.walletError = e instanceof Error ? e.message : String(e);
  }
  state.walletLoading = false;
  renderWallet();
}

// ---------- wire up ----------
function init() {
  // filter pills
  document.querySelectorAll<HTMLButtonElement>("#market-pills button").forEach((b) => {
    b.addEventListener("click", () => {
      state.marketFilter = b.dataset.v as State["marketFilter"];
      document.querySelectorAll("#market-pills button").forEach((x) => x.classList.toggle("active", x === b));
      renderRadar();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("#side-pills button").forEach((b) => {
    b.addEventListener("click", () => {
      state.sideFilter = b.dataset.v as State["sideFilter"];
      document.querySelectorAll("#side-pills button").forEach((x) => x.classList.toggle("active", x === b));
      renderRadar();
    });
  });
  $("dist-range").addEventListener("input", (e) => {
    state.maxDist = parseFloat((e.target as HTMLInputElement).value);
    $("dist-label").textContent = `within ${state.maxDist}%`;
    renderRadar();
  });
  ($("sort-select") as HTMLSelectElement).addEventListener("change", (e) => {
    state.sortBy = (e.target as HTMLSelectElement).value as State["sortBy"];
    renderRadar();
  });
  $("wallet-btn").addEventListener("click", lookupWallet);
  $("wallet-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") lookupWallet();
  });
  ["calc-market", "calc-side", "calc-entry", "calc-size", "calc-coll", "calc-borrow"].forEach((id) => {
    $(id).addEventListener("input", renderCalc);
    $(id).addEventListener("change", renderCalc);
  });
  // calc defaults: SOL long at live mark
  loadSnapshot();
  loadMarks();
  loadChain();
  setInterval(loadMarks, 30_000);
  setInterval(loadChain, 60_000);
  setInterval(() => { if (state.snapshot) renderAll(); }, 60_000); // refresh distances as marks move
}

init();
