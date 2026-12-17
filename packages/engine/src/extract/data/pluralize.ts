/**
 * Collection name Mongoose derives from a model name. The rules and their order are those of
 * Mongoose's own pluralizer; anything else would link models to the wrong collection.
 */

const RULES: ReadonlyArray<[RegExp, string]> = [
  [/human$/gi, 'humans'],
  [/(m|wom)an$/gi, '$1en'],
  [/(pe)rson$/gi, '$1ople'],
  [/(child)$/gi, '$1ren'],
  [/^(ox)$/gi, '$1en'],
  [/(ax|test)is$/gi, '$1es'],
  [/(octop|cact|foc|fung|nucle)us$/gi, '$1i'],
  [/(alias|status|virus)$/gi, '$1es'],
  [/(bu)s$/gi, '$1ses'],
  [/(buffal|tomat|potat)o$/gi, '$1oes'],
  [/([ti])um$/gi, '$1a'],
  [/sis$/gi, 'ses'],
  [/(?:([^f])fe|([lr])f)$/gi, '$1$2ves'],
  [/(hive)$/gi, '$1s'],
  [/([^aeiouy]|qu)y$/gi, '$1ies'],
  [/(x|ch|ss|sh)$/gi, '$1es'],
  [/(matr|vert|ind)ix|ex$/gi, '$1ices'],
  [/([m|l])ouse$/gi, '$1ice'],
  [/(kn|w|l)ife$/gi, '$1ives'],
  [/(quiz)$/gi, '$1zes'],
  [/^goose$/i, 'geese'],
  [/s$/gi, 's'],
  [/([^a-z])$/, '$1'],
  [/$/gi, 's'],
];

const UNCOUNTABLE = new Set([
  ...[
    'advice',
    'energy',
    'excretion',
    'digestion',
    'cooperation',
    'health',
    'justice',
    'labour',
    'machinery',
  ],
  ...[
    'equipment',
    'information',
    'pollution',
    'sewage',
    'paper',
    'money',
    'species',
    'series',
    'rain',
    'rice',
  ],
  ...['fish', 'sheep', 'moose', 'deer', 'news', 'expertise', 'status', 'media'],
]);

export function collectionNameFor(modelName: string): string {
  const name = modelName.toLowerCase();
  if (UNCOUNTABLE.has(name)) return name;
  for (const [pattern, replacement] of RULES) {
    // `search` ignores the state that global patterns keep between calls to `test`.
    if (name.search(pattern) >= 0) return name.replace(pattern, replacement);
  }
  return name;
}
