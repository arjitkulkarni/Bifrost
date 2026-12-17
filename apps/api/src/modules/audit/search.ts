import type { PipelineStage } from 'mongoose';

/**
 * Text search in audit entries.
 *
 * An entry is found when every word of the query occurs somewhere in it: in the action, the actor,
 * the target, or a key or value of its metadata. The words come from a person, so each one is
 * matched literally. Nothing in it can act as a pattern or reach another organisation, because the
 * caller filters by organisation before any text is looked at.
 */

/** How deep metadata is searched. Entries are flat objects with a few lists in them. */
const METADATA_DEPTH = 3;

type Expression = string | Record<string, unknown>;

const asText = (value: Expression): Expression => ({
  $convert: { input: value, to: 'string', onError: '', onNull: '' },
});

/** The texts of a list, one after the other with a space in between. */
const joined = (list: Expression, text: Expression): Expression => ({
  $reduce: { input: list, initialValue: '', in: { $concat: ['$$value', ' ', text] } },
});

/** Every key and value inside an expression as one text. */
function flatten(value: string, depth: number): Expression {
  if (depth === 0) return asText(value);
  return {
    $switch: {
      branches: [
        {
          case: { $eq: [{ $type: value }, 'object'] },
          then: joined(
            { $objectToArray: value },
            { $concat: ['$$this.k', ' ', flatten('$$this.v', depth - 1)] },
          ),
        },
        { case: { $isArray: [value] }, then: joined(value, flatten('$$this', depth - 1)) },
      ],
      default: asText(value),
    },
  };
}

/** Entries are shown as "#12" and pull requests as "#214", so both can be searched that way. */
const numbered = (value: string): Expression => ({
  $cond: [{ $isNumber: value }, { $concat: ['#', asText(value)] }, ''],
});

const SEARCHED: Expression = {
  $concat: [
    ...[
      numbered('$seq'),
      numbered('$metadata.number'),
      asText('$action'),
      asText('$actor.type'),
      asText('$actor.id'),
      asText('$actor.name'),
      asText('$target.type'),
      asText('$target.id'),
    ].flatMap((part) => [part, ' ']),
    flatten('$metadata', METADATA_DEPTH),
  ],
};

/** Words are separated by white space and control characters, which MongoDB refuses in a pattern. */
export const searchWords = (query: string | undefined): string[] =>
  (query ?? '').split(/[\s\p{Cc}]+/u).filter(Boolean);

const literally = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Keeps the entries that contain every word. Put it after the filter on the organisation. */
export const searchStages = (words: string[]): PipelineStage[] => [
  { $set: { searched: SEARCHED } },
  {
    $match: {
      $and: words.map((word) => ({ searched: { $regex: literally(word), $options: 'i' } })),
    },
  },
  { $unset: 'searched' },
];
