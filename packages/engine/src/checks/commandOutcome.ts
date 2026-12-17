/**
 * Can a command report a failure at all? `npm test || true` and `echo ok` cannot, so a check that
 * runs them passes whatever the code does.
 *
 * The command is read and never run. Only what is certain to succeed is reported: anything that
 * is not understood here counts as a command that can fail.
 */

/** Longer commands are not written by hand, and nothing is claimed about them. */
const MAX_LENGTH = 2000;
/** `sh -c "sh -c …"` and brackets inside brackets. */
const MAX_DEPTH = 10;

export const alwaysSucceeds = (command: string): boolean =>
  command.length <= MAX_LENGTH && !canFail(command, 0);

function canFail(command: string, depth: number): boolean {
  if (depth > MAX_DEPTH) return true;
  const tokens = tokenize(command);
  const reader = { tokens, at: 0, depth, hasPipefail: command.includes('pipefail') };
  const outcome = readList(reader);
  // Something is left over: a bracket that was never opened.
  return outcome === null || reader.at < tokens.length || outcome;
}

type Token = { word: string } | { operator: string };

/** `;;` and `<<` are listed so that they are not taken for something simpler. */
const OPERATORS = ['&&', '||', ';;', '|&', '<<', ';', '|', '&', '\n', '(', ')'];

function tokenize(command: string): Token[] {
  const tokens: Token[] = [];
  let word: string | null = null;
  const endWord = () => {
    if (word !== null) tokens.push({ word });
    word = null;
  };
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i]!;
    if (char === '"' || char === "'") {
      const close = command.indexOf(char, i + 1);
      if (close === -1) return [{ operator: char }];
      word = (word ?? '') + command.slice(i + 1, close);
      i = close;
    } else if (char === '\\' && i + 1 < command.length) {
      word = (word ?? '') + command[(i += 1)]!;
    } else if (char === '#' && word === null) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i += 1;
    } else if (char === '>' || (char === '<' && command[i + 1] !== '<')) {
      // `2>&1`, `&>file`, `> "a b"`: number and target belong to the redirection, not to the words.
      if (/^\d+$/.test(word ?? '')) word = null;
      endWord();
      const target = /^[<>&]*[ \t]*(?:"[^"]*"|'[^']*'|[^\s;|&()<>]*)/.exec(command.slice(i + 1))!;
      i += target[0].length;
    } else if (char === '&' && command[i + 1] === '>') {
      endWord();
    } else {
      const operator = OPERATORS.find((o) => command.startsWith(o, i));
      if (operator !== undefined) {
        endWord();
        tokens.push({ operator });
        i += operator.length - 1;
      } else if (/\s/.test(char)) {
        endWord();
      } else {
        word = (word ?? '') + char;
      }
    }
  }
  endWord();
  return tokens;
}

/** Position in the tokens while the exit status of lists, pipes and groups is worked out. */
interface Reader {
  tokens: Token[];
  at: number;
  depth: number;
  hasPipefail: boolean;
}

const operatorAt = (reader: Reader): string | null => {
  const token = reader.tokens[reader.at];
  return token && 'operator' in token ? token.operator : null;
};

/**
 * `a; b`: the last command decides, unless `set -e` stops at the first failure or `exit` ends it
 * early. Null means that the syntax was not understood.
 */
function readList(reader: Reader): boolean | null {
  let outcome = false;
  let stopsOnFailure = false;
  while (reader.at < reader.tokens.length && operatorAt(reader) !== ')') {
    const separator = operatorAt(reader);
    if (separator === ';' || separator === '\n') {
      reader.at += 1;
      continue;
    }
    const words = plainCommand(reader);
    const part = readConditions(reader);
    if (part === null) return null;
    outcome = part || (stopsOnFailure && outcome);
    if (operatorAt(reader) === '&') {
      // In the background nobody waits for the result.
      outcome = stopsOnFailure && outcome;
      reader.at += 1;
    }
    if (words?.[0] === 'set' && words.some((w) => /^-[a-z]*e/.test(w))) stopsOnFailure = true;
    if (words?.[0] === 'exit') {
      // What follows is never reached.
      while (reader.at < reader.tokens.length && operatorAt(reader) !== ')') reader.at += 1;
    }
  }
  return outcome;
}

/** The words of a command that stands alone between two separators, or null. */
function plainCommand({ tokens, at }: Reader): string[] | null {
  const words: string[] = [];
  let i = at;
  for (let token = tokens[i]; token && 'word' in token; token = tokens[(i += 1)]) {
    words.push(token.word);
  }
  const next = tokens[i];
  const isAlone = !next || ('operator' in next && /^(?:;|\n|\))$/.test(next.operator));
  return isAlone ? words : null;
}

/** `a && b` fails when one of them does, `a || b` only when both do. Read from left to right. */
function readConditions(reader: Reader): boolean | null {
  let outcome = readPipe(reader);
  for (let op = operatorAt(reader); op === '&&' || op === '||'; op = operatorAt(reader)) {
    reader.at += 1;
    while (operatorAt(reader) === '\n') reader.at += 1;
    const next = readPipe(reader);
    if (outcome === null || next === null) return null;
    outcome = op === '&&' ? outcome || next : outcome && next;
  }
  return outcome;
}

/** The last command of a pipe gives the status, so `npm test | tee log` hides a failure. */
function readPipe(reader: Reader): boolean | null {
  let outcome = readCommand(reader);
  for (let op = operatorAt(reader); op === '|' || op === '|&'; op = operatorAt(reader)) {
    reader.at += 1;
    const next = readCommand(reader);
    if (outcome === null || next === null) return null;
    outcome = next || (reader.hasPipefail && outcome);
  }
  return outcome;
}

function readCommand(reader: Reader): boolean | null {
  if (operatorAt(reader) === '(') {
    if (reader.depth >= MAX_DEPTH) return null;
    reader.at += 1;
    reader.depth += 1;
    const outcome = readList(reader);
    reader.depth -= 1;
    if (operatorAt(reader) !== ')') return null;
    reader.at += 1;
    return outcome;
  }
  const words: string[] = [];
  for (let token = reader.tokens[reader.at]; token && 'word' in token;) {
    words.push(token.word);
    token = reader.tokens[(reader.at += 1)];
  }
  return words.length === 0 ? null : programCanFail(words, reader);
}

/** Programs that succeed whatever they are given. */
const HARMLESS = new Set(
  'true : echo printf pwd date whoami hostname sleep clear cls rem tee cat head tail sort ls dir cd'.split(
    ' ',
  ),
);
/** These succeed on their own; with the name of a file or folder they can fail. */
const READERS = new Set(['cat', 'head', 'tail', 'sort', 'ls', 'dir', 'cd']);
/** Programs that run the rest of their arguments. */
const WRAPPERS = new Set(
  'env cross-env cross-env-shell time nice nohup exec command builtin sudo timeout gtimeout'.split(
    ' ',
  ),
);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh']);

/** Code that only prints, or that ends with success. */
const IDLE_CODE =
  /^(?:(?:console\.\w{1,10}\([^()]{0,200}\)|print\([^()]{0,200}\)|(?:process\.|sys\.)?exit\(0?\)|pass|true|null|0|1|""|'');?)*$/;

function programCanFail(words: string[], { depth }: Reader): boolean {
  let rest = words.slice();
  while (rest.length > 0) {
    const first = programName(rest[0]!);
    if (/^\w+=/.test(rest[0]!)) rest = rest.slice(1);
    else if (WRAPPERS.has(first)) {
      rest = rest.slice(1);
      while (rest.length > 0 && /^(?:-.*|\d+[smhd]?)$/.test(rest[0]!)) rest = rest.slice(1);
    } else break;
  }
  if (rest.length === 0) return false;

  const name = programName(rest[0]!);
  const args = rest.slice(1);
  if (name === 'exit' || name === 'return') return args.filter((a) => a !== '/b')[0] !== '0';
  if (HARMLESS.has(name)) {
    return READERS.has(name) && args.some((a) => !/^(?:-.*|\d+)$/.test(a));
  }
  if (args.length > 0 && args.every((a) => /^(?:--version|--help|-v|-V|-h)$/.test(a))) return false;
  if (SHELLS.has(name)) {
    const flag = args.findIndex((a) => /^-[a-z]*c$/.test(a));
    if (flag === -1 || args[flag + 1] === undefined) return true;
    const options = args.slice(0, flag);
    const stops = /^-[a-z]*e/.test(args[flag]!) || options.some((a) => /^-[a-z]*e/.test(a));
    const settings = [stops && 'set -e;', options.includes('pipefail') && 'set -o pipefail;'];
    return canFail([...settings, args[flag + 1]].filter(Boolean).join(' '), depth + 1);
  }
  if (name === 'cmd') {
    const flag = args.findIndex((a) => /^\/c$/i.test(a));
    return flag === -1 ? true : canFail(args.slice(flag + 1).join(' '), depth + 1);
  }
  if (/^(?:node|deno|bun|python3?)$/.test(name)) {
    const flag = args.findIndex((a) => /^(?:-e|--eval|-p|--print|-pe|-c|eval)$/.test(a));
    const code = flag === -1 ? undefined : args[flag + 1];
    return code === undefined || !IDLE_CODE.test(code.replace(/\s+/g, ''));
  }
  return true;
}

/** "/usr/bin/true" and "true.exe" → "true". */
const programName = (word: string): string =>
  word
    .slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1)
    .replace(/\.(?:exe|cmd|bat)$/i, '')
    .toLowerCase();
