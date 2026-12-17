import type { IAiAnalysis } from '../../db/models';
import { BUILT_IN_VERSION, type Explanation } from './explain';
import type { Draft, StoredValidation } from './store';

/** Explanations that were not written by the model just now: built-in ones, and copies. */

const NOTHING_WRONG: StoredValidation = {
  schemaValid: true,
  demotedFindings: 0,
  rejectedEvidenceIds: [],
  notes: [],
};

/** `error` says why the model did not write this. Null only while it is still being asked. */
export function builtInDraft(
  builtIn: Explanation,
  error: string | null,
  validation: Partial<StoredValidation> = {},
): Draft {
  return {
    source: 'deterministic',
    model: null,
    promptVersion: BUILT_IN_VERSION,
    texts: builtIn.texts,
    validation: {
      ...NOTHING_WRONG,
      ...validation,
      notes: [
        ...(validation.notes ?? []),
        'Written by fixed rules from the evidence.',
        ...builtIn.notes,
      ],
    },
    usage: null,
    error,
  };
}

/** What people read in the minutes that the model needs. */
export const interimDraft = (builtIn: Explanation): Draft => {
  const draft = builtInDraft(builtIn, null);
  return {
    ...draft,
    validation: {
      ...draft.validation,
      notes: [
        'Grok is writing an explanation. Until it is done, this is the built-in one.',
        ...builtIn.notes,
      ],
      isInterim: true,
    },
  };
};

const REUSED = 'Grok wrote this for the same result';

/** The same question again, for example after a rerun. The answer is still right, and free. */
export function copyOf(earlier: IAiAnalysis): Draft {
  const validation = earlier.validation as StoredValidation;
  return {
    source: 'grok',
    model: earlier.model,
    promptVersion: earlier.promptVersion,
    texts: {
      headline: earlier.headline,
      summary: earlier.summary,
      overallSeverity: earlier.overallSeverity,
      findings: earlier.findings,
      hypotheses: earlier.hypotheses,
      remediationPlan: earlier.remediationPlan,
      reviewerChecklist: earlier.reviewerChecklist,
      unknowns: earlier.unknowns,
      prSummaryMarkdown: earlier.prSummaryMarkdown,
    },
    validation: {
      ...validation,
      notes: [
        ...validation.notes.filter((note) => !note.startsWith(REUSED)),
        `${REUSED} on ${utc(earlier.createdAt)}. The model was not asked again.`,
      ],
      reusedFrom: validation.reusedFrom ?? String(earlier._id),
    },
    usage: null,
    error: null,
  };
}

export const utc = (date: Date): string =>
  `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
