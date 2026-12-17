import { redact } from './redact';

/**
 * Handling of text Bifröst did not write itself: file names, test names, test output and the
 * answers of a language model.
 *
 * Such text is shown to people, sent to a model and posted to GitHub with the rights of the
 * connected account. So secrets are removed, and with them everything that acts instead of being
 * read: HTML, images, links, and characters nobody can see. Invisible characters can carry
 * instructions for a model, or turn around the reading direction of a file name.
 */

/** Colours and cursor movements in the output of command line tools. */
const TERMINAL_CODES = /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\)?)/g;

/**
 * Besides control and format characters, some letters and marks have no shape either. They are
 * written as numbers, because in this file they would be just as invisible.
 */
const WITHOUT_SHAPE: ReadonlyArray<[from: number, to: number]> = [
  [0x00, 0x08],
  [0x0b, 0x1f],
  [0x7f, 0x9f],
  [0x034f, 0x034f],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180d],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xffa0, 0xffa0],
  [0xe0000, 0xe0fff],
];
const INVISIBLE = new RegExp(
  `[\\p{Cf}${WITHOUT_SHAPE.map((range) => range.map((c) => `\\u{${c.toString(16)}}`).join('-')).join('')}]`,
  'gu',
);

/** Longer text is cut before any pattern runs over it, so that nobody can make the search slow. */
const MIN_READ = 2_000;

export const withoutInvisible = (text: string): string =>
  text
    .replace(TERMINAL_CODES, '')
    .replace(/\r\n?|\p{Zl}|\p{Zp}/gu, '\n')
    .replace(INVISIBLE, '');

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Cuts at `max` characters and shows the cut. Never splits a character that needs two units. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = max - 1;
  const isHalfCharacter = /[\uD800-\uDBFF]/.test(text.charAt(end - 1));
  return `${text.slice(0, isHalfCharacter ? end - 1 : end).trimEnd()}…`;
}

/** A word at the cut is dropped as a whole: half of a key no longer looks like one to `redact`. */
function readable(text: string, max: number): string {
  const limit = Math.max(MIN_READ, max * 2);
  if (text.length <= limit) return text;
  const start = text.slice(0, limit);
  return start.slice(0, Math.max(start.lastIndexOf(' '), start.lastIndexOf('\n'), limit - 300));
}

/** A value from a repository or a tool as one line: readable, without secrets, at most `max` long. */
export const dataText = (text: string, max: number): string =>
  clip(oneLine(redact(withoutInvisible(readable(text, max)))), max);

/** The same for a value that is quoted in a sentence, where markup characters must not act. */
export const quotable = (text: string, max = 160): string =>
  dataText(text, max).replace(/`/g, "'").replace(/</g, '‹').replace(/>/g, '›');

// ── Markup ─────────────────────────────────────────────────────────────

const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** Elements whose content is code or a drawing, not text. */
const ACTIVE_ELEMENT =
  /<(script|style|iframe|object|embed|svg|math|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const TAG = /<[/!?]?[a-z][^<>]*>/gi;
/**
 * What is HTML. Everything else in angle brackets belongs to the explanation: the type in
 * `Promise<User>`, the component `<UserCard>`, or a placeholder like `<branch>`.
 */
const HTML_TAG = new RegExp(
  '^<(?:[!?]|/?(?:a|abbr|b|big|blockquote|br|center|code|dd|del|details|div|dl|dt|em|font|form|' +
    'h[1-6]|hr|i|iframe|img|input|ins|kbd|li|link|mark|meta|ol|p|picture|pre|q|s|samp|script|' +
    'section|small|source|span|strike|strong|style|sub|summary|sup|svg|table|tbody|td|tfoot|th|' +
    'thead|tr|tt|u|ul|var|video)(?:[\\s/]*>|\\s+[\\w@:-])|(?!/?[A-Z][a-z])[^=]*=)',
);
const BREAKING_TAG = /^<\/?(?:br|p|div|li|ul|ol|tr|table|h[1-6]|hr|blockquote|pre)\b/i;

const LINK_OR_IMAGE = /!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g;
const LINK_DEFINITION = /^[ \t>]*\[[^\]\n]+\]:[^\n]*$/gm;
const ADDRESS = /\b(?:[a-z][a-z0-9+.-]{1,30}:\/\/|www\.)[^\s<>"'`)\]]*/gi;
const LINK_OR_ADDRESS = /\[[^[\]]*\]\(|\bhttps?:\/\/|\bwww\.|<!--/i;

/** Applies a replacement until nothing changes, because removing one part can complete another. */
function untilStable(text: string, step: (text: string) => string): string {
  let current = text;
  for (let round = 0; round < 12; round++) {
    const next = step(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Whether `withoutMarkup` takes something out of this text, and not only writes it differently. */
export const containsMarkup = (text: string): boolean =>
  LINK_OR_ADDRESS.test(text) || (text.match(TAG) ?? []).some((tag) => HTML_TAG.test(tag));

/** Removes HTML, images and links and keeps what they say. Other angle brackets become ‹ ›. */
export function withoutMarkup(text: string): string {
  const noTags = untilStable(text, (t) =>
    t
      .replace(COMMENT, '')
      .replace(ACTIVE_ELEMENT, '')
      .replace(TAG, (tag) => {
        if (!HTML_TAG.test(tag)) return `‹${tag.slice(1, -1)}›`;
        return BREAKING_TAG.test(tag) ? ' ' : '';
      }),
  );
  return (
    untilStable(noTags, (t) => t.replace(LINK_OR_IMAGE, '$1'))
      .replace(LINK_DEFINITION, '')
      .replace(ADDRESS, '[link removed]')
      // What is left of unfinished markup must not become markup in another context.
      .replace(/<(?=[a-z/!?])/gi, '‹')
      .replace(/!\[/g, '[')
      .replace(/\]\(/g, '] (')
  );
}

/** A sentence of the model: one line of plain text. Redacted last, because tags can split a key. */
export const modelText = (text: string, max: number): string =>
  clip(oneLine(redact(withoutMarkup(withoutInvisible(readable(text, max))))), max);

/** Breaks a pattern that GitHub looks for, without changing what a person reads. */
export const ZERO_WIDTH = String.fromCodePoint(0x200b);

/**
 * GitHub notifies people and links issues for `@name` and `#123` wherever it finds them, also in
 * another repository. An invisible character after the sign prevents that.
 */
export const withoutMentions = (text: string): string =>
  text.replace(/@(?=\w)/g, `@${ZERO_WIDTH}`).replace(/(#|\bGH-)(?=\d)/gi, `$1${ZERO_WIDTH}`);

/** Markdown written by the model, made safe to paste into a pull request. */
export function modelMarkdown(text: string, max: number): string {
  const clean = redact(withoutMarkup(withoutInvisible(readable(text, max))))
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Room for the invisible characters and for closing a code block that the cut left open.
  const cut = withoutMentions(clip(clean, max - 200)).slice(0, max - 8);
  const isCodeOpen = (cut.match(/^\s*```/gm)?.length ?? 0) % 2 === 1;
  return isCodeOpen ? `${cut}\n\`\`\`` : cut;
}
