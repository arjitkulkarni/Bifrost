/**
 * Tells invented values from issued ones. A false alarm blocks a pull request, so a placeholder or
 * a published example is never reported.
 *
 * An issued credential is random, and random text has no words, does not count and does not repeat
 * itself. Only that is used here. A value that could have been issued is treated as issued, also in
 * a test: people do paste real tokens there.
 */

/** Enough to recognise a made-up value, and few enough to keep every check below cheap. */
const INSPECTED = 80;

/**
 * Words nobody finds in random text. Four letters are the minimum: shorter ones appear by chance.
 * They only count in one consistent case, which makes a chance hit about a thousand times rarer.
 */
const WORDS = [
  'your',
  'here',
  'fake',
  'mock',
  'test',
  'demo',
  'todo',
  'dummy',
  'sample',
  'example',
  'invalid',
  'expired',
  'revoked',
  'redacted',
  'replace',
  'insert',
  'change',
  'placeholder',
  'random',
  'secret',
  'token',
  'password',
  'private',
  'value',
  'string',
  'hello',
  'world',
  'foobar',
  'qwerty',
  'github',
  'gitlab',
  'stripe',
];

const PLACEHOLDER_WORD = new RegExp(
  WORDS.flatMap((w) => [w, w.toUpperCase(), w[0]!.toUpperCase() + w.slice(1)]).join('|'),
);

/**
 * Values that are printed in the documentation of a provider or built into its local emulator.
 * They are stored without their prefix, so that this file holds nothing a scanner would report.
 */
const PUBLISHED = [
  '4eC39HqLyjWDarjtT1zdp7dc', // Stripe API reference
  'BQokikJOvBiI2HlWgH4olfQ2', // Stripe API reference, older
  '26PHem9AhJZvU623DfE1x4sd', // Stripe documentation
  '16C7e42F292c6912E7710c838347Ae178B4a', // GitHub REST documentation
  'Eby8vdM02xNOcqFlqUwJPLlm', // Azure storage emulator
  'C2y6yDjf5/R+ob0N8A7Cgv30', // Azure Cosmos DB emulator
  'MfKQ9r8GKYqrTwjUPD8ILPZI', // Svix webhook documentation
  'C7VJTUt9Us8cKj', // RSA key on jwt.io
  'pdFZKVeTuE8sk7oOHcbrzqqy', // Slack API documentation
];

/** `value` is the random part of a credential, without the prefix that names its issuer. */
export function isMadeUp(value: string): boolean {
  const text = value.slice(0, INSPECTED);
  return (
    PLACEHOLDER_WORD.test(text) ||
    isOneOfFew(text) ||
    followsPattern(text) ||
    readsAsWords(text) ||
    isPublished(value)
  );
}

export const isPublished = (value: string): boolean =>
  PUBLISHED.some((sample) => value.includes(sample));

/** "xxxxxxxx", "abcabcabc", "12345678", "a1b2c3d4": typed by holding or following keys. */
export function followsPattern(value: string): boolean {
  const text = value.slice(0, INSPECTED);
  return (
    /x{4}|X{4}|\*{4}|(.)\1{6}/.test(text) ||
    /12345678|abcdefgh/i.test(text) ||
    repeats(text) ||
    counts(text)
  );
}

/**
 * "aaaabbbbaaaabbbb", and "askjdh12kjhaskd3hk12" from fingers that stay in one place. The limits
 * are so low that one random value in a hundred thousand is below them.
 */
function isOneOfFew(text: string): boolean {
  const plain = text.replace(/[^A-Za-z0-9]+/g, '');
  const { length } = plain;
  if (length < 16) return false;
  const used = new Set(plain).size;
  if (/^[a-f0-9]+$/i.test(plain)) return used <= (length < 24 ? 5 : 7);
  const isMixed = /[a-z]/.test(plain) && /[A-Z]/.test(plain);
  return used <= Math.min(length, 36) * (isMixed ? 0.5 : 0.4);
}

/** "abc123abc123": the text is one unit, written at least twice. */
function repeats(text: string): boolean {
  for (let unit = 1; unit <= text.length / 2; unit += 1) {
    if (text.startsWith(text.slice(unit))) return true;
  }
  return false;
}

/**
 * "abcdef123456", "a1b2c3d4" and "aB3cD4eF5" are typed by following the alphabet with one, two or
 * three fingers. In random text such steps happen too, but never in half of the places.
 */
function counts(text: string): boolean {
  // Short and hexadecimal texts come closer to half by chance.
  const limit = text.length < 24 || /^[a-f0-9]+$/i.test(text) ? 0.5 : 0.45;
  return (
    stepShare(text, 1, 1) > limit || stepShare(text, 2, 1) > limit || stepShare(text, 3, 2) > 0.7
  );
}

/** Share of characters at most `reach` away from the one `stride` places before, ignoring case. */
function stepShare(text: string, stride: number, reach: number): number {
  const lower = text.toLowerCase();
  let steps = 0;
  for (let i = stride; i < lower.length; i += 1) {
    if (Math.abs(lower.charCodeAt(i) - lower.charCodeAt(i - stride)) <= reach) steps += 1;
  }
  return lower.length > stride ? steps / (lower.length - stride) : 0;
}

const NAME = /^[A-Z]?[a-z]{2,}(?:[A-Z][a-z]{2,})*$/;
/** Parts of a longer name: "MAX", "v2", "sha256", "k8s", "2024". */
const NAME_PART = /^(?:[a-z]*\d{0,4}[a-z]*|[A-Z]*\d{0,4}[A-Z]*)$/;

/**
 * "not-a-real-key-42", "requiredTypesForDisplay", and "1234-1234-1234-4ddbc1" with a part that
 * comes back.
 */
function readsAsWords(text: string): boolean {
  const parts = text.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (parts.length < 2) return NAME.test(text) || readsAsCapitals(text);
  const long = parts.filter((part) => part.length >= 4);
  return (
    new Set(long).size < long.length ||
    parts.every((part) => NAME.test(part) || NAME_PART.test(part))
  );
}

/**
 * "PACIFICNORTHEAST", which makes a key id of the AWS kind out of the name of a region. AWS does
 * issue ids without a digit, but random letters have fewer vowels and include a J, Q, X or Z.
 */
const readsAsCapitals = (text: string): boolean =>
  /^[A-IK-PR-WY]{8,}$/.test(text) && text.replace(/[^AEIOU]/g, '').length * 3 >= text.length;

/**
 * Some prefixes, such as `sk-`, also start ordinary names. An issued key has a long random block or
 * a UUID, and a name like `sk-circle-fade-dot` has neither.
 */
export const hasRandomBlock = (text: string): boolean =>
  text
    .split(/[^A-Za-z0-9]+/)
    .some((part) => part.length >= 16 && /\d/.test(part) && /[A-Za-z]/.test(part)) ||
  /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i.test(text);

/**
 * Where a file lives decides how much is needed to report a credential that anybody can make up,
 * such as a private key or a password. It decides nothing about tokens that only a provider issues.
 */
export interface Place {
  /** Test code and its data. */
  isTest: boolean;
  /** Documentation, examples and templates. */
  isExample: boolean;
}

const TEST_WORDS = words(
  'test tests testing testdata spec specs e2e cypress playwright conftest stories snapshots fixture fixtures mock mocks fake fakes stub stubs',
);
const EXAMPLE_WORDS = words('doc docs documentation example examples sample samples demo demos');
/** Only as part of a file name: the folder `templates` of a Helm chart is what gets deployed. */
const TEMPLATE_WORDS = words('template tmpl tpl dist readme changelog');
const PROSE = /\.(?:mdx?|markdown|rst|adoc)$/i;

function words(list: string): ReadonlySet<string> {
  return new Set(list.split(' '));
}

/** "src/__tests__/JWTHelper.test.ts" → src, tests, jwt, helper, test, ts. */
const wordsOf = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, (m, a?: string, b?: string) =>
      a && b ? `${a} ${b}` : `${m} `,
    )
    .toLowerCase()
    .split(/[^a-z0-9]+/);

export function placeOf(path: string): Place {
  const all = wordsOf(path);
  const name = wordsOf(path.slice(path.lastIndexOf('/') + 1));
  return {
    isTest: all.some((w) => TEST_WORDS.has(w)),
    isExample:
      PROSE.test(path) ||
      all.some((w) => EXAMPLE_WORDS.has(w)) ||
      name.some((w) => TEMPLATE_WORDS.has(w)),
  };
}

/** Text around a value, on its own line or in the name of its file, that calls the value invented. */
export const saysFake = (text: string): boolean =>
  /fake|dummy|bogus|placeholder|invalid|expired|revoked|malformed|not[-_ ]?(?:a[-_ ]?)?(?:real|valid)/i.test(
    text,
  );

/** The same for text in a test: there, these words name the purpose of the value as well. */
export const saysSpecimen = (text: string): boolean =>
  saysFake(text) || /mock|example|sample|redact|mask|scrub|saniti[sz]e|censor|leak/i.test(text);

/** For keys that anybody can generate, being called a test key is enough. */
export const saysThrowaway = (text: string): boolean =>
  saysSpecimen(text) ||
  wordsOf(text).some((w) => w === 'test' || w === 'tests' || w === 'demo' || w === 'testing') ||
  /snake-?oil|self-?signed|insecure|throw-?away|localhost/i.test(text);

/** "prod-key.pem": a key that a test should not have. */
export const saysInUse = (text: string): boolean =>
  wordsOf(text).some((w) => w === 'prod' || w === 'production' || w === 'live' || w === 'staging');
