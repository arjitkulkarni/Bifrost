/**
 * Splits SQL text into statements of tokens. Understands comments, quoted names, string and dollar
 * quoting, routine bodies and MySQL's DELIMITER, so that a `;` or `DROP TABLE` inside a string or
 * comment is never mistaken for a statement. A single forward pass, linear in the input.
 */

export interface SqlToken {
  /** `word`: unquoted name or keyword; `name`: quoted name; `text`: string or number literal. */
  kind: 'word' | 'name' | 'text' | 'symbol';
  text: string;
  line: number;
}

export interface SqlStatement {
  tokens: SqlToken[];
  /** A quote or comment that is never closed: everything after it is unreadable. */
  isBroken?: true;
}

const WORD = /[A-Za-z_\u0080-￿][\w$\u0080-￿]*/y;
const NUMBER = /\d[\w.]*/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_]\w*)?\$/y;
const ROUTINE =
  /^CREATE (?:OR REPLACE )?(?:DEFINER .*?)?(?:TEMP |TEMPORARY )?(?:FUNCTION|PROCEDURE|TRIGGER|EVENT)\b/;

export function readStatements(sql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  // Backslash escapes exist in MySQL only, which is also the only one that quotes with backticks.
  const isMySql = sql.includes('`');
  let tokens: SqlToken[] = [];
  /** Open BEGIN and CASE blocks of the current statement. */
  let blocks = 0;
  let delimiter = ';';
  let line = 1;
  let at = 0;

  const finish = (isBroken = false): void => {
    if (tokens.length > 0 || isBroken)
      statements.push({ tokens, ...(isBroken ? { isBroken: true } : {}) });
    tokens = [];
    blocks = 0;
  };
  const add = (kind: SqlToken['kind'], text: string): void => {
    if (kind === 'word') blocks += blockChange(text, tokens.at(-1));
    tokens.push({ kind, text, line });
  };
  /** Moves past `length` characters and keeps the line count right. */
  const skip = (length: number): void => {
    const end = Math.min(sql.length, at + length);
    for (; at < end; at++) if (sql.charCodeAt(at) === 10) line++;
  };
  const match = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    return pattern.exec(sql)?.[0];
  };

  while (at < sql.length) {
    const char = sql[at]!;
    const pair = sql.slice(at, at + 2);
    if (/\s/.test(char)) {
      skip(1);
    } else if (pair === '--' || (char === '#' && isMySql)) {
      const end = sql.indexOf('\n', at);
      skip((end < 0 ? sql.length : end) - at);
    } else if (pair === '/*') {
      // MySQL executes the content of `/*!40101 … */`, so only the markers are dropped there.
      const conditional = /^\/\*!\d*/.exec(sql.slice(at, at + 10))?.[0];
      const length = conditional ? conditional.length : commentLength(sql, at);
      if (length === undefined) {
        finish(true);
        return statements;
      }
      skip(length);
    } else if (pair === '*/') {
      skip(2);
    } else if (sql.startsWith(delimiter, at)) {
      skip(delimiter.length);
      // Inside `CREATE TRIGGER … BEGIN …; …; END` a semicolon does not end the statement.
      if (delimiter !== ';' || blocks <= 0 || !isRoutine(tokens)) finish();
    } else if (char === "'" || char === '"' || char === '`' || char === '[') {
      const previous = tokens.at(-1);
      // `E'it\'s'` in PostgreSQL; an array subscript `tags[1]` is not a quoted name.
      const escapes =
        isMySql ||
        (previous?.kind === 'word' && /^e$/i.test(previous.text) && /e/i.test(sql[at - 1]!));
      if (char === '[' && (tokens.length === 0 || !/[\s.(,]/.test(sql[at - 1] ?? ' '))) {
        add('symbol', char);
        skip(1);
        continue;
      }
      const quoted = quotedText(sql, at, char, escapes && char !== '`' && char !== '[');
      if (!quoted) {
        finish(true);
        return statements;
      }
      add(char === "'" ? 'text' : 'name', quoted.text);
      skip(quoted.length);
    } else if (char === '$' && match(DOLLAR_TAG)) {
      const tag = match(DOLLAR_TAG)!;
      const end = sql.indexOf(tag, at + tag.length);
      if (end < 0) {
        finish(true);
        return statements;
      }
      add('text', sql.slice(at + tag.length, end));
      skip(end + tag.length - at);
    } else {
      const word = match(WORD);
      if (word && tokens.length === 0 && word.toUpperCase() === 'DELIMITER') {
        const end = sql.indexOf('\n', at);
        const rest = sql.slice(at + word.length, end < 0 ? sql.length : end).trim();
        delimiter = rest || ';';
        skip((end < 0 ? sql.length : end) - at);
        continue;
      }
      if (word && isBatchSeparator(sql, at, word)) {
        skip(word.length);
        finish();
        continue;
      }
      const token = word ?? match(NUMBER) ?? char;
      add(word ? 'word' : token === char && !/\d/.test(char) ? 'symbol' : 'text', token);
      skip(token.length);
    }
  }
  finish();
  return statements.flatMap(splitUnterminated);
}

/** `GO` alone on a line ends a batch in SQL Server scripts. */
function isBatchSeparator(sql: string, at: number, word: string): boolean {
  if (word.toUpperCase() !== 'GO') return false;
  const before = sql.slice(sql.lastIndexOf('\n', at - 1) + 1, at);
  return (
    before.trim() === '' &&
    /^[^\S\n]*(?:\n|$)/.test(sql.slice(at + word.length, at + word.length + 80))
  );
}

/** Some databases accept statements without `;`. Each one starts on its own line. */
function splitUnterminated(statement: SqlStatement): SqlStatement[] {
  const { tokens } = statement;
  const starts = [0];
  let depth = 0;
  tokens.forEach((token, i) => {
    if (token.text === '(' && token.kind === 'symbol') depth++;
    if (token.text === ')' && token.kind === 'symbol') depth--;
    if (i === 0 || depth !== 0 || token.kind !== 'word' || token.line === tokens[i - 1]!.line)
      return;
    if (
      /^(?:ALTER|CREATE|DROP|TRUNCATE)$/i.test(token.text) &&
      /^TABLE$/i.test(tokens[i + 1]?.text ?? '')
    )
      starts.push(i);
  });
  if (starts.length === 1) return [statement];
  return starts.map((start, i) => ({
    tokens: tokens.slice(start, starts[i + 1]),
    ...(statement.isBroken && i === starts.length - 1 ? { isBroken: true as const } : {}),
  }));
}

/** Length of the comment at `start`; PostgreSQL comments nest. */
function commentLength(sql: string, start: number): number | undefined {
  let depth = 0;
  for (let i = start; i < sql.length;) {
    const pair = sql.slice(i, i + 2);
    if (pair === '/*') depth++;
    else if (pair === '*/') {
      depth--;
      if (depth === 0) return i + 2 - start;
    } else {
      i++;
      continue;
    }
    i += 2;
  }
  return undefined;
}

function quotedText(
  sql: string,
  start: number,
  open: string,
  escapes: boolean,
): { text: string; length: number } | undefined {
  const close = open === '[' ? ']' : open;
  const parts: string[] = [];
  let from = start + 1;
  for (let i = from; i < sql.length; i++) {
    if (escapes && sql[i] === '\\') {
      i++;
    } else if (sql[i] === close) {
      parts.push(sql.slice(from, i));
      if (sql[i + 1] !== close || open === '[')
        return { text: parts.join(close), length: i + 1 - start };
      // A doubled quote stands for the quote itself.
      from = i + 2;
      i++;
    }
  }
  return undefined;
}

const isRoutine = (tokens: readonly SqlToken[]): boolean =>
  ROUTINE.test(
    tokens
      .slice(0, 12)
      .map((t) => t.text.slice(0, 40).toUpperCase())
      .join(' '),
  );

/** How a word changes the number of open blocks, given the token before it. */
function blockChange(word: string, previous: SqlToken | undefined): number {
  const text = word.toUpperCase();
  if (text === 'BEGIN' || text === 'CASE') return /^END$/i.test(previous?.text ?? '') ? 0 : 1;
  if (text === 'END') return -1;
  // `END IF` and `END LOOP` close something that was never counted.
  return /^(?:IF|LOOP|WHILE|REPEAT)$/.test(text) && /^END$/i.test(previous?.text ?? '') ? 1 : 0;
}
