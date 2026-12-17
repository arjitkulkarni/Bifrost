import { describe, expect, it } from 'vitest';
import { assembled } from './corpus/assembled';
import { consumers } from './corpus/consumers';
import { everydayConsumers, everydayProducers } from './corpus/everyday';
import { libraries } from './corpus/libraries';
import { producers } from './corpus/producers';
import { rollouts } from './corpus/rollouts';
import { load, type Pair } from './corpus/run';
import { screens } from './corpus/screens';
import { consumerTraps, producerTraps } from './corpus/traps';
import { unknowable } from './corpus/unknowable';

/**
 * Producers and consumers as different teams write them. The expectations were worked out by
 * reading both sides, not by running the engine: a wrong `failed` here is a false block, a wrong
 * `passed` a missed break.
 */
const CORPORA: Array<[name: string, pairs: Pair[]]> = [
  ['ways to build a response', producers],
  ['responses put together in steps', assembled],
  ['ways to read a response', consumers],
  ['user interfaces', screens],
  ['query libraries', libraries],
  ['everyday API code', everydayProducers],
  ['everyday consumer code', everydayConsumers],
  ['rollouts in steps', rollouts],
  ['API code that hides what is sent', producerTraps],
  ['consumer code that hides what is read', consumerTraps],
  ['code that does not say', unknowable],
];

describe.each(CORPORA)('%s', (_corpus, pairs) => {
  describe.each(pairs)('$name', (pair) => {
    const run = load(pair);

    if (pair.reads) {
      it('finds exactly the fields that are read', () => {
        expect(run.readsOf(pair.endpoint)).toEqual([...pair.reads!].sort());
      });
    }

    it.each(pair.changes)('$title: $expect', (change) => {
      const outcome = run.open(change);
      expect(outcome.status, outcome.text).toBe(change.expect);
      if (change.fields)
        expect(outcome.failedFields, outcome.text).toEqual([...change.fields].sort());
      if (change.cites) expect(outcome.citedFiles, outcome.text).toEqual([...change.cites].sort());
    });
  });
});

describe('the corpus as a whole', () => {
  const pairs = CORPORA.flatMap(([, list]) => list);

  it('has unique names, so that a failure points to one pair', () => {
    expect(new Set(pairs.map((p) => p.name)).size).toBe(pairs.length);
  });

  it('never passes a change where the code does not say what is needed', () => {
    const silent = unknowable.flatMap((pair) =>
      pair.changes.filter((c) => c.expect === 'unknown').map((c) => load(pair).open(c)),
    );
    expect(silent.length).toBeGreaterThan(10);
    for (const { status, text } of silent) expect(status, text).not.toBe('passed');
  });
});
