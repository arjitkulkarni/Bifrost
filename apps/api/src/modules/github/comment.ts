import { unknownsOf } from '../ai/explain';
import { gapLine, type Gap } from '../ai/explain/gaps';
import { gapMarkdown, pointMarkdown, type LineLink } from '../ai/explain/markdown';
import type { Point } from '../ai/explain/point';
import { groundsOf, headlineOf, passedText } from '../ai/explain/summary';
import { capital, cite, clipped, joined } from '../ai/explain/words';
import { isReady } from '../pullRequests/current';
import { code, link, prose, text } from './markdown';
import { holdText } from './readiness';
import type { Standing } from './standing';

/**
 * The comment on the pull request: what was decided, why, with the lines to open, and what nobody
 * has checked. It is written from the stored evidence, so it does not wait for the language model.
 *
 * GitHub shows it in the name of the connected account. So every name and every text that was not
 * written here goes through `text`, `code` or `prose`.
 */
export interface CommentInput {
  standing: Standing;
  headSha: string;
  reportUrl: string;
  lineLink: LineLink;
}

interface Limits {
  /** Problems told in full. */
  points: number;
  /** Entries of the lists below them. */
  lines: number;
}

/** GitHub refuses comments above 65,536 characters. Escaping can make a text several times longer. */
const MAX_LENGTH = 60_000;
const USUAL: Limits = { points: 5, lines: 10 };
const SHORTER: readonly Limits[] = [
  { points: 2, lines: 5 },
  { points: 0, lines: 0 },
];

export function commentOf(input: CommentInput): string {
  const full = write(input, USUAL);
  if (full.length <= MAX_LENGTH) return full;
  const shorter = SHORTER.map((limits) => write(input, limits));
  return shorter.find((body) => body.length <= MAX_LENGTH) ?? shorter.at(-1)!;
}

function write({ standing, headSha, reportUrl, lineLink }: CommentInput, limits: Limits): string {
  const { explained, modelText, decision } = standing;
  const { news, paragraphs } = newsOf(standing);
  const headline = explained
    ? prose(
        clipped(
          headlineOf(explained.facts, explained.explanation.points, explained.explanation.gaps),
          300,
        ),
      )
    : decision && `Decision ${code(decision)}`;
  return [
    `### ${news ?? headline ?? 'No result for this commit yet'}`,
    ...paragraphs,
    ...(news && headline ? [`The result of the checks: **${headline}**`] : []),
    factsLine(standing, headSha),
    ...(explained ? reasons(explained, limits, lineLink) : []),
    ...(modelText
      ? [
          `**In the words of Grok** (${code(modelText.model || 'grok')}, written from the same evidence. It explains the decision and does not make it.)`,
          `> ${prose(modelText.summary)}`,
        ]
      : []),
    ...(explained ? notChecked(explained, limits) : []),
    `${link('Open the report in Bifröst', reportUrl)}. Fixed rules make the decision, and this comment is updated when it changes.`,
  ].join('\n\n');
}

/** Whatever changes the meaning of the decision comes before it. */
function newsOf({ hold, overriddenBy, failure, decision }: Standing): {
  news: string | null;
  paragraphs: string[];
} {
  const failed =
    failure === null
      ? []
      : [
          decision
            ? `The last analysis of this commit failed. ${prose(joined([failure]))} The result below is from the analysis before it.`
            : `The analysis of this commit failed. ${prose(joined([failure]))}`,
        ];
  if (hold) {
    return {
      news: text(holdText(hold)),
      paragraphs: [
        'This holds until the same person decides again, or until a new commit arrives.',
        ...failed,
      ],
    };
  }
  if (overriddenBy !== null) {
    return {
      news: text(`Overridden by ${overriddenBy}`),
      paragraphs: [
        decision
          ? 'The problems known for this commit were accepted. A new commit has to be judged again.'
          : 'This commit was let through without a decision. A new commit has to be judged again.',
        ...failed,
      ],
    };
  }
  return failure === null
    ? { news: null, paragraphs: [] }
    : { news: `No ${decision ? 'new ' : ''}result: the analysis failed`, paragraphs: failed };
}

function factsLine({ explained, decision, approvals }: Standing, headSha: string): string {
  const parts = [
    ...(decision ? [`Decision ${code(decision)}`] : []),
    ...(explained
      ? [
          `risk score ${explained.facts.assessment.score} of 100 (${explained.facts.assessment.band})`,
        ]
      : []),
    ...(isReady(decision) && approvals.required > 0
      ? [`approvals ${approvals.counted} of ${approvals.required}`]
      : []),
    `commit ${code(headSha.slice(0, 7))}`,
  ];
  return `${capital(parts.join(', '))}.`;
}

type Explained = NonNullable<Standing['explained']>;

function reasons({ facts, explanation }: Explained, limits: Limits, lineLink: LineLink): string[] {
  const { points, gaps } = explanation;
  const { opening, blocking, waiting, rest } = groundsOf(facts, points, gaps);
  const { decision } = facts.assessment;
  // Without a single obstacle the points together are the reason.
  const isMain = blocking.length + waiting.length === 0;
  const main: Array<Point | Gap> = isMain ? rest : [...blocking, ...waiting];
  const others = isMain ? [] : rest;
  const heading = isReady(decision)
    ? 'Read this before you merge'
    : decision === 'BLOCKED'
      ? isMain
        ? 'What the score comes from'
        : 'What stands in the way'
      : isMain
        ? 'Worth a look'
        : 'What is missing';

  return [
    ...(opening.length > 0 ? [prose(joined(opening))] : []),
    ...(main.length > 0 ? [`**${heading}**`] : []),
    ...main
      .slice(0, limits.points)
      .map((entry, i) =>
        isGapEntry(entry) ? gapMarkdown(entry, i + 1) : pointMarkdown(entry, i + 1, lineLink),
      ),
    ...more(main.length, limits.points),
    ...(others.length > 0
      ? [
          '**Worth a look as well**',
          ...bulleted(others.slice(0, limits.lines).map((point) => briefLine(point, lineLink))),
          ...more(others.length, limits.lines),
        ]
      : []),
  ];
}

const isGapEntry = (entry: Point | Gap): entry is Gap => 'statement' in entry;

const more = (count: number, shown: number): string[] =>
  count > shown
    ? [
        `${count - shown} ${shown > 0 ? 'more ' : ''}${count - shown === 1 ? 'is' : 'are'} in the report.`,
      ]
    : [];

const bulleted = (lines: readonly string[]): string[] =>
  lines.length > 0 ? [lines.map((line) => `- ${line}`).join('\n')] : [];

function briefLine(point: Point, lineLink: LineLink): string {
  const [place] = point.places;
  const open = place && lineLink(place);
  return `${prose(`${capital(point.brief)} ${cite(point.evidence, 3)}`)}${open ? `: ${open}` : ''}`;
}

function notChecked({ facts, explanation }: Explained, limits: Limits): string[] {
  const { points, gaps } = explanation;
  const { waiting } = groundsOf(facts, points, gaps);
  // Missing results that the decision waits for are explained above already.
  const above = new Set(waiting.slice(0, limits.points).map(gapLine));
  const unknowns = unknownsOf(facts, gaps).filter((line) => !above.has(line));
  return [
    ...(unknowns.length > 0
      ? [
          '**Not checked**',
          ...bulleted(unknowns.slice(0, limits.lines).map(prose)),
          ...more(unknowns.length, limits.lines),
        ]
      : []),
    `**Passed:** ${prose(passedText(facts))}`,
  ];
}
