/**
 * Connection strings with a password in them: `scheme://user:password@host`, JDBC addresses, and
 * the `Server=…;Password=…` form of ADO.NET and libpq.
 *
 * A password has no format, so most of this file says what is no leak: a reference to a variable, a
 * word that stands for a password, and a host that exists on one machine only or nowhere at all.
 */
import type { Block } from './secretBlocks';
import { followsPattern, isMadeUp, type Place } from './secretSamples';

/** `start` and `end` enclose the password itself. */
export interface Connection extends Block {
  user: string;
  password: string;
  host: string;
}

export type Verdict =
  /** To be reported. */
  | 'credential'
  /** Could be real by itself, but its surroundings mark it as test data or as public. */
  | 'excused'
  /** Visibly no credential. */
  | 'placeholder';

/** Longer addresses exist, but not with the password behind the first 600 characters. */
const MAX_ADDRESS = 600;
/** How far the other parts of a `Server=…;Password=…` string are looked for. */
const MAX_DISTANCE = 400;
const PORT = /^\d{1,5}$/;
const WEB = /^(?:https?|wss?|file|git|ssh)$/i;

export function connectionStrings(text: string): Connection[] {
  const found: Connection[] = [];
  for (let at = text.indexOf('://'); at !== -1; at = text.indexOf('://', at + 3)) {
    const scheme = schemeBefore(text, at);
    if (scheme === '') continue;
    const isWeb = WEB.test(scheme);
    const from = at + 3;
    const address = /^[^\s"'`<>\\]*/.exec(text.slice(from, from + MAX_ADDRESS))![0];
    const inQuery = isWeb ? null : fromQuery(address, from);
    const connection = inQuery ?? fromUserInfo(address, from, isWeb);
    if (connection) found.push(connection);
  }
  return [...found, ...keyValueStrings(text)];
}

function schemeBefore(text: string, at: number): string {
  let start = at;
  while (start > 0 && at - start < 32 && /[a-z0-9+.-]/i.test(text[start - 1]!)) start -= 1;
  return /[a-z][a-z0-9+.-]+$/i.exec(text.slice(start, at))?.[0] ?? '';
}

/** `user:password@host`. The last `@` counts, because passwords are often pasted unescaped. */
function fromUserInfo(address: string, offset: number, isWeb: boolean): Connection | null {
  const path = address.search(/[/?#]/);
  const authority = path === -1 ? address : address.slice(0, path);
  const colon = authority.indexOf(':');
  let at = authority.lastIndexOf('@');
  if (at === -1 && !isWeb && path !== -1 && !PORT.test(authority.slice(colon + 1))) {
    // `app:pa/ss@host`: what follows the colon is no port, so the slash belongs to the password.
    at = address.indexOf('@', path);
  }
  if (colon === -1 || colon >= at - 1) return null;
  return {
    start: offset + colon + 1,
    end: offset + at,
    user: address.slice(0, colon),
    password: address.slice(colon + 1, at),
    host: hostOf(address.slice(at + 1)),
  };
}

/** JDBC: `//host:5432/db?user=app&password=…` and `//host:1433;user=app;password=…`. */
function fromQuery(address: string, offset: number): Connection | null {
  const match = /[?&;](?:password|pwd|pass)=([^&;]+)/i.exec(address);
  if (!match) return null;
  const end = match.index + match[0].length;
  return {
    start: offset + end - match[1]!.length,
    end: offset + end,
    user: /[?&;](?:user|username|uid)=([^&;]+)/i.exec(address)?.[1] ?? '',
    password: match[1]!,
    host: hostOf(address),
  };
}

const hostOf = (text: string): string => /^(?:\[[0-9a-f:.]+\]|[^:/?#,;)|&]*)/i.exec(text)![0];

const STRING_ENDS = new Set('"\'`<>(){}\n');

/** `Server=db;User Id=app;Password=…` and `host=db user=app password=…`, all inside one string. */
function keyValueStrings(text: string): Connection[] {
  const found: Connection[] = [];
  let done = 0;
  for (const match of text.matchAll(/(?<![\w.$-])(?:password|pwd)=([^;"'`\s<>(){},]{5,200})/gi)) {
    // One string has one password, so the rest of a string that was read is not read again.
    if (match.index < done) continue;
    const end = match.index + match[0].length;
    let from = match.index;
    let to = end;
    while (from > 0 && match.index - from < MAX_DISTANCE && !STRING_ENDS.has(text[from - 1]!)) {
      from -= 1;
    }
    while (to < text.length && to - end < MAX_DISTANCE && !STRING_ENDS.has(text[to]!)) to += 1;
    done = to;

    const around = `;${text.slice(from, match.index)};${text.slice(end, to)}`;
    const host = /[;\s](?:server|data source|host|hostaddr|address|addr)=(?:tcp:)?([^;\s]+)/i.exec(
      around,
    );
    const user = /[;\s](?:user id|user name|username|user|uid)=([^;\s]+)/i.exec(around);
    const password = match[1]!;
    // `host=a.host;password=a.password` is minified code and names variables.
    if (!host || !user || /^[\w$]+(?:\.[\w$]+)+$/.test(password)) continue;
    found.push({
      start: end - password.length,
      end,
      user: user[1]!,
      password,
      host: hostOf(host[1]!),
    });
  }
  return found;
}

/**
 * Template syntax of the usual languages, regular expressions, and masks such as `****`. None of
 * these is a value.
 */
const REFERENCE =
  /\$\{|\{\{|\{[\w.$]{0,60}\}|#\{|^\$[A-Za-z_(]|^\[.*\]$|^%(?:\(\w{1,60}\))?[a-z]$|^%\w{1,60}%$|^__\w{1,60}__$|^[*.•xX#_-]+$|\[\^|[.\]][*+]\)/;

/** Words that stand for a password. A password made of nothing else is one that nobody uses. */
const STAND_INS = [
  'my|your|the|a|an|some|any|new|old|this|is|no|not|me|it|please|with|here|goes|super|top|very|strong|secure|real',
  'db|database|postgres|postgresql|mysql|mongo|mongodb|redis|user|username|root|admin|app|api|web|server|service',
  'proxy|smtp|mail|email|git|github|gitlab|npm|registry|deploy|ci|bot|guest|default|system|site|host',
  'dev|local|staging|prod|production|test|testing|demo|example|sample|dummy|fake|foo|bar|baz|random|generated',
  'password|passward|passwort|motdepasse|passwd|passw|passphrase|pass|word|pwd|pw|secret|token|key|credential|credentials|pat',
  'personal|access|auth|oauth|bearer|private|shared|master|primary|account|role|login|client|url|encoded|escaped',
  'change|changeme|replace|insert|enter|put|set|fill|in|placeholder|redacted|hidden|masked|removed',
  'hunter|letmein|qwerty|abc|none|null|undefined|value|string|correct|horse|battery|staple',
].join('|');
const STAND_IN = new RegExp(`^(?:(?:${STAND_INS})[-_. ]?)+$`);
/** One of these has to be among them. `admin` alone is a default that some servers do accept. */
const MEANS_PASSWORD =
  /pass|pwd|pw|secret|token|key|credential|change|replace|insert|placeholder|redacted|hidden|masked|removed|example|sample|dummy|fake|foo|bar|your|test|hunter|letmein|qwerty|abc|none|null|undefined|value|string|fill|set_?me|correct.?horse/;

const LOOK_ALIKES: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
};

/** "P%40ssw0rd123!" → "password": decoded, without digits at the end, letters for look-alikes. */
function plainWords(password: string): string {
  let text = password.slice(0, 64);
  try {
    text = decodeURIComponent(text);
  } catch {
    // A lone percent sign is part of the password.
  }
  return text
    .toLowerCase()
    .replace(/^[^a-z0-9@$]+|[^a-z@$]+$/g, '')
    .replace(/[013457@$]/g, (c) => LOOK_ALIKES[c]!);
}

function isStandIn(password: string): boolean {
  if (password.length < 5 || REFERENCE.test(password) || followsPattern(password)) return true;
  const plain = plainWords(password);
  return STAND_IN.test(plain) && MEANS_PASSWORD.test(plain);
}

/** What images and local set-ups ship with: the user name again, `postgres`, `root`, `guest`. */
function isDefault({ user, password, host }: Connection): boolean {
  const plain = plainWords(password).replace(/[-_. ]?(?:dev|local|test|pass|pw)$/, '');
  const names = [user, host].map((name) => name.toLowerCase());
  return (
    names.includes(password.toLowerCase()) ||
    names.includes(plain) ||
    STAND_IN.test(plain) ||
    /^(?:postgres|mysql|mariadb|mongo|redis|rabbit|rabbitmq|guest|minio|minioadmin|tiger|sa|docker)$/.test(
      plain,
    )
  );
}

const looksRandom = (password: string): boolean =>
  password.length >= 12 &&
  /\d/.test(password) &&
  /[A-Za-z]/.test(password) &&
  new Set(password).size >= 8 &&
  !isMadeUp(password);

export type HostKind = 'loopback' | 'reserved' | 'service' | 'private' | 'public';

const LOOPBACK =
  /^(?:(?:.+\.)?localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|host\.docker\.internal)$/i;
/** RFC 2606 and RFC 5737, and names that only stand for a host. */
const RESERVED = new RegExp(
  [
    String.raw`\.(?:example|test|invalid)$`,
    String.raw`^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d`,
    // `your-cluster.mongodb.net`, `cluster0.xxxxx.mongodb.net`, `db.example.com`
    String.raw`(?:^|\.)(?:your|x{3}|abcde|placeholder|example)[\w-]*(?:\.|$)`,
    String.raw`(?:^|\.)(?:my[-_]?)?(?:host|server|domain|company|site|website|foo|bar|baz|somewhere)\d*\.(?:com|net|org|io|dev|tld)$`,
    String.raw`^cluster\d*\.mongodb\.net$`,
  ].join('|'),
  'i',
);
const PRIVATE =
  /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d|\.(?:local|internal|intranet|lan|corp|home|svc)$/i;
const PUBLIC = /^(?:(?:[\w-]+\.)+[a-z][a-z0-9-]+|\d{1,3}(?:\.\d{1,3}){3})\.?$/i;

/** `service` is a name without a dot, as in a compose file, or no literal name at all. */
export function hostKind(host: string): HostKind {
  if (LOOPBACK.test(host)) return 'loopback';
  if (RESERVED.test(host)) return 'reserved';
  if (PRIVATE.test(host)) return 'private';
  return PUBLIC.test(host) ? 'public' : 'service';
}

export function judgeConnection(connection: Connection, place: Place): Verdict {
  const { password, host, user } = connection;
  const kind = hostKind(host);
  if (isStandIn(password) || kind === 'loopback' || kind === 'reserved') return 'placeholder';
  if (user.toLowerCase() === 'anonymous') return 'placeholder';
  if (kind !== 'public' && isDefault(connection)) return 'placeholder';
  // Tests and documentation need an address to show. There, only a generated password is a surprise.
  if (place.isTest || place.isExample) {
    return kind === 'public' && looksRandom(password) ? 'credential' : 'excused';
  }
  // A host without a dot, such as `db`, is a container of the same compose file.
  return kind === 'service' && !looksRandom(password) ? 'excused' : 'credential';
}
