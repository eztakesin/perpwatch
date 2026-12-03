// IDL-driven Borsh decoder for Jupiter Perps accounts (browser-safe).
// Port of the project's decode.mjs. Reads account layouts straight from the
// program's public IDL (idl.json) — no @coral-xyz/anchor dependency, because
// the published IDL is old-format and anchor 0.32 rejects it.
// Uses DataView (no Node Buffer) so it runs in the browser as-is.
// Numbers: u64/u128 decode to BigInt; callers convert to Number where the
// value fits float64 with acceptable relative precision (see solana.ts).
import { PublicKey } from "@solana/web3.js";
export class Reader {
    view;
    bytes;
    o = 0;
    constructor(buf) {
        this.bytes = buf;
        this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    u8() {
        return this.view.getUint8(this.o++);
    }
    bool() {
        return this.u8() !== 0;
    }
    u16() {
        const v = this.view.getUint16(this.o, true);
        this.o += 2;
        return v;
    }
    u32() {
        const v = this.view.getUint32(this.o, true);
        this.o += 4;
        return v;
    }
    u64() {
        const v = this.view.getBigUint64(this.o, true);
        this.o += 8;
        return v;
    }
    u128() {
        const lo = this.view.getBigUint64(this.o, true);
        const hi = this.view.getBigUint64(this.o + 8, true);
        this.o += 16;
        return (hi << 64n) | lo;
    }
    i64() {
        const v = this.view.getBigInt64(this.o, true);
        this.o += 8;
        return v;
    }
    f32() {
        const v = this.view.getFloat32(this.o, true);
        this.o += 4;
        return v;
    }
    f64() {
        const v = this.view.getFloat64(this.o, true);
        this.o += 8;
        return v;
    }
    pubkey() {
        const v = new PublicKey(this.bytes.subarray(this.o, this.o + 32));
        this.o += 32;
        return v;
    }
    string() {
        const len = this.u32();
        const v = new TextDecoder().decode(this.bytes.subarray(this.o, this.o + len));
        this.o += len;
        return v;
    }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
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
            case "f32": return r.f32();
            case "f64": return r.f64();
            case "string": return r.string();
            case "publicKey": return r.pubkey();
            default: throw new Error("unknown primitive " + t);
        }
    }
    if (t.vec) {
        const n = r.u32();
        const out = [];
        for (let i = 0; i < n; i++)
            out.push(decodeType(r, t.vec, types));
        return out;
    }
    if (t.array) {
        const out = [];
        for (let i = 0; i < t.array[1]; i++)
            out.push(decodeType(r, t.array[0], types));
        return out;
    }
    if (t.option) {
        if (r.u8() === 0)
            return null;
        return decodeType(r, t.option, types);
    }
    if (t.defined) {
        const def = types[t.defined];
        if (!def)
            throw new Error("type not found: " + t.defined);
        if (def.type.kind === "struct") {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const obj = {};
            for (const f of def.type.fields)
                obj[f.name] = decodeType(r, f.type, types);
            return obj;
        }
        if (def.type.kind === "enum") {
            const idx = r.u8();
            const variant = def.type.variants[idx];
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const fields = {};
            if (variant.fields) {
                for (const f of variant.fields) {
                    if (typeof f === "string")
                        fields[f] = decodeType(r, f, types);
                    else
                        fields[f.name] = decodeType(r, f.type, types);
                }
            }
            return { variant: variant.name, ...fields };
        }
        throw new Error("unsupported kind " + def.type.kind);
    }
    throw new Error("unsupported type " + JSON.stringify(t));
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function decodeAccount(idl, name, buf) {
    const types = Object.fromEntries(idl.types.map((t) => [t.name, t]));
    const acc = idl.accounts.find((a) => a.name === name);
    const r = new Reader(buf);
    r.o = 8; // skip 8-byte Anchor discriminator
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const obj = {};
    for (const f of acc.type.fields)
        obj[f.name] = decodeType(r, f.type, types);
    return obj;
}
