const BASE = "https://perps-api.jup.ag/v2";
export const MINTS = {
    SOL: "So11111111111111111111111111111111111111112",
    ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
    BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
};
export async function fetchMarketStats(sym) {
    const r = await fetch(`${BASE}/market-stats?mint=${MINTS[sym]}`);
    if (!r.ok)
        throw new Error(`market-stats ${sym}: HTTP ${r.status}`);
    const j = await r.json();
    return {
        price: parseFloat(j.price),
        change24h: parseFloat(j.priceChange24H),
        high24h: parseFloat(j.priceHigh24H),
        low24h: parseFloat(j.priceLow24H),
        volume24h: parseFloat(j.volume),
    };
}
export async function fetchAllMarketStats() {
    const syms = ["SOL", "ETH", "BTC"];
    const out = {};
    await Promise.all(syms.map(async (s) => {
        out[s] = await fetchMarketStats(s);
    }));
    return out;
}
export async function fetchWalletPositions(walletAddress) {
    const r = await fetch(`${BASE}/positions?walletAddress=${encodeURIComponent(walletAddress)}`);
    if (!r.ok)
        throw new Error(`positions: HTTP ${r.status}`);
    const j = await r.json();
    return { positions: (j.dataList ?? []), count: j.count ?? 0 };
}
