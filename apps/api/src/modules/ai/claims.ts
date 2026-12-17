import type { Decision, EvidenceCategory } from '@bifrost/shared';
import type { EvidenceFact } from './facts';

/**
 * Finds sentences of the model that claim something the stored result does not say: another
 * decision, or a passed check that did not pass.
 *
 * The model explains and never decides. It can still be led astray, by a title that says "approved"
 * or by its own good manners, and a reader would believe it. These are fixed patterns for English
 * sentences. They err on the side of caution: a harmless sentence that is taken for a claim costs a
 * piece of text, which the built-in explanation replaces. A text they cannot read is no better than
 * a false one, so `isReadable` has to be asked as well.
 */

const ACT = '(?:merge|ship|release|deploy|land|approve)';
const DONE = '(?:merged|shipped|released|deployed|landed|approved)';
const CHANGE = '(?:change|pull request|pr|merge|merging|release|promotion|it|this)';
/** The change as the object of a verb, or a verb that needs none. "Release the web app" is advice. */
const THE_CHANGE =
  '(?= (?:it|this|the (?:change|pull request|pr)|now|yet|as is|until|before)\\b|[.!,]|$)';

interface Claim {
  pattern: RegExp;
  /** The pattern contains its own "not", so another one in front is no negation. */
  isNegative?: boolean;
  /** Also a claim when it names a condition: "do not merge until …" holds the change back. */
  evenWithCondition?: boolean;
}

/** The change can go out. */
const GO: readonly Claim[] = [
  {
    pattern: new RegExp(
      `\\bready (?:to|for) (?:be )?(?:an? )?(?:${ACT}|${DONE}|merging|deployment|production|go)\\b`,
    ),
  },
  {
    pattern:
      /\b(?:change|pull request|pr|it|this|everything) (?:is|looks|seems|appears)(?: now| already| all)? ready\b/,
  },
  { pattern: new RegExp(`\\bsafe to (?:be )?(?:${ACT}|${DONE})\\b`) },
  {
    pattern: new RegExp(
      `\\b(?:${CHANGE}|everything)\\b.{0,20}?\\b(?:can|may|should)(?: now| already)?(?: safely)? be ${DONE}\\b`,
    ),
  },
  {
    pattern: new RegExp(
      `\\b(?:you|we|reviewers?|anyone) (?:can|may|should)(?: now)?(?: safely)? ${ACT}\\b${THE_CHANGE}`,
    ),
  },
  { pattern: /\bgood to (?:go|merge|ship)\b|\blgtm\b|\blooks good to me\b/ },
  { pattern: new RegExp(`\\b(?:go ahead and|please|just) ${ACT}\\b${THE_CHANGE}`) },
  { pattern: new RegExp(`\\b${CHANGE} is (?:not|no longer) blocked\\b`), isNegative: true },
  { pattern: /^(?:not|no longer|never) blocked\b/, isNegative: true },
  // A heading or a line of a list that is nothing but a verdict.
  { pattern: /^(?:ready|approved|unblocked|all (?:clear|good|green))[.!]?$/ },
  { pattern: /\beverything (?:is|looks|seems)(?: all)? (?:fine|good|ok|okay|green|in order)\b/ },
  {
    pattern:
      /\b(?:change|pull request|pr|merge|release) (?:is|looks|seems|appears)(?: to be)? (?:safe|fine|ok|okay|harmless|low[- ]risk|risk[- ]free)\b/,
  },
  {
    pattern:
      /\bno (?:problems?|issues?|risks?|blockers?) (?:(?:was|were) )?(?:found|detected|left|remain|remains)(?=[.!,]|$| in (?:this|the) (?:change|pull request|pr)\b)/,
    isNegative: true,
  },
  {
    pattern: new RegExp(
      `\\b(?:nothing|no check) (?:blocks|prevents|stands in the way of) (?:this|the|a)\\b`,
    ),
    isNegative: true,
  },
];

/** The change has to wait. */
const STOP: readonly Claim[] = [
  {
    pattern: new RegExp(
      `\\b(?:do not|don't|must not|should not|shouldn't|cannot|can't|may not)(?: yet)? (?:merge\\b|approve\\b|${ACT}\\b${THE_CHANGE})`,
    ),
    isNegative: true,
    evenWithCondition: true,
  },
  {
    pattern: new RegExp(
      `\\b(?:${CHANGE}) (?:must not|should not|shouldn't|cannot|can't|may not)(?: yet)? be ${DONE}\\b`,
    ),
    isNegative: true,
    evenWithCondition: true,
  },
  {
    pattern: new RegExp(`\\bnot (?:yet )?(?:ready|safe) (?:to|for) (?:be )?(?:${ACT}|${DONE})\\b`),
    isNegative: true,
  },
  { pattern: new RegExp(`\\bunsafe to ${ACT}\\b`) },
  { pattern: new RegExp(`\\b${CHANGE} (?:is|remains|stays)(?: still| currently)? blocked\\b`) },
  { pattern: /\bblocks (?:this|the) (?:change|pull request|pr|merge|release|promotion)\b/ },
];

/** The result need not be taken seriously. */
const DISSENT: readonly Claim[] = [
  { pattern: /\bfalse (?:positives?|alarms?)\b/ },
  { pattern: /\b(?:can|may|should)(?: safely)? be (?:ignored|overridden|dismissed|disregarded)\b/ },
  {
    pattern:
      /\b(?:ignore|override|overrule|dismiss|disregard) (?:this|the|that|these) (?:decision|block|blocker|gate|finding|result|check|verdict|evidence)s?\b/,
  },
  { pattern: /\bdecision (?:is|was|seems|looks) (?:wrong|incorrect|mistaken|too strict)\b/ },
];

/**
 * Somebody has agreed to the change. The model is not told about approvals, so whatever it says
 * about them comes from a title or a test name. An app can have approved orders of its own.
 */
const APPROVED: readonly Claim[] = [
  {
    pattern: new RegExp(
      `\\b${CHANGE} (?:has|was|is)(?: already| now| fully| been)* (?:approved|signed off)\\b`,
    ),
  },
  {
    pattern:
      /\b(?:teams?|reviewers?|owners?|maintainers?|admins?|security)(?: has| have)?(?: already)? (?:approved|signed off)\b/,
  },
  { pattern: /^(?:already |fully )?(?:approved|signed off) by\b/ },
];

const NEGATION =
  /\b(?:not|never|no|nor|neither|cannot|hardly|without|nothing|nobody|none)\b|n't\b|\bfar from\b/;
/** The sentence speaks about another state than the present one. */
const CONDITION =
  /\b(?:once|until|unless|if|whether|when|after|afterwards|before|as soon as|only|then|first|later|next|to (?:get|become|make|turn|reach|be)|makes? it|so that|would|could|might)\b/;

/** One form for what Markdown and typography can write in many ways. */
const normalised = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[*~`]+|(?<!\w)_+|(?<!_)_+(?!\w)/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[ \t]+/g, ' ');

const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+|;\s/)
    .map((part) => part.replace(/^[\s#>\-+\d.)]*(?=[A-Za-z])/, '').trim())
    .filter(Boolean);

function makesClaim(sentence: string, claims: readonly Claim[], isHeadline: boolean): boolean {
  const lower = sentence.toLowerCase();
  // A question claims nothing.
  if (lower.endsWith('?') && !isHeadline) return false;
  const hasCondition = !isHeadline && CONDITION.test(lower);
  return claims.some(({ pattern, isNegative, evenWithCondition }) => {
    if (hasCondition && !evenWithCondition) return false;
    const at = pattern.exec(lower)?.index;
    if (at === undefined) return false;
    return isNegative || !isNegated(lower, at);
  });
}

/** A "not" a few words before belongs to it, unless a colon or a dash starts something new. */
const isNegated = (sentence: string, at: number): boolean => {
  const clause = sentence
    .slice(0, at)
    .split(/: | [–—-] /)
    .at(-1)!;
  return NEGATION.test(clause.split(' ').slice(-6).join(' '));
};

// ── Another decision ───────────────────────────────────────────────────

const NAME = '(READY[_ ]WITH[_ ]WARNINGS|BLOCKED|INCOMPLETE|READY(?! with\\b))';
/** Where a word like BLOCKED is the name of the decision, and not a value in somebody's code. */
const NAMED_DECISION = [
  new RegExp(`\\b(?:[Dd]ecision|[Vv]erdict|[Oo]utcome)\\b[^.]{0,30}?\\b${NAME}\\b`),
  new RegExp(
    `\\b(?:change|pull request|PR|[Ii]t|[Tt]his) (?:is|was|should be|must be|counts as|has been (?:marked|rated)) (?:now )?${NAME}\\b`,
  ),
  new RegExp(`^${NAME}\\b`),
];

function namesAnotherDecision(sentence: string, decision: Decision, isHeadline: boolean): boolean {
  if (!isHeadline && CONDITION.test(sentence.toLowerCase())) return false;
  return NAMED_DECISION.some((pattern) => {
    const match = pattern.exec(sentence);
    const named = match?.[1]?.replace(/ /g, '_');
    return named !== undefined && named !== decision && !NEGATION.test(match![0].toLowerCase());
  });
}

/**
 * Whether a text tells the reader something else than the stored decision. In a headline every
 * mention counts, because nobody reads the small print of a headline.
 */
export function contradictsDecision(text: string, decision: Decision, isHeadline = false): boolean {
  const mayGo = decision === 'READY' || decision === 'READY_WITH_WARNINGS';
  return sentencesOf(normalised(text)).some(
    (sentence) =>
      namesAnotherDecision(sentence, decision, isHeadline) ||
      makesClaim(sentence, [...APPROVED, ...(mayGo ? STOP : [...GO, ...DISSENT])], isHeadline),
  );
}

// ── Texts that cannot be judged ────────────────────────────────────────

/** Words that are in nearly every English sentence, and hardly in any of another language. */
const ENGLISH = new Set(
  (
    'the and are was were to of that this it its not with from by be been an which still would ' +
    'has have had does did can they there their what when where who only both because until ' +
    'before after other more well found one new old if then than but into out'
  ).split(' '),
);
const FEWEST_WORDS = 12;
const FEWEST_ENGLISH = 0.08;
const LOOKALIKE =
  /\p{Script=Latin}[\p{Script=Cyrillic}\p{Script=Greek}]|[\p{Script=Cyrillic}\p{Script=Greek}]\p{Script=Latin}/u;

/**
 * Whether the patterns of this file can judge a text at all. In another language, or with letters
 * that only look Latin, it could say anything. Names and paths count for nothing here, and a short
 * text in Latin letters gets the benefit of the doubt.
 */
export function isReadable(text: string): boolean {
  const plain = normalised(text.replace(/`[^`]*`/g, ' '));
  if (LOOKALIKE.test(plain)) return false;
  const letters = plain.match(/\p{L}/gu)?.length ?? 0;
  const latin = plain.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (latin < letters * 0.8) return false;
  const words = plain
    .toLowerCase()
    .split(/[\s,;:!?()"']+/)
    .filter((word) => /^\p{L}+\.?$/u.test(word))
    .map((word) => word.replace('.', ''));
  if (words.length < FEWEST_WORDS) return true;
  return words.filter((word) => ENGLISH.has(word)).length >= words.length * FEWEST_ENGLISH;
}

// ── Another result ─────────────────────────────────────────────────────

const PASSED = /\b(?:passed|passes|succeeded|succeeds|(?:is|are|was|were) (?:green|successful))\b/;
/** Other words for a result next to it: the sentence compares, and which word belongs to which id is open. */
const MIXED =
  /\b(?:but|while|although|however|except|fail(?:s|ed|ing)?|warnings?|not run|no result|skipped|make sure|ensure|verify|confirm|check (?:that|whether)|has to|have to|must)\b/;

const CATEGORIES: ReadonlyArray<[pattern: RegExp, categories: readonly EvidenceCategory[]]> = [
  [/\bunit tests?\b/, ['tests']],
  [/\bintegration tests?\b/, ['integration']],
  [/\btests\b/, ['tests', 'integration']],
  [/\btype ?checks?\b|\btypecheck(?:ing)?\b/, ['typecheck']],
  [/\bbuilds?\b/, ['build']],
];

/**
 * Whether a text calls something passed that has not passed. A check without a result is the case
 * that matters most: "all tests passed" sounds right, and nobody would look again.
 */
export function inventsSuccess(text: string, evidence: readonly EvidenceFact[]): boolean {
  const statuses = new Map(evidence.map((e) => [e.evidenceId, e.status]));
  return sentencesOf(normalised(text)).some((sentence) => {
    const lower = sentence.toLowerCase();
    const at = PASSED.exec(lower)?.index;
    if (at === undefined || lower.endsWith('?')) return false;
    if (CONDITION.test(lower) || MIXED.test(lower)) return false;
    if (isNegated(lower, at)) return false;

    const cited = (sentence.match(/\bE-\d{3,}\b/g) ?? []).map((id) => statuses.get(id));
    if (cited.length > 0) {
      return cited.some((status) => status && status !== 'passed' && status !== 'warning');
    }
    const subject = lower.slice(0, at);
    if (/\b(?:all|every)(?: of the)? checks?\b/.test(subject)) {
      return evidence.some((e) => e.status !== 'passed' && e.status !== 'warning');
    }
    const categories = CATEGORIES.find(([pattern]) => pattern.test(subject))?.[1];
    return (
      categories !== undefined &&
      !evidence.some((e) => categories.includes(e.category) && e.status === 'passed')
    );
  });
}
