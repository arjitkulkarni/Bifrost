/**
 * Canonical JSON and SHA-256, used for the audit hash chain and for risk input hashes.
 *
 * canonicalJson follows packages/shared/src/canonical.ts exactly (keys sorted recursively,
 * undefined dropped, dates as ISO strings) and is tested against it. Hashing goes through
 * crypto.subtle. Browsers hide subtle on plain-http origins other than localhost (a phone opening
 * the dev server over the LAN, for example), so a small SHA-256 in JavaScript covers that case.
 */

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) out[key] = sortDeep(source[key]);
    }
    return out;
  }
  return value;
}

const encoder = new TextEncoder();
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined;
  // The copy gives subtle a plain ArrayBuffer, which its types insist on.
  if (subtle) return new Uint8Array(await subtle.digest('SHA-256', new Uint8Array(bytes)));
  return sha256Js(bytes);
}

export const sha256Hex = async (text: string) => toHex(await sha256(encoder.encode(text)));

/** HMAC-SHA256 as in RFC 2104, used to sign the sample webhook payload. */
export async function hmacSha256Hex(secret: string, text: string): Promise<string> {
  let key = encoder.encode(secret);
  if (key.length > 64) key = new Uint8Array(await sha256(key));
  const pad = (byte: number) => Uint8Array.from({ length: 64 }, (_, i) => (key[i] ?? 0) ^ byte);
  const inner = await sha256(Uint8Array.from([...pad(0x36), ...encoder.encode(text)]));
  return toHex(await sha256(Uint8Array.from([...pad(0x5c), ...inner])));
}

// ── SHA-256 without subtle ──

const isPrime = (n: number) => {
  for (let d = 2; d * d <= n; d++) if (n % d === 0) return false;
  return true;
};
const PRIMES = Array.from({ length: 400 }, (_, i) => i + 2)
  .filter(isPrime)
  .slice(0, 64);
const fraction = (x: number) => Math.floor((x - Math.floor(x)) * 2 ** 32) | 0;

/** FIPS 180-4. Exported so a test can compare it with crypto.subtle. */
export function sha256Js(message: Uint8Array): Uint8Array {
  // The constants are defined as the fractional parts of roots of the first primes.
  const K = PRIMES.map((p) => fraction(Math.cbrt(p)));
  const H = PRIMES.slice(0, 8).map((p) => fraction(Math.sqrt(p)));
  const padded = new Uint8Array(Math.ceil((message.length + 9) / 64) * 64);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((message.length * 8) / 2 ** 32));
  view.setUint32(padded.length - 4, (message.length * 8) >>> 0);

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const w = new Int32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i++) {
      const t1 =
        (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [h, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] = (H[i]! + v) | 0));
  }
  const out = new DataView(new ArrayBuffer(32));
  H.forEach((v, i) => out.setInt32(i * 4, v));
  return new Uint8Array(out.buffer);
}
