import { MarkIcon, type Mark } from '../icons';
import { SECONDS, TRANSCRIPT, type Line } from './transcript';

const STEPS = [
  {
    title: 'Get it ready',
    text: 'You need Node.js 22.22, 24.11 or 26, or a later version of these, and git.',
    command: 'npm install',
  },
  {
    title: 'Start it with the example repositories',
    text: 'No account, no token and no database to set up. The first start downloads a MongoDB for development.',
    command: 'npm run dev:demo',
  },
  {
    title: 'Or let a script go the whole way',
    text: 'While it runs, this uses the API from a second terminal: from the first analysis to the release.',
    command: 'npm run demo:simulate',
  },
];

const TONE: Record<Mark, string> = {
  passed: 'text-success-fg',
  failed: 'text-danger-fg',
  warning: 'text-warning-fg',
  unknown: 'text-ink-muted',
};

/** How to start it, next to what the script printed when it was last run. */
export default function Run() {
  return (
    <div className="grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <ol className="self-start">
        {STEPS.map(({ title, text, command }) => (
          <li key={command} className="border-t border-line py-5">
            <h3 className="text-base font-semibold tracking-[-0.01em]">{title}</h3>
            <p className="mt-1 max-w-[30rem] text-sm leading-[1.4rem] text-ink-3">{text}</p>
            <pre className="mt-3 overflow-x-auto rounded-md border border-line bg-canvas px-3 py-2 font-mono text-[0.8125rem]">
              <code>{command}</code>
            </pre>
          </li>
        ))}
      </ol>
      <figure className="min-w-0">
        <figcaption className="mb-3 text-sm text-ink-3">
          What <code className="text-[0.9em]">npm run demo:simulate</code> printed on 16 December
          2026, after {SECONDS} seconds
        </figcaption>
        <div
          tabIndex={0}
          role="region"
          aria-label="Output of the script"
          className="max-h-[34rem] overflow-auto rounded-lg border border-line bg-canvas p-4 font-mono text-xs leading-5"
        >
          {TRANSCRIPT.map((line, i) => (
            <Output key={i} line={line} />
          ))}
        </div>
      </figure>
    </div>
  );
}

function Output({ line: { kind, text, mark } }: { line: Line }) {
  if (kind === 'step') return <p className="mt-4 font-semibold text-ink first:mt-0">{text}</p>;
  if (kind === 'decision')
    return <p className={`ml-4 font-semibold ${mark ? TONE[mark] : ''}`}>{text}</p>;
  if (kind === 'detail') return <p className="ml-10 text-ink-muted">{text}</p>;
  return (
    <p className="ml-4 flex gap-2 text-ink-2">
      {mark && <MarkIcon mark={mark} className="mt-[3px]" />}
      <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
    </p>
  );
}
