import type { Place } from '@/components/domain/evidence/readings';

/** Reads the stored end of a command's output: where it names errors, and which lines matter. */

export interface CompilerError {
  place: Place;
  message: string;
  code: string;
}

// src/users.ts(52,14): error TS2322: Type … and src/users.ts:52:14 - error TS2322: Type …
const COMPILER_ERROR = /^(\S.*?)(?:\((\d+),\d+\)|:(\d+):\d+)\s*[:-]\s*error\s+(TS\d+):\s*(.+)$/;

/** The record of a type check only counts its errors. The output says what they are. */
export function compilerErrors(log: string | null): CompilerError[] {
  if (!log) return [];
  return [...new Set(logLines(log))].flatMap((line) => {
    const found = COMPILER_ERROR.exec(line.trim());
    if (!found) return [];
    const [, file, inBrackets, afterColon, code, message] = found;
    return [
      {
        place: {
          repoKey: null,
          file: file!.replaceAll('\\', '/'),
          line: Number(inBrackets ?? afterColon),
        },
        message: message!,
        code: code!,
      },
    ];
  });
}

/** Colours and cursor movements mean nothing outside of a terminal. */
// eslint-disable-next-line no-control-regex
const TERMINAL_CODES = /\u001b\[[0-9;?]*[A-Za-z]/g;

export const logLines = (log: string): string[] =>
  log.replace(TERMINAL_CODES, '').replace(/\s+$/, '').split(/\r?\n/);

/** Lines with which the usual tools report a failure. */
export const isErrorLine = (line: string): boolean =>
  /^\s*(✖|✗|×|not ok\b|FAIL\b|●)|\berror(\s+TS\d+)?:|\b\w*Error\b[ :[]|^ℹ fail [1-9]/i.test(line) &&
  !/^\s*npm /i.test(line);

export interface Excerpt {
  lines: string[];
  /** Index of the first line, counted from 0. */
  from: number;
}

/**
 * The part of a long output worth reading first. It starts at the first error, because what
 * follows it is usually a consequence; without one the end says how the command went.
 */
export function excerptOf(lines: readonly string[], size: number): Excerpt {
  const error = lines.findIndex(isErrorLine);
  const end = lines.length - size;
  const from = Math.max(0, error < 0 ? end : Math.min(error - 1, end));
  return { lines: lines.slice(from, from + size), from };
}
