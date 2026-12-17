import type { SectionId } from '../sections';

/** The choices that shaped the product, each with what it costs. `path` is where to read it. */
export interface DesignDecision {
  id: string;
  chose: string;
  cost: string;
  because: string[];
  path: string;
  demo?: 'hash-chain';
  link?: { to: SectionId; label: string };
}

export const DESIGN_DECISIONS: DesignDecision[] = [
  {
    id: 'evidence',
    chose: 'Evidence comes before opinion',
    cost: 'A good hunch without proof never reaches the report.',
    because: [
      'Every result has a number, such as E-001, and every reason for a decision points to one. If you disagree with a decision you can open the evidence and argue with that.',
      'It also makes gaps visible. A check that did not run is listed as not run, and a part that nothing checked is named.',
    ],
    path: 'packages/shared/src/evidence.ts',
    link: { to: 'decides', label: 'See the evidence for #184' },
  },
  {
    id: 'gates',
    chose: 'A failed gate beats any score',
    cost: 'One flaky required check can hold up a release until someone fixes or overrides it.',
    because: [
      'A score is an average, and averages hide things. Five passes next to a broken contract still look good on paper, and the page is still broken.',
      'So the score answers "how careful should we be", and the gates answer "may this go out at all". They are worked out separately.',
    ],
    path: 'packages/shared/src/risk.ts',
    link: { to: 'playground', label: 'Try it in the model' },
  },
  {
    id: 'ai',
    chose: 'AI may explain a decision and can never change it',
    cost: 'A model that spots something real still has to wait for a check that proves it.',
    because: [
      'The design gives Grok the finished evidence with secrets removed, and asks for an explanation that cites evidence numbers. The decision is made before the model is called, and nothing the model returns is fed back into it.',
      'Without a key, or with AI switched off, fixed rules write the explanation. The call to Grok is built and tested against a stand-in, not yet with a real key.',
    ],
    path: 'packages/shared/src/ai.ts',
  },
  {
    id: 'no-execution',
    chose: "Pull request code never runs on Bifröst's own server",
    cost: 'Teams have to set up a runner, and results take minutes.',
    because: [
      'Code in a pull request is untrusted input, and the server holds tokens and customer data. It may read that code as text and nothing more.',
      'Tests and builds belong in a separate runner, such as GitHub Actions, that starts clean and knows none of those secrets. Running code on the same computer as the API is possible for local development only, and off by default.',
    ],
    path: 'apps/api/src/providers/runners',
  },
  {
    id: 'audit',
    chose: 'The audit log is a chain of hashes',
    cost: 'A wrong entry can only be followed by a correction, never edited.',
    because: [
      'Each entry is sealed with a SHA-256 hash over its own content and the hash before it. Change an old entry and its seal no longer fits. Seal it again and the next one breaks instead.',
      'This shows that something was changed. It cannot prevent it, so the newest hash is worth keeping somewhere else as well.',
    ],
    path: 'apps/api/src/modules/audit/service.ts',
    demo: 'hash-chain',
  },
  {
    id: 'cookies',
    chose: 'Sessions live in cookies that scripts cannot read',
    cost: 'Every change needs a second token against forged requests.',
    because: [
      'A token kept in JavaScript can be taken by any script that gets onto the page. An HttpOnly cookie cannot be read at all, so the worst a hostile script can do ends with the tab.',
      'The price is paid with a CSRF token that each change has to repeat in a header, and with refresh tokens that work once. Using one twice is treated as reuse.',
    ],
    path: 'apps/api/src/modules/auth',
  },
  {
    id: 'queue',
    chose: 'MongoDB is the job queue as well',
    cost: 'It is slower than a dedicated queue, and stuck work needs a sweep.',
    because: [
      'One database to run, back up and reason about. A job and the data it belongs to are stored in the same place.',
      'Workers take a job with a lease that runs out. If a worker dies, the job becomes available again, so every handler has to be safe to run twice.',
    ],
    path: 'apps/api/src/jobs/queue.ts',
  },
  {
    id: 'light',
    chose: 'Hand-written 3D instead of a 3D library',
    cost: 'We maintain our own shaders, camera and fallback drawing.',
    because: [
      'The bridge at the top has one job: show how far a change reaches. That needs a small renderer, so the page loads less than 30 KB for it. Everything else in 3D on this page is CSS.',
      'It draws only while something moves, stops when you scroll away, and shows the finished picture without motion if your system asks for that.',
    ],
    path: 'apps/web/src/scene',
  },
];
