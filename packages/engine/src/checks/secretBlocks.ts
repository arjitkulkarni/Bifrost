/**
 * Credentials that can be checked by looking inside: private keys and signed JSON Web Tokens.
 * A header line alone is no key, and three words with dots between them are no token.
 */
import { isMadeUp, isPublished } from './secretSamples';

/** A key with 16384 bits takes about 13,000 characters, and some more inside quoted strings. */
const MAX_KEY_TEXT = 20_000;
/**
 * The shortest private key there is, Ed25519 in PKCS#8 form, has 64 characters. It can lose one: a
 * `+` at the end of a line is taken for one that joins strings.
 */
const MIN_KEY_DATA = 60;

const KEY_HEADER = /-{4,5} ?BEGIN (?:[A-Z0-9]{2,10} ){0,3}PRIVATE KEY(?: BLOCK)? ?-{4,5}/g;
/** "-----BEGIN", encoded once more, as in a Kubernetes secret or a CI variable. */
const ENCODED_KEY =
  /LS0tLS1CRUdJTi[A-Za-z0-9+/]{40,27000}={0,2}(?:\r?\n[ \t]{0,20}[A-Za-z0-9+/]{4,120}={0,2}){0,400}/g;

export interface Block {
  start: number;
  end: number;
}

/** Complete private keys. A header without a key, a shortened key and a published key are left out. */
export function privateKeys(text: string): Block[] {
  const found: Block[] = [];
  if (text.includes('PRIVATE KEY')) {
    for (const match of text.matchAll(KEY_HEADER)) {
      const from = match.index + match[0].length;
      const length = keyLength(text.slice(from, from + MAX_KEY_TEXT), match[0]);
      if (length !== null) found.push({ start: match.index, end: from + length });
    }
  }
  if (text.includes('PuTTY-User-Key-File-')) found.push(...puttyKeys(text));
  for (const match of text.matchAll(ENCODED_KEY)) {
    if (privateKeys(decode(match[0], 'base64')).length === 0) continue;
    found.push({ start: match.index, end: match.index + match[0].length });
  }
  return found;
}

/** Length of the key text after its header, or null when no complete key follows. */
function keyLength(rest: string, header: string): number | null {
  const footer = rest.search(/-{4}/);
  const raw = footer === -1 ? rest : rest.slice(0, footer);
  const data = keyData(raw);
  if (data === null || data.length < MIN_KEY_DATA || isPublished(data)) return null;
  // A key is long enough to contain a short word by chance, but not at two places.
  const half = Math.floor(data.length / 2);
  if (isMadeUp(data) && isMadeUp(data.slice(half, half + 60))) return null;
  // Neither an encrypted key nor a PGP block says how long it is.
  const isOpaque = /BLOCK|ENCRYPTED|SSH2/.test(header) || raw.slice(0, 200).includes('Proc-Type:');
  return isOpaque || isWholeKey(data) ? raw.length : null;
}

/** A .ppk file holds the public half first, so only what follows `Private-Lines` counts. */
function puttyKeys(text: string): Block[] {
  return [...text.matchAll(/^Private-Lines: \d{1,3}\r?\n/gm)].flatMap((match) => {
    const from = match.index + match[0].length;
    const raw = text.slice(from, from + MAX_KEY_TEXT).split(/^Private-/m, 1)[0]!;
    const data = keyData(raw);
    return data !== null && data.length >= 32 && !isMadeUp(data)
      ? [{ start: match.index, end: from + raw.length }]
      : [];
  });
}

/** Signs that source code puts around the lines of a key: quotes, commas, `+`, comment signs. */
const AROUND_LINES = new Set(' \t"\'`+,;|>#*&()[]');

/**
 * The base64 text of a key without line breaks (also written as `\n`) and without the signs around
 * its lines. Null when the key is shortened ("MIIE...") or comes from elsewhere ("${key}").
 */
function keyData(raw: string): string | null {
  let data = '';
  for (const line of raw.split(/\r?\n|(?:\\{1,8}[rn]){1,4}/)) {
    // Headers inside the block: "Proc-Type: 4,ENCRYPTED", "Version: …".
    if (/^[\s"'`+|>#*]{0,20}[A-Za-z-]{3,20}: /.test(line)) continue;
    const part = withoutSigns(line);
    if (!/^[A-Za-z0-9+/=]*$/.test(part)) return null;
    data += part;
  }
  return data;
}

/** Walks in from both ends: a regular expression for the end of a line is slow on long runs. */
function withoutSigns(line: string): string {
  const text = line.replace(/\\/g, '');
  let start = 0;
  let end = text.length;
  while (start < end && AROUND_LINES.has(text[start]!)) start += 1;
  if (text.startsWith('// ', start)) start += 3;
  while (end > start && AROUND_LINES.has(text[end - 1]!)) end -= 1;
  return text.slice(start, end).replace(/\s+/g, '');
}

/**
 * Every unencrypted key starts with a known byte, and the DER formats state their own length. A
 * fragment shorter than it says cannot be used by anybody.
 */
function isWholeKey(data: string): boolean {
  if (data.startsWith('b3BlbnNzaC1rZXktdjE')) return data.length >= 250;
  const bytes = Buffer.from(data.slice(0, 12), 'base64');
  if (bytes[0] !== 0x30) return false;
  const declared =
    bytes[1]! < 0x80
      ? bytes[1]! + 2
      : bytes[1] === 0x81
        ? bytes[2]! + 3
        : bytes[1] === 0x82
          ? bytes.readUInt16BE(2) + 4
          : Infinity;
  return (data.length * 3) / 4 >= declared * 0.95;
}

/**
 * A run of these characters can only match from its start, because the character before has to be
 * a different one. That keeps the search linear for hostile input.
 */
const JWT =
  /(?:(?<![\w-])|(?<=\\[nrt]|%[0-9A-Fa-f]{2}))(eyJ[\w-]{8,4000})\.(eyJ[\w-]{8,16000})\.([\w-]{16,1400})/g;

/** From the JWT debugger and from tutorials, and what a local Supabase stack uses. */
const SAMPLE_CLAIMS =
  /\b(?:John|Jane) Doe\b|"1234567890"|\bexample\.(?:com|org|net)\b|"supabase-demo"/i;

export interface JwtBlock extends Block {
  /** Who issued the token, when the token says so. */
  issuer: string | null;
  /** Supabase puts this kind into every web client on purpose; the database has its own rules. */
  isPublic: boolean;
}

/** Signed tokens with readable claims. Samples and unsigned tokens are left out. */
export function signedJwts(text: string): JwtBlock[] {
  if (!text.includes('eyJ')) return [];
  const found: JwtBlock[] = [];
  for (const match of text.matchAll(JWT)) {
    const header = parseObject(decode(match[1]!, 'base64url'));
    const claims = decode(match[2]!, 'base64url');
    const body = parseObject(claims);
    if (!header || !body || typeof header.alg !== 'string') continue;
    if (header.alg.toLowerCase() === 'none' || isMadeUp(match[3]!)) continue;
    if (SAMPLE_CLAIMS.test(claims)) continue;
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      issuer: typeof body.iss === 'string' ? body.iss : null,
      isPublic: body.role === 'anon',
    });
  }
  return found;
}

const decode = (text: string, encoding: 'base64' | 'base64url'): string =>
  Buffer.from(text, encoding).toString('utf8');

function parseObject(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
