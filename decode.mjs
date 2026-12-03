// Shared IDL-driven Borsh decoder for Jupiter Perps accounts.
// Derived from the program's public IDL (src/idl.json). No @coral-xyz/anchor
// dependency: the published IDL is old-format and anchor 0.32 rejects it.
import { PublicKey } from "@solana/web3.js";
import { createHash } from "crypto";

export class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  u8() { return this.b.readUInt8(this.o++); }
  bool() { return this.u8() !== 0; }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  u64() { const v = this.b.readBigUInt64LE(this.o); this.o += 8; return v; }
  u128() { const lo = this.b.readBigUInt64LE(this.o); const hi = this.b.readBigUInt64LE(this.o + 8); this.o += 16; return (hi << 64n) | lo; }
  i64() { const v = this.b.readBigInt64LE(this.o); this.o += 8; return v; }
  i128() { const u = this.u128(); return u >= (1n << 127n) ? u - (1n << 128n) : u; }
  f32() { const v = this.b.readFloatLE(this.o); this.o += 4; return v; }
  f64() { const v = this.b.readDoubleLE(this.o); this.o += 8; return v; }
  pubkey() { const v = new PublicKey(this.b.subarray(this.o, this.o + 32)); this.o += 32; return v; }
  string() { const len = this.u32(); const v = this.b.toString("utf8", this.o, this.o + len); this.o += len; return v; }
}

export function decodeType(r, t, types) {
  if (typeof t === "string") {
    switch (t) {
      case "bool": return r.bool();
      case "u8": return r.u8();
      case "u16": return r.u16();
      case "u32": return r.u32();
      case "u64": return r.u64();
      case "u128": return r.u128();
      case "i64": return r.i64();
      case "i128": return r.i128();
      case "f32": return r.f32();
      case "f64": return r.f64();
      case "string": return r.string();
      case "publicKey": return r.pubkey();
      case "bytes": { const len = r.u32(); const v = r.b.subarray(r.o, r.o + len); r.o += len; return v; }
      default: throw new Error("unknown primitive " + t);
    }
  }
  if (t.vec) { const n = r.u32(); const out = []; for (let i = 0; i < n; i++) out.push(decodeType(r, t.vec, types)); return out; }
  if (t.array) { const out = []; for (let i = 0; i < t.array[1]; i++) out.push(decodeType(r, t.array[0], types)); return out; }
  if (t.option) { if (r.u8() === 0) return null; return decodeType(r, t.option, types); }
  if (t.defined) {
    const def = types[t.defined];
    if (!def) throw new Error("type not found: " + t.defined);
    const kind = def.type.kind;
    if (kind === "struct") {
      const obj = {};
      for (const f of def.type.fields) obj[f.name] = decodeType(r, f.type, types);
      return obj;
    }
    if (kind === "enum") {
      const idx = r.u8();
      const variant = def.type.variants[idx];
      if (!variant) throw new Error("bad enum idx " + idx + " for " + t.defined);
      const fields = {};
      if (variant.fields) {
        for (const f of variant.fields) {
          if (typeof f === "string") fields[f] = decodeType(r, f, types);
          else fields[f.name] = decodeType(r, f.type, types);
        }
      }
      return { variant: variant.name, ...fields };
    }
    throw new Error("unsupported kind " + kind);
  }
  throw new Error("unsupported type " + JSON.stringify(t));
}

export function base58encode(buf) {
  const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = "1" + s; else break; }
  return s;
}

export function discriminator(name) {
  return createHash("sha256").update(`account:${name}`).digest().subarray(0, 8);
}

export function decodeAccount(idl, name, buf) {
  const types = Object.fromEntries(idl.types.map((t) => [t.name, t]));
  const acc = idl.accounts.find((a) => a.name === name);
  const r = new Reader(buf);
  r.o = 8; // skip discriminator
  const obj = {};
  for (const f of acc.type.fields) obj[f.name] = decodeType(r, f.type, types);
  return obj;
}

