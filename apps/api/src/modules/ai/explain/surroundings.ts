import type { EvidenceFact, ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import { environmentDetails, previewDetails, securityDetails } from './details';
import { plainPoint, type Point, type PointBuilder } from './point';
import { capital, cite, code, joined, list, plural, shortList, spots } from './words';

/** Explains what surrounds the code: variables of the environments, preview answers, secrets, reach. */

export const environmentPoints: PointBuilder = (evidence, facts) =>
  evidence.map((item) => {
    const { data: details } = environmentDetails.safeParse(item.details);
    if (!details) return plainPoint(item);
    const variable = code(details.variable, 80);
    const places = details.references.map((r) => ({
      repoKey: item.source?.repoKey ?? facts.repoKey,
      ...r,
    }));
    const base = { ...plainPoint(item), ...(places.length > 0 ? { places } : {}) };
    if (item.status === 'failed') {
      const where = list(details.missingIn.map((name) => quotable(name, 60)));
      return {
        ...base,
        brief: `${quotable(details.variable, 80)} is not set in ${where}`,
        more: [
          'The program would run there without this value, so it can stop or do something wrong',
        ],
        fixes: [
          `Set ${variable} in ${where} before this is released.`,
          `Or list ${variable} under env.optional in bifrost.config.json, if the code works without it.`,
        ],
        plan: [`Set ${variable} in ${where} ${cite([item])}.`],
      };
    }
    return {
      ...base,
      brief: `${quotable(details.variable, 80)} is not declared in bifrost.config.json`,
      fixes: [
        `List ${variable} under env.required or env.optional in bifrost.config.json. From then on a missing value is reported.`,
      ],
      plan: [`Declare ${variable} in bifrost.config.json ${cite([item])}.`],
      questions: [`Is ${variable} set in every environment that runs this code?`],
    };
  });

export const previewPoints: PointBuilder = (evidence) =>
  evidence.map((item) => {
    const { data: details } = previewDetails.safeParse(item.details);
    const broken = (details?.routes ?? []).filter(
      (r) => r.status !== r.expectStatus || r.missingKeys.length > 0 || r.error,
    );
    if (broken.length === 0) return plainPoint(item);
    const answers = broken.map((r) => {
      const path = code(r.path, 120);
      if (r.status === undefined) return `${path} gave no answer`;
      if (r.status !== r.expectStatus) {
        return `${path} answered ${r.status} instead of ${r.expectStatus}`;
      }
      return r.missingKeys.length > 0
        ? `the answer of ${path} lacks ${shortList(
            r.missingKeys.map((k) => code(k, 60)),
            4,
          )}`
        : `${path} reported ${code(r.error ?? 'an error', 160)}`;
    });
    const what = `${plural(broken.length, 'route')} of the preview deployment ${broken.length === 1 ? 'does' : 'do'} not answer as declared`;
    return {
      ...plainPoint(item),
      brief: what,
      title: what,
      lead: joined([`${what} ${cite([item])}`, capital(shortList(answers, 3, 'more routes'))]),
      fixes: [
        'Open the route on the preview deployment, and correct the error behind it in this pull request.',
        'Or correct preview.routes in bifrost.config.json, if the expectation is out of date.',
      ],
      plan: [`Get every declared preview route to answer as expected ${cite([item])}.`],
    };
  });

export const securityPoints: PointBuilder = (evidence, facts) =>
  evidence.map((item) => securityPoint(item, facts));

function securityPoint(item: EvidenceFact, facts: ExplanationFacts): Point {
  const { data: details } = securityDetails.safeParse(item.details);
  const base = plainPoint(item);
  if (!details || details.findings.length === 0) return base;
  const isSecret = /secret|credential/i.test(`${item.key} ${item.checkName}`);
  const places = details.findings.map((f) => ({
    repoKey: item.source?.repoKey ?? facts.repoKey,
    file: f.file,
    line: f.line,
  }));
  if (!isSecret) return { ...base, places };

  const isOne = details.findings.length === 1;
  const it = isOne ? 'it' : 'them';
  const found = details.findings
    .slice(0, 3)
    .map((f, i) => `${quotable(f.message, 200).replace(/\.$/, '')} at ${spots([places[i]!])}`);
  return {
    ...base,
    brief: `${isOne ? 'a credential is' : `${details.findings.length} credentials are`} written in the code`,
    lead: joined([
      `${found[0]!} ${cite([item])}`,
      ...found.slice(1),
      ...(details.findings.length > 3
        ? [`The evidence lists ${details.findings.length - 3} more`]
        : []),
      `Everybody who can read this repository can use ${it}. Removing the ${isOne ? 'line' : 'lines'} is not enough, because the Git history keeps ${it}`,
    ]),
    places,
    fixes: [
      `Revoke ${it} where ${isOne ? 'it was' : 'they were'} issued, and have ${isOne ? 'a new one' : 'new ones'} created.`,
      `Read the new ${isOne ? 'value' : 'values'} from the environment, so that nothing secret is in the repository.`,
      'If a value is only test data, use one that is visibly made up.',
    ],
    plan: [
      `Revoke the ${isOne ? 'credential' : 'credentials'} in the code, and read the new ${isOne ? 'one' : 'ones'} from the environment ${cite([item])}.`,
    ],
    questions: [`Has anybody used ${it} since the commit?`],
  };
}

export const impactPoints: PointBuilder = (evidence) =>
  evidence.map((item) => ({
    ...plainPoint(item, {
      fixes: [
        'Correct what keeps the named files from being read, for example a syntax error, and let the analysis run again.',
        'Or check by hand who uses what these files contain.',
      ],
    }),
    plan: [`Check by hand who uses the files that could not be read ${cite([item])}.`],
  }));
