/**
 * Searches one text for credentials. What leaves this file is a rule, a label and two positions,
 * never a value: evidence is stored, shown to other people and sent to a language model.
 */
import { privateKeys, signedJwts, type JwtBlock } from './secretBlocks';
import { NAMED_RULES } from './secretNames';
import {
  followsPattern,
  hasRandomBlock,
  isMadeUp,
  placeOf,
  saysFake,
  saysInUse,
  saysSpecimen,
  saysThrowaway,
  type Place,
} from './secretSamples';
import { MAX_TOKEN_LENGTH, TOKEN_RULES, type TokenRule } from './secretTokens';
import { connectionStrings, hostKind, judgeConnection, type Verdict } from './secretUrls';

export interface SecretHit {
  rule: string;
  label: string;
  start: number;
  end: number;
  verdict: Verdict;
}

interface Source extends Place {
  text: string;
  fileName: string;
}

interface RankedHit {
  hit: SecretHit;
  rank: number;
}

/** Everything the rules see, by position. Two rules can see the same text. */
function allHits(text: string, path: string): RankedHit[] {
  const source = { ...placeOf(path), text, fileName: path.slice(path.lastIndexOf('/') + 1) };
  // The earlier ones know more about what they see.
  const byRule = [
    issuedTokens(source),
    keyBlocks(source),
    webTokens(source),
    namedValues(source),
    passwordsInAddresses(source),
  ];
  return byRule
    .flatMap((hits, rank) => hits.map((hit) => ({ hit, rank })))
    .sort((a, b) => a.hit.start - b.hit.start || a.rank - b.rank);
}

export function findSecrets(text: string, path: string): SecretHit[] {
  const kept: RankedHit[] = [];
  for (const next of allHits(text, path)) {
    const last = kept.at(-1);
    if (!last || next.hit.start >= last.hit.end) kept.push(next);
    else if (next.rank < last.rank) kept[kept.length - 1] = next;
  }
  return kept.map(({ hit }) => hit);
}

function issuedTokens(source: Source): SecretHit[] {
  const { text } = source;
  const hits: SecretHit[] = [];
  for (const rule of TOKEN_RULES) {
    for (const prefix of rule.starts) {
      let next = 0;
      for (let at = text.indexOf(prefix); at !== -1; at = text.indexOf(prefix, next)) {
        const from = at + prefix.length;
        next = from;
        if (!startsWord(text, at)) continue;
        const match = rule.rest.exec(text.slice(from, from + MAX_TOKEN_LENGTH));
        if (!match) continue;
        const end = from + match[0].length;
        // Goes on after the longest form this kind has, so it is something else.
        if (isAlphanumeric(text[end])) continue;
        const random = match[1] ?? match[0];
        if (rule.isAmbiguous && !hasRandomBlock(random)) continue;
        next = end;
        const verdict = judgeToken(source, rule, random, at, end);
        hits.push({ rule: rule.id, label: rule.label, start: at, end, verdict });
      }
    }
  }
  return hits;
}

function judgeToken(
  source: Source,
  rule: Pick<TokenRule, 'id'>,
  random: string,
  start: number,
  end: number,
): Verdict {
  const { text } = source;
  const isShortened = /\.{3}|…|\*\*/.test(text.slice(end - 3, end + 3));
  // Next to a value that looks real, the ids in front of it can give it away: `xoxb-1234567890-…`.
  if (isShortened || isMadeUp(random) || followsPattern(text.slice(start, end))) {
    return 'placeholder';
  }
  if (rule.id === 'google-api-key' && isPublicGoogleKey(source, start, end)) return 'excused';
  return isSpecimen(source, start, end) ? 'excused' : 'credential';
}

/**
 * In a test or a document, a value that could be real is taken for an example only when the text
 * next to it says so. The folder is not enough: that is where real tokens get pasted.
 */
function isSpecimen(source: Source, start: number, end: number): boolean {
  if (!source.isTest && !source.isExample) return false;
  const around = textAround(source.text, start, end);
  if (saysFake(around) || saysFake(source.fileName)) return true;
  return (
    source.isTest &&
    (saysSpecimen(around) || /redact|mask|scrub|saniti[sz]e|censor/i.test(source.fileName))
  );
}

/**
 * Google API keys of web maps and Firebase apps are sent to every browser and are no secret. Keys
 * of other Google services look the same, so the place has to show which kind it is.
 */
function isPublicGoogleKey({ text, fileName }: Source, start: number, end: number): boolean {
  const around = textAround(text, start, end);
  if (/firebase|maps|(?:^|[^A-Za-z])(?:VITE|REACT_APP|(?:\w{1,10}_)?PUBLIC)_/i.test(around)) {
    return true;
  }
  if (/^google-?services?(?:-info)?.*\.(?:json|plist)$/i.test(fileName)) return true;
  const near = text.slice(Math.max(0, start - 400), end + 400);
  // Mobile apps name the map service next to the key: AndroidManifest.xml, app.json, AppDelegate.
  if (/geo\.API_KEY|GMSServices|googleMaps/.test(near)) return true;
  return /\b(?:apiKey|api_key)\b/.test(around) && /authDomain|messagingSenderId/.test(near);
}

function keyBlocks(source: Source): SecretHit[] {
  return privateKeys(source.text).map(({ start, end }) => {
    const account = serviceAccountOf(source.text, start, end);
    return {
      rule: account === null ? 'private-key' : 'google-service-account',
      label: account === null ? 'private key' : 'Google service account key',
      start,
      end,
      verdict: judgeKey(source, start, end, account),
    };
  });
}

/**
 * Anybody can generate a key, and tests do. So a key in a test is only reported when its name says
 * that it is in use. The key of a service account was issued, and there the account decides.
 */
function judgeKey(source: Source, start: number, end: number, account: string | null): Verdict {
  const isKeyFile = /\.(?:pem|key|pk?8|ppk|asc|crt|cer|json|txt|b64)$/i.test(source.fileName);
  const names = `${textAround(source.text, start, end)} ${isKeyFile ? source.fileName : ''}`;
  // "localhost-key.pem" protects a development server, wherever the file is.
  if (isKeyFile && /localhost|self-?signed|snake-?oil/i.test(source.fileName)) return 'excused';
  if (account !== null) {
    const isTestData = source.isTest || source.isExample;
    return isTestData && saysThrowaway(account) ? 'excused' : 'credential';
  }
  if (source.isTest) return saysInUse(names) ? 'credential' : 'excused';
  return source.isExample && saysThrowaway(names) ? 'excused' : 'credential';
}

/** The address of the account a key file belongs to; null for any other key. */
function serviceAccountOf(text: string, start: number, end: number): string | null {
  const near = `${text.slice(Math.max(0, start - 1000), start)}\n${text.slice(end, end + 1000)}`;
  if (!/"type"\s{0,9}:\s{0,9}"service_account"/.test(near)) return null;
  return /"client_email"\s{0,9}:\s{0,9}"([^"]{0,200})"/.exec(near)?.[1] ?? '';
}

function webTokens(source: Source): SecretHit[] {
  return signedJwts(source.text).map((token) => ({
    rule: 'jwt',
    label: 'signed web token (JWT)',
    start: token.start,
    end: token.end,
    verdict: judgeJwt(source, token),
  }));
}

/** A token signed by a test with its own key opens nothing, one from a real login service does. */
function judgeJwt(source: Source, { start, end, issuer, isPublic }: JwtBlock): Verdict {
  if (isPublic) return 'excused';
  const host = /^(?:https?:\/\/)?([^/:?#\s]+)/i.exec(issuer ?? '')?.[1] ?? '';
  const kind = hostKind(host);
  if (kind === 'loopback' || kind === 'reserved') return 'placeholder';
  // `@ApiProperty({ example: 'eyJ…' })` and `// e.g. eyJ…` describe an interface.
  const isExample = /\b(?:examples?|samples?|e\.g\.)(?![\w-])/i.test(
    textAround(source.text, start, end),
  );
  if ((isExample || source.isTest || source.isExample) && kind !== 'public') return 'excused';
  return isSpecimen(source, start, end) ? 'excused' : 'credential';
}

function namedValues(source: Source): SecretHit[] {
  return NAMED_RULES.flatMap((rule) =>
    [...source.text.matchAll(rule.pattern)].flatMap((match) => {
      const value = match[1]!;
      const end = match.index + match[0].length;
      const start = end - value.length;
      // A hash or a number of the same length has only one kind of letters.
      if (rule.id === 'aws-secret-key' && !(/[a-z]/.test(value) && /[A-Z]/.test(value))) return [];
      const isLocal =
        rule.id === 'npm-registry-login' &&
        /localhost|127\.0\.0\.1/.test(textAround(source.text, start, end));
      const verdict = isLocal ? 'placeholder' : judgeToken(source, rule, value, start, end);
      return [{ rule: rule.id, label: rule.label, start, end, verdict }];
    }),
  );
}

function passwordsInAddresses(source: Source): SecretHit[] {
  return connectionStrings(source.text).map((connection) => {
    const { start, end } = connection;
    const verdict = judgeConnection(connection, source);
    return {
      rule: 'connection-string',
      label: 'connection string with a password',
      start,
      end,
      verdict: verdict === 'credential' && isSpecimen(source, start, end) ? 'excused' : verdict,
    };
  });
}

/**
 * The line around a value, without the value. A long value often stands alone below its name, so
 * the line before is added then. Both are capped: a minified file is one line.
 */
function textAround(text: string, start: number, end: number): string {
  const before = text.slice(Math.max(0, start - 200), start).split('\n');
  const own = before.pop()!;
  const above = /\w/.test(own) ? '' : (before.pop() ?? '');
  const after = text.slice(end, end + 100).split('\n', 1)[0]!;
  return `${above}\n${own}\n${after}`;
}

const isAlphanumeric = (char: string | undefined): boolean =>
  char !== undefined && /[A-Za-z0-9]/.test(char);

/** `\n` and `%3D` end with a letter or digit as well, but they separate words. */
const startsWord = (text: string, at: number): boolean =>
  !isAlphanumeric(text[at - 1]) ||
  /(?:\\[nrt]|%[0-9A-Fa-f]{2})$/.test(text.slice(Math.max(0, at - 3), at));

export const HIDDEN = '[hidden]';

/**
 * `--password x`, `API_TOKEN=x`, `Bearer x`, `-u name:x`: no known format, but the words before it
 * say enough to keep the value out of sight. A reference such as `$TOKEN` stays readable.
 */
const ASSIGNED =
  /(--[\w-]{0,40}(?:password|secret|token|key)[\w-]{0,40}[=\s]|\b\w{0,40}(?:password|passwd|pwd|secret|token|key)\w{0,40}=|\bBearer\s|\s-u\s{0,3}[^\s:]{1,80}:)(?!["']?[$%[])("[^"]*"?|'[^']*'?|[^\s"']+)/gi;

/**
 * The same text without anything that looks like a credential, for paths and commands that are
 * printed. Samples are hidden too: here a mistake costs a word, not a blocked pull request.
 */
export function hideSecrets(text: string): string {
  let shown = '';
  let from = 0;
  for (const { hit } of allHits(text, '')) {
    // Where two rules overlap, the parts that only one of them sees are hidden as well.
    if (hit.start >= from) shown += text.slice(from, hit.start) + HIDDEN;
    from = Math.max(from, hit.end);
  }
  return (shown + text.slice(from)).replace(ASSIGNED, `$1${HIDDEN}`);
}
