/**
 * Secret and PII scrubbing for everything that crosses the AI boundary.
 *
 * Why this exists: the AI layer sends evidence text (titles, summaries, failing test messages,
 * short log excerpts) to xAI and stores model output that is later posted to GitHub. Evidence
 * comes from repositories and tool output, so it can contain credentials someone committed or a
 * test printed. Every string sent to the model or persisted from it passes through `redact()`.
 *
 * Design decisions:
 * - Pattern-based and deliberately aggressive: a false positive costs a word in an explanation,
 *   a false negative leaks a credential to a third party.
 * - Order matters: multi-line PEM blocks and URL credentials are removed before the generic
 *   key=value and email rules so the narrower rule wins.
 * - Email addresses become `[email]` (author identity is not needed to explain evidence).
 * - Linear time: the text can be the output of a test that somebody wrote to keep this server busy.
 *   A pattern that begins with a repetition therefore starts only where a run of such characters
 *   starts (the lookbehinds below). Otherwise each character of a long run is tried as a start.
 */

export const REDACTED = '[REDACTED]';
export const EMAIL_PLACEHOLDER = '[email]';

const SECRET_WORD =
  '(?:secret|token|password|passwd|pwd|apikey|api[ _-]?key|private[ _-]?key|private|credential|client[ _-]?secret)';

/**
 * Explanations name a file and a line, and a file can be called `token.ts`. These two checks keep
 * such a reference readable. Both only accept what a credential does not look like.
 */
const SOURCE_FILE =
  /\.(?:[cm]?[jt]sx?|json|vue|svelte|astro|css|s[ac]ss|html?|mdx?|ya?ml|sql|prisma|graphql|py|rb|go|java|kt|php|cs|rs|sh):$/i;
const isLineOfFile = (key: string, value: string): boolean =>
  SOURCE_FILE.test(key) && /^\d{1,6}(?::\d{1,6})?\.?$/.test(value);

/** Characters of a key as configuration files and environments write it. */
const KEY = '[A-Za-z0-9_.-]';

/** Words as people put them together: `LineChart`, `apiKeys`, `v2` at most at the end. */
const WORDS = /^(?:[A-Z]{1,4})?[a-z]{2,}(?:[A-Z]{1,4}[a-z]{2,})*[A-Z]{0,5}\d{0,3}$/;
const isPath = (text: string): boolean =>
  text.includes('/') && text.split(/[/_-]/).every((part) => part === '' || WORDS.test(part));

interface Rule {
  name: string;
  pattern: RegExp;
  replace: string | ((match: string, ...groups: string[]) => string);
}

const RULES: Rule[] = [
  {
    name: 'pem-private-key',
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: REDACTED,
  },
  {
    // scheme://user:password@host — connection strings and authenticated URLs.
    name: 'url-credentials',
    pattern: /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/:@]+:[^\s/@]+@/gi,
    replace: (_m, scheme: string) => `${scheme}${REDACTED}@`,
  },
  {
    name: 'bearer',
    pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replace: `Bearer ${REDACTED}`,
  },
  {
    name: 'github-token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
    replace: REDACTED,
  },
  { name: 'github-pat', pattern: /\bgithub_pat_[A-Za-z0-9_]{16,}/g, replace: REDACTED },
  { name: 'xai-key', pattern: /\bxai-[A-Za-z0-9_-]{16,}/g, replace: REDACTED },
  { name: 'sk-key', pattern: /\bsk-[A-Za-z0-9_-]{16,}/g, replace: REDACTED },
  { name: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, replace: REDACTED },
  { name: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: REDACTED },
  {
    // JWTs (header starts with eyJ) and other three-part base64url tokens with long segments.
    name: 'jwt',
    pattern:
      /\beyJ[A-Za-z0-9_-]{5,2000}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}|(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
    replace: REDACTED,
  },
  {
    // key=value / key: value / "key": "value" where the key names a secret. Whether it does is
    // asked once per key. Only "api key", "private key" and "client secret" may contain a space.
    name: 'secret-assignment',
    pattern: new RegExp(
      `(?<!${KEY})(?=${KEY}*${SECRET_WORD})` +
        `((?:${KEY}*(?:api|private|client) (?=key|secret))?${KEY}+["']?\\s*[=:]\\s*)` +
        `(["']?)(?!\\[REDACTED\\])([^\\s"'&,;)}\\]]+)\\2`,
      'gi',
    ),
    replace: (match, lead: string, quote: string, value: string) =>
      isLineOfFile(lead, value) ? match : `${lead}${quote}${REDACTED}${quote}`,
  },
  {
    // A long hex/base64 blob right after a secret word ("token abc123…", "secret -> 9f8e…").
    name: 'secret-near-word',
    pattern: new RegExp(`(${SECRET_WORD}\\W{1,5})([A-Za-z0-9+/_=-]{33,})`, 'gi'),
    replace: (match, lead: string, blob: string) => (isPath(blob) ? match : `${lead}${REDACTED}`),
  },
  {
    // …and the reverse order ("9f8e… is the api key").
    name: 'secret-before-word',
    pattern: new RegExp(
      `(?<![A-Za-z0-9+/_=-])[A-Za-z0-9+/_=-]{33,}(?=\\W{1,12}(?:is\\s+the\\s+|as\\s+)?${SECRET_WORD})`,
      'gi',
    ),
    replace: (blob) => (isPath(blob) ? blob : REDACTED),
  },
  {
    // The outer repetition is for addresses with nothing but a sign between them.
    name: 'email',
    pattern:
      /(?<![A-Za-z0-9._%+-])(?:[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b)+/g,
    replace: EMAIL_PLACEHOLDER,
  },
];

/** Replace secret-looking substrings with `[REDACTED]` and email addresses with `[email]`. */
export function redact(text: string): string {
  if (!text) return text;
  let out = text;
  for (const rule of RULES) {
    out =
      typeof rule.replace === 'string'
        ? out.replace(rule.pattern, rule.replace)
        : out.replace(
            rule.pattern,
            rule.replace as (substring: string, ...args: string[]) => string,
          );
  }
  return out;
}

/** True when `redact` would change the text (used for validation notes and tests). */
export const containsSensitive = (text: string): boolean => redact(text) !== text;

/**
 * Apply `redact` to every string inside a JSON-like value (objects, arrays, primitives).
 * Object keys are kept; non-plain objects (Dates, ObjectIds) are returned unchanged.
 */
export function redactDeep<T>(value: T, depth = 0): T {
  if (depth > 32) return value;
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = redactDeep(v, depth + 1);
    return out as T;
  }
  return value;
}
