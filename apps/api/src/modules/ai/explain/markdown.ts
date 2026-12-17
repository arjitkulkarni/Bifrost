import { prose } from '../../github/markdown';
import { clip } from '../safeText';
import type { Gap } from './gaps';
import type { Point } from './point';
import type { Place } from './words';

/** How a problem looks in Markdown, in the summary people copy and in the comment on GitHub. */

/** Gives the Markdown link to a line, or null when nobody could open it. */
export type LineLink = (place: Place) => string | null;

const indented = (lines: readonly string[]): string[] =>
  lines.map((line) => (line ? `   ${line}` : ''));

/** The same for a check without a result: what is not known, why, and how to find out. */
export const gapMarkdown = (gap: Gap, number: number): string =>
  [`${number}. ${prose(gap.statement)}`, '', ...indented([`- ${prose(gap.howToVerify)}`])].join(
    '\n',
  );

/** A numbered entry: what is wrong, where to look, and the ways to fix it. */
export function pointMarkdown(point: Point, number: number, lineLink?: LineLink): string {
  const links = lineLink ? point.places.slice(0, 5).flatMap((place) => lineLink(place) ?? []) : [];
  return [
    `${number}. **${prose(clip(point.title, 200))}**`,
    '',
    ...indented([
      prose(point.lead),
      ...(links.length > 0 ? ['', `Open: ${links.join(', ')}`] : []),
      '',
      ...point.fixes.slice(0, 3).map((fix) => `- ${prose(fix)}`),
    ]),
  ].join('\n');
}
