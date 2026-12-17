import { z } from 'zod';
import { SEVERITIES, type Decision } from '@bifrost/shared';
import { contradictsDecision, inventsSuccess, isReadable } from './claims';
import { plain } from './explain/words';
import type { EvidenceFact } from './facts';
import type { ModelInput } from './modelInput';
import { containsSensitive } from './redact';
import { clip, containsMarkup, modelMarkdown, modelText } from './safeText';

/**
 * The raw answer of the model, and the rules every single text of it has to pass. What they change
 * is counted, so that the explanation can say what is no longer in the words of the model.
 */

const texts = z.array(z.string());

/**
 * The agreed form without its limits. The API keeps to the form, but a text that is too long or an
 * evidence id that does not exist is no reason to throw away everything else.
 */
export const answerSchema = z.object({
  headline: z.string(),
  summary: z.string(),
  overallSeverity: z.enum(SEVERITIES),
  findings: z.array(
    z.object({
      title: z.string(),
      severity: z.enum(SEVERITIES),
      explanation: z.string(),
      evidenceIds: texts,
      confidence: z.number(),
      remediation: texts,
      verificationSteps: texts,
    }),
  ),
  hypotheses: z.array(
    z.object({
      statement: z.string(),
      confidence: z.number(),
      howToVerify: z.string(),
      evidenceIds: texts,
    }),
  ),
  remediationPlan: texts,
  reviewerChecklist: texts,
  unknowns: texts,
  prSummaryMarkdown: z.string(),
});
export type Answer = z.infer<typeof answerSchema>;

const EVIDENCE_ID = /\bE-\d+\b/g;
const UNKNOWN_EVIDENCE = '[unknown evidence]';
/** "src/users.ts:12". Starts only where a run of such characters starts, so a long run costs little. */
const PLACE = /(?<![\w./@-])(?:[\w./@-]+\.[a-z]{1,8}:\d+)+/gi;
const UNKNOWN_PLACE = '[place not in the evidence]';
/** Far more entries than anybody reads. The rest is counted and not looked at. */
const MAX_ENTRIES = 50;

export class AnswerReader {
  readonly rejectedIds = new Set<string>();
  private readonly counts = {
    cut: 0,
    secret: 0,
    markup: 0,
    place: 0,
    contradiction: 0,
    success: 0,
    unreadable: 0,
    empty: 0,
    more: 0,
  };

  constructor(
    private readonly decision: Decision,
    private readonly evidence: readonly EvidenceFact[],
    /** What the model was given. It cannot know anything else. */
    private readonly input: Pick<ModelInput, 'user' | 'evidenceIds'>,
  ) {}

  /** One line of plain text. Names may stand in backticks. */
  text(raw: string, max: number): string {
    return this.checked(raw, modelText(raw, max), max);
  }

  /** The same for places that show no formatting. */
  label(raw: string, max: number): string {
    return plain(this.text(raw, max));
  }

  markdown(raw: string, max: number): string {
    return this.checked(raw, modelMarkdown(raw, max), max);
  }

  private checked(raw: string, cleaned: string, max: number): string {
    if (raw.length > max && /…(?:\n```)?$/.test(cleaned)) this.counts.cut++;
    if (containsSensitive(raw.slice(0, max * 2))) this.counts.secret++;
    if (containsMarkup(raw.slice(0, max * 2))) this.counts.markup++;
    // A made-up id or line would look like proof. Somebody would go and look for it.
    const known = cleaned
      .replace(EVIDENCE_ID, (id) => {
        if (this.input.evidenceIds.has(id)) return id;
        this.rejectedIds.add(id);
        return UNKNOWN_EVIDENCE;
      })
      .replace(PLACE, (place) => {
        if (this.input.user.includes(place)) return place;
        this.counts.place++;
        return UNKNOWN_PLACE;
      });
    return known === cleaned ? cleaned : clip(known, max);
  }

  /** The ids that exist, the ones with a problem first: the web app shows the status of the first. */
  ids(raw: readonly string[]): { known: string[]; unknown: string[] } {
    const distinct = [...new Set(raw.slice(0, MAX_ENTRIES).map((id) => id.trim()))];
    const unknown = distinct
      .filter((id) => !this.input.evidenceIds.has(id))
      // It can be any text. The notes repeat it, so it is cleaned like one.
      .map((id) => modelText(id, 40))
      .filter(Boolean);
    for (const id of unknown) this.rejectedIds.add(id);
    const known = this.evidence
      .filter((e) => distinct.includes(e.evidenceId) && this.input.evidenceIds.has(e.evidenceId))
      .sort((a, b) => Number(a.status === 'passed') - Number(b.status === 'passed'))
      .map((e) => e.evidenceId);
    return { known: known.slice(0, 20), unknown };
  }

  contradicts(text: string, isHeadline = false): boolean {
    return contradictsDecision(text, this.decision, isHeadline);
  }

  inventsSuccess(text: string): boolean {
    return inventsSuccess(text, this.evidence);
  }

  /** False for a text that must not be shown. The reason is remembered for the notes. */
  accepts(...parts: readonly string[]): boolean {
    if (!parts.every(isReadable)) {
      this.counts.unreadable++;
      return false;
    }
    if (parts.some((part) => this.contradicts(part))) {
      this.counts.contradiction++;
      return false;
    }
    if (parts.some((part) => this.inventsSuccess(part))) {
      this.counts.success++;
      return false;
    }
    return true;
  }

  /** Distinct entries that may be shown. */
  entries(raw: readonly string[], maxEntries: number, maxLength: number, isPlain = false) {
    const cleaned = raw
      .slice(0, MAX_ENTRIES)
      .map((entry) => (isPlain ? this.label(entry, maxLength) : this.text(entry, maxLength)))
      .filter((entry) => entry && this.accepts(entry));
    const distinct = [...new Set(cleaned)];
    this.leftOver(distinct.length - maxEntries + Math.max(0, raw.length - MAX_ENTRIES));
    return distinct.slice(0, maxEntries);
  }

  /** At most `max` items. The others are counted. */
  first<T>(items: readonly T[], max: number): T[] {
    this.leftOver(items.length - max);
    return items.slice(0, max);
  }

  skipEmpty(): void {
    this.counts.empty++;
  }

  private leftOver(count: number): void {
    if (count > 0) this.counts.more += count;
  }

  notes(): string[] {
    const { cut, secret, markup, place, contradiction, success, unreadable, empty, more } =
      this.counts;
    const was = (n: number) => (n === 1 ? 'was' : 'were');
    const times = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    return [
      ...(contradiction > 0
        ? [
            `${times(contradiction, 'passage', 'passages')} of the model ${was(contradiction)} taken out, because the decision is ${this.decision} and the text said something else.`,
          ]
        : []),
      ...(success > 0
        ? [
            `${times(success, 'passage', 'passages')} of the model ${was(success)} taken out for calling a check passed that has not passed.`,
          ]
        : []),
      ...(unreadable > 0
        ? [
            `${times(unreadable, 'passage', 'passages')} of the model ${was(unreadable)} taken out, because only English texts can be checked.`,
          ]
        : []),
      ...(this.rejectedIds.size > 0
        ? [
            `The model referred to evidence that does not exist: ${[...this.rejectedIds].slice(0, 10).join(', ')}.`,
          ]
        : []),
      ...(place > 0
        ? [
            `The model named ${times(place, 'place', 'places')} in the code that no evidence mentions.`,
          ]
        : []),
      ...(empty > 0
        ? [
            `${times(empty, 'finding', 'findings')} of the model without a title or text ${was(empty)} left out.`,
          ]
        : []),
      ...(cut > 0
        ? [`${times(cut, 'text', 'texts')} of the model ${was(cut)} too long and ${was(cut)} cut.`]
        : []),
      ...(more > 0
        ? [`${times(more, 'entry', 'entries')} of the model ${was(more)} left out for length.`]
        : []),
      ...(markup > 0 ? ['Links, images or HTML in the answer of the model were removed.'] : []),
      ...(secret > 0
        ? [
            'The answer of the model contained what looks like a secret or an email address. It was removed.',
          ]
        : []),
    ];
  }
}
