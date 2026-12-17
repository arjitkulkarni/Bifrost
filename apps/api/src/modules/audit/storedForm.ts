/**
 * Brings an audit entry into the form in which the database keeps it, before it is hashed.
 *
 * The hash has to cover exactly what is read back later, otherwise an untouched entry looks
 * altered. MongoDB replaces half an emoji, which is what cutting a text to a length leaves behind,
 * and returns dates and ids as types of its own. Plain JSON with well-formed text comes back as it
 * went in.
 *
 * This is also the last place where a credential can be stopped. Nobody can correct an entry
 * afterwards, so anything that looks like a credential is left out, whatever the caller intended.
 */

export const REMOVED = '[removed]';

/** Names of fields that hold a credential, its hash or its encrypted form. */
const CREDENTIAL_FIELD =
  /^(?:authorization|cookie|password|passphrase|secret|token|(?:api|private)_?key|(?:access|refresh|auth|github|vercel)_?token|(?:webhook|client)_?secret|(?:password|token|key|secret)_?(?:hash|enc))$/i;

/** Formats that name themselves. A bare 64-digit hash is not one, because commits look the same. */
const CREDENTIAL = new RegExp(
  [
    '\\bgh[pousr]_\\w{16,}',
    '\\bgithub_pat_\\w{16,}',
    '\\bxai-[\\w-]{16,}',
    '\\bvc[a-z]_[\\w-]{16,}',
    // The first twelve characters of an API key identify it and may be shown. The whole may not.
    '\\bbfk_[\\w-]{20,}',
    '\\bwhsec_[\\w-]{16,}',
    '\\bxox[abeprs]-[\\w-]{10,}',
    '\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b',
    '\\beyJ[\\w-]{10,}\\.[\\w-]{10,}\\.[\\w-]{10,}',
    // What hashPassword and encryptSecret return.
    '\\bscrypt\\$\\d+\\$[^\\s"]+',
    '\\bv1:[\\w+/=-]{16}:[\\w+/=-]{24}:[\\w+/=-]+',
    '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*',
  ].join('|'),
  'g',
);
const BEARER = /\b(Bearer\s+)[\w\-.~+/]{8,}=*/gi;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/:@]+:[^\s/@]+@/gi;

/** Replaces credentials in a text and keeps the rest, including e-mail addresses. */
export function removeCredentials(text: string): string {
  return text
    .replace(CREDENTIAL, REMOVED)
    .replace(BEARER, `$1${REMOVED}`)
    .replace(URL_CREDENTIALS, `$1${REMOVED}@`);
}

/** Writing and reading UTF-8 turns half a character into the replacement that MongoDB stores too. */
const wellFormed = (text: string) => Buffer.from(text, 'utf8').toString('utf8');

/** `removed` lists the fields something was taken out of, for the log. It never holds a value. */
export function toStoredForm<T extends object>(entry: T): { entry: T; removed: string[] } {
  const removed: string[] = [];
  const store = (value: unknown, field: string): unknown => {
    if (typeof value === 'string') {
      const text = wellFormed(value);
      const clean = text && CREDENTIAL_FIELD.test(field) ? REMOVED : removeCredentials(text);
      if (clean !== text) removed.push(field);
      return clean;
    }
    if (Array.isArray(value)) return value.map((item) => store(item, field));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [wellFormed(key), store(item, key)]),
      );
    }
    return value;
  };
  return { entry: store(JSON.parse(JSON.stringify(entry)), '') as T, removed };
}
