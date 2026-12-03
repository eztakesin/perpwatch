import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync } from "fs";
import { decodeAccount } from "./decode.mjs";
const idl = JSON.parse(readFileSync("./src/idl.json", "utf8"));
const conn = new Connection("https://api.mainnet-beta.solana.com", "confirmed");
const C = {
  SOL: "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz",
  ETH: "AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn",
  BTC: "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm",
};
for (const [sym, pk] of Object.entries(C)) {
  const info = await conn.getAccountInfo(new PublicKey(pk));
  const c = decodeAccount(idl, "Custody", info.data);
  console.log(sym, {
    maxLeverage: c.pricing.maxLeverage.toString(),
    tradeImpactFeeScalar: c.pricing.tradeImpactFeeScalar.toString(),
    decreasePositionBps: c.decreasePositionBps.toString(),
    increasePositionBps: c.increasePositionBps.toString(),
    cumulativeInterestRate: c.fundingRateState.cumulativeInterestRate.toString(),
    hourlyFundingDbps: c.fundingRateState.hourlyFundingDbps.toString(),
    decimals: c.decimals, isStable: c.isStable,
  });
}
