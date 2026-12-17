import { createHmac } from 'node:crypto';

/**
 * Credentials for the tests of the secret scan. Nobody issued them, and none is written down in a
 * file: they are put together here from a prefix and a random part. Otherwise the scan itself, and
 * the push protection of the Git host, would report this repository.
 *
 * The random part comes from a seed, so a test that passes once passes always.
 */

const DIGITS = '0123456789';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
export const HEX = `${DIGITS}abcdef`;
export const LETTERS = LOWER + UPPER;
export const ALPHANUMERIC = DIGITS + LETTERS;
export const URL_SAFE = `${ALPHANUMERIC}-_`;
export const BASE64 = `${ALPHANUMERIC}+/`;
export const BASE32 = `${UPPER}234567`;
const CAPITALS = UPPER + DIGITS;
/** For numbers, which do not start with a zero. */
const NUMBER = '123456789';

let state = 0x5eed;
/** The mulberry32 generator. Simpler ones repeat themselves, which the scan takes for a pattern. */
function nextRandom(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let mixed = Math.imul(state ^ (state >>> 15), state | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  return (mixed ^ (mixed >>> 14)) >>> 0;
}

export const random = (length: number, alphabet = ALPHANUMERIC): string =>
  Array.from({ length }, () => alphabet[nextRandom() % alphabet.length]).join('');

/** Keeps a prefix out of the source text. */
const glue = (...parts: string[]): string => parts.join('');

const encoded = (value: unknown, encoding: BufferEncoding = 'base64'): string =>
  Buffer.from(JSON.stringify(value)).toString(encoding);

const uuid = (): string => [8, 4, 4, 4, 12].map((length) => random(length, HEX)).join('-');

/**
 * One credential for every format that the scan knows. The name starts with the id of the rule;
 * what follows tells the formats of one issuer apart.
 */
export const ISSUED: Record<string, () => string> = {
  'aws-access-key': () => glue('AK', 'IA', random(16, BASE32)),
  'google-oauth-secret': () => glue('GOC', 'SPX-', random(28, URL_SAFE)),
  'google-oauth-token': () => glue('1/', '/04', random(80, URL_SAFE)),
  'google-api-key': () => glue('AI', 'za', random(35, URL_SAFE)),
  'amazon-bedrock-key': () => glue('AB', 'SK', random(128, BASE64)),
  'digitalocean-token': () => glue('dop', '_v1_', random(64, HEX)),
  'cloudflare-token': () => glue('cf', 'ut_', random(48)),
  'vercel-token': () => glue('vc', 'p_', random(56)),
  'heroku-key': () => glue('HR', 'KU-AA', random(58, URL_SAFE)),
  'fly-token': () => glue('fo', '1_', random(43, URL_SAFE)),
  'fly-token (scoped)': () => glue('fm', '2_', random(600, BASE64), '=='),
  'supabase-secret-key': () => glue('sb', '_secret_', random(22, URL_SAFE), '_', random(8)),
  'planetscale-credential': () => glue('pscale', '_pw_', random(43, URL_SAFE)),
  'vault-token': () => glue('hv', 's.', random(95, URL_SAFE)),
  'doppler-token': () => glue('dp', '.pt.', random(43)),
  'doppler-token (service)': () => glue('dp', '.st.prd_eu.', random(43)),
  'github-token': () => glue('gh', 'p_', random(36)),
  'github-token (app)': () => glue('gh', 's_', random(36)),
  'github-token (app, signed)': () =>
    glue('gh', 's_', random(7, DIGITS), '_', jwt({ iss: random(7, DIGITS), jti: random(20) })),
  'github-token (fine-grained)': () => glue('github', '_pat_', random(22), '_', random(59)),
  'gitlab-token': () => glue('gl', 'pat-', random(20, URL_SAFE)),
  'npm-token': () => glue('np', 'm_', random(36)),
  'pypi-token': () => glue('py', 'pi-AgE', random(160, URL_SAFE)),
  'docker-token': () => glue('dckr', '_pat_', random(27, URL_SAFE)),
  'slack-token': () =>
    glue('xo', 'xb-', random(12, NUMBER), '-', random(13, NUMBER), '-a1', random(22)),
  'slack-token (app)': () =>
    glue('xa', 'pp-1-A0', random(9, CAPITALS), '-', random(13, NUMBER), '-a1', random(62, HEX)),
  'slack-token (workflow)': () =>
    glue('xw', 'fp-', random(12, NUMBER), '-', random(13, NUMBER), '-a1', random(30)),
  'slack-webhook': () =>
    glue(
      'https://hooks.slack',
      '.com/services/T',
      random(10, CAPITALS),
      '/B',
      random(10, CAPITALS),
      '/',
      random(24),
    ),
  'discord-webhook': () =>
    glue('https://discord', '.com/api/webhooks/', random(19, NUMBER), '/', random(68, URL_SAFE)),
  'teams-webhook': () =>
    glue(
      'https://acme.webhook',
      '.office.com/webhookb2/',
      `${uuid()}@${uuid()}/IncomingWebhook/${random(32, HEX)}/${uuid()}`,
    ),
  'sendgrid-key': () => glue('S', 'G.', random(22, URL_SAFE), '.', random(43, URL_SAFE)),
  'resend-key': () => glue('r', 'e_', random(8), '_', random(24)),
  'brevo-key': () => glue('xkey', 'sib-', random(64, HEX), '-', random(16)),
  'stripe-key': () => glue('sk', '_live_51', random(97)),
  'webhook-secret': () => glue('wh', 'sec_', random(32)),
  'shopify-token': () => glue('shp', 'at_', random(32, HEX)),
  'xai-key': () => glue('xa', 'i-', random(80)),
  'sk-key': () => glue('s', 'k-proj-', random(48)),
  'model-provider-key': () => glue('gs', 'k_', random(52)),
  'hf-token': () => glue('h', 'f_', random(34, LETTERS)),
  'linear-key': () => glue('lin', '_api_', random(40)),
  'notion-token': () => glue('nt', 'n_', random(46)),
  'figma-token': () => glue('fi', 'gd_', random(40, URL_SAFE)),
  'atlassian-token': () => glue('ATA', 'TT3', random(180, URL_SAFE), '=', random(8, HEX)),
  'sentry-token': () => glue('snt', 'ryu_', random(64, HEX)),
  'sentry-token (organization)': () =>
    glue('snt', 'rys_', encoded({ iat: 1.7e9, org: random(6), url: '' }), '_', random(43, BASE64)),
  'grafana-token': () => glue('gl', 'sa_', random(32), '_', random(8, HEX)),
  'grafana-token (cloud)': () => glue('gl', 'c_', encoded({ o: random(6), k: random(24) })),
  'postman-key': () => glue('PM', 'AK-', random(24, HEX), '-', random(34, HEX)),
  'airtable-token': () => glue('pa', 't', random(14), '.', random(64, HEX)),
  'databricks-token': () => glue('da', 'pi', random(32, HEX)),
  'pulumi-token': () => glue('pu', 'l-', random(40, HEX)),
  'bifrost-api-key': () => glue('bf', 'k_', random(43, URL_SAFE)),
};

/** "github-token (app)" → "github-token". */
export const ruleOf = (name: string): string => name.split(' ')[0]!;

export const githubToken = ISSUED['github-token']!;
export const awsKeyId = ISSUED['aws-access-key']!;
export const stripeKey = ISSUED['stripe-key']!;

/** A signed token with these claims. `alg` can be changed to show an unsigned one. */
export function jwt(claims: Record<string, unknown>, header: Record<string, unknown> = {}): string {
  const start = encoded({ alg: 'HS256', typ: 'JWT', ...header }, 'base64url');
  const body = `${start}.${encoded(claims, 'base64url')}`;
  return `${body}.${createHmac('sha256', 'a key for tests').update(body).digest('base64url')}`;
}

/** The start of an RSA key in PKCS#8 form, with the length of everything that follows. */
const PKCS8 = [0x30, 0x82, 0x04, 0xbd, 0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48];

/** The data of a private key as base64 lines, without its first and last line. */
export function keyLines(): string[] {
  const bytes = Buffer.alloc(0x4bd + 4);
  Buffer.from(PKCS8).copy(bytes);
  for (let i = PKCS8.length; i < bytes.length; i += 1) bytes[i] = nextRandom() & 0xff;
  return bytes.toString('base64').match(/.{1,64}/g)!;
}

const line = (edge: 'BEGIN' | 'END', kind: string): string => `-----${edge} ${kind}-----`;

export const pem = (lines: readonly string[] = keyLines(), kind = 'PRIVATE KEY'): string =>
  [line('BEGIN', kind), ...lines, line('END', kind), ''].join('\n');

/** `scheme://user:password@host/app`, with a password that nobody would choose. */
export const address = (
  host: string,
  { scheme = 'postgresql', user = 'app', password = random(16) } = {},
): string => `${scheme}://${user}:${password}@${host}/app`;
