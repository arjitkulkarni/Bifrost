import { oneLine, withoutInvisible, ZERO_WIDTH } from '../ai/safeText';

/**
 * Markdown for GitHub from text that other people or a model may have influenced.
 *
 * A comment is posted with the rights of the connected account. A file name or a test title must
 * not be able to notify people, load an image, place a link or close an issue in its name. So
 * names are shown as code, and everything else is escaped until it only says what it says.
 */

/** Text as it is, with nothing in it that Markdown or GitHub acts on. Always one line. */
export function text(value: string): string {
  return (
    oneLine(withoutInvisible(value))
      .replace(/[\\`*_[\]|~$]/g, '\\$&')
      // Entities are decoded before GitHub looks for mentions, so `&#64;name` would be one.
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/@(?=\w)/g, `@${ZERO_WIDTH}`)
      .replace(/(#|\bGH-)(?=\d)/gi, `$1${ZERO_WIDTH}`)
      .replace(/:\/\//g, `:${ZERO_WIDTH}//`)
      .replace(/\bwww\./gi, `www${ZERO_WIDTH}.`)
      // At the start of a line these open a heading, a list, a quote or a command for a bot.
      .replace(/^(?=[-+=#])/, '\\')
      .replace(/^(\d+)(?=[.)])/, '$1\\')
      .replace(/^\//, `${ZERO_WIDTH}/`)
  );
}

/** Inline code that its content cannot end early. GitHub ignores mentions and links inside it. */
export function code(value: string): string {
  const content = oneLine(withoutInvisible(value));
  if (!content) return '';
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  const space = content.startsWith('`') || content.endsWith('`') ? ' ' : '';
  return `${fence}${space}${content}${space}${fence}`;
}

/** Sentences in which names stand between backticks: the names become code, the rest is escaped. */
export function prose(value: string): string {
  const parts = value.split('`');
  const isLeftOpen = parts.length % 2 === 0;
  return parts
    .map((part, i) => {
      if (i % 2 === 1 && !(isLeftOpen && i === parts.length - 1)) return code(part);
      // Escaping trims, but the spaces around a name belong to the sentence.
      const [, before = '', inner = '', after = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(part) ?? [];
      const escaped = i === 0 ? text(inner) : text(`x${inner}`).slice(1);
      return `${before && ' '}${escaped}${after && ' '}`;
    })
    .join('')
    .trim();
}

/** Only for addresses that this server puts together itself. */
export const link = (label: string, address: string): string =>
  `[${label}](${new URL(address).href.replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)})`;
