import type { ReactNode } from 'react';
import { Play } from 'lucide-react';
import { Link } from 'react-router';
import { NAV_ITEMS } from '@/app/navigation';
import { sampleHref } from '@/app/workspaceChoice';
import { Glyph } from '@/components/ui/Glyph';
import { buttonClass } from '@/components/ui/buttonClass';
import { CANONICAL_PULL_REQUEST_ID } from '@/data/ids';
import { DecisionMark } from '@/pages/landing/icons';
import {
  DECISIONS,
  FACTORS,
  OWN_CODE,
  PAGE_NOTES,
  PEOPLE,
  QUESTIONS,
  WORKFLOW,
  type Stage,
} from './content';

const TEXT_LINK = 'font-medium text-accent-fg underline-offset-4 hover:underline';

/** A page of the sample. "report:risk" is that tab in the report of the change that was stopped. */
function inSample(to: string): string {
  const [, tab] = /^report:(\w+)$/.exec(to) ?? [];
  return tab
    ? `${sampleHref(`/app/pull-requests/${CANONICAL_PULL_REQUEST_ID}`)}&tab=${tab}`
    : sampleHref(to);
}

/** Everything the tours show, to read and to look up. */
export function Guide() {
  return (
    <>
      <Part
        id="workflow"
        title="One change, from the idea to the customers"
        intro="Three take part: the person who writes the code, Bifröst, and the person who answers for the release. This is who does what, and when."
      >
        <Workflow />
      </Part>

      <Part
        id="pages"
        title="Find your way around"
        intro="Every page answers one question. The links open the sample, where you can try everything."
        raised
      >
        <Pages />
      </Part>

      <Part
        id="reading"
        title="How to read a report"
        intro="First look at the decision, then at the reason next to it. Everything below is there for when you want to check it."
      >
        <Reading />
      </Part>

      <Part
        id="own-code"
        title="Use it with your own code"
        intro="Six steps, and the first one is enough to see real checks run on your computer."
        raised
      >
        <OwnCode />
      </Part>

      <Part id="questions" title="Questions" intro="What people ask before they press play.">
        <div className="divide-y divide-line border-y border-line">
          {QUESTIONS.map(({ question, answer }) => (
            <details key={question} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-4 font-medium text-ink [&::-webkit-details-marker]:hidden">
                {question}
                <Glyph
                  name="arrow"
                  className="size-4 shrink-0 rotate-90 text-ink-muted transition-transform duration-150 group-open:-rotate-90"
                />
              </summary>
              <p className="max-w-[44rem] pb-5 text-[0.9375rem] leading-relaxed text-ink-3">
                {answer}
              </p>
            </details>
          ))}
        </div>
      </Part>

      <section aria-labelledby="end-title" className="bg-surface">
        <div className="mx-auto max-w-[40rem] px-4 py-20 text-center sm:px-6 lg:py-28">
          <h2 id="end-title" className="display-title text-[2.125rem] sm:text-[2.75rem]">
            Now see it happen
          </h2>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <Link to="/tryme/autopilot" className={buttonClass('primary')}>
              <Play aria-hidden />
              Start the autopilot
            </Link>
            <Link to="/register" className={buttonClass('secondary')}>
              Create an account
            </Link>
          </div>
          <p className="mt-5 text-sm text-ink-muted">
            How it is built, and what is not built yet, is on the{' '}
            <Link to="/#built" className={TEXT_LINK}>
              start page
            </Link>
            .
          </p>
        </div>
      </section>
    </>
  );
}

function Part({
  id,
  title,
  intro,
  raised = false,
  children,
}: {
  id: string;
  title: string;
  intro: string;
  raised?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={`scroll-mt-14 border-b border-line ${raised ? 'bg-surface' : ''}`}
    >
      <div className="mx-auto max-w-[78rem] px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <header className="grid gap-x-12 gap-y-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-end">
          <h2
            id={`${id}-title`}
            className="display-title max-w-[38rem] text-[2rem] sm:text-[2.5rem]"
          >
            {title}
          </h2>
          <p className="max-w-[34rem] text-[0.9375rem] leading-relaxed text-ink-3 lg:pb-1">
            {intro}
          </p>
        </header>
        <div className="mt-10 lg:mt-12">{children}</div>
      </div>
    </section>
  );
}

const LANES = [
  ['author', 'Author'],
  ['system', 'Bifröst'],
  ['lead', 'Release lead'],
] as const satisfies ReadonlyArray<readonly [keyof Stage, string]>;

const LANE_GRID = 'lg:grid-cols-[14rem_repeat(3,minmax(0,1fr))_8.5rem]';

/** Three lanes on wide screens. On narrow ones each step lists only who has something to do. */
function Workflow() {
  return (
    <div>
      <div
        aria-hidden
        className={`hidden gap-x-6 border-b border-line-strong pb-3 text-sm font-medium text-ink-muted lg:grid ${LANE_GRID}`}
      >
        <span>Step</span>
        {LANES.map(([key, label]) => (
          <span key={key}>{label}</span>
        ))}
        <span>In the app</span>
      </div>
      <ol>
        {WORKFLOW.map((stage, i) => (
          <li
            key={stage.title}
            className={`grid gap-x-6 gap-y-3 border-b border-line py-5 ${LANE_GRID}`}
          >
            <h3 className="flex gap-3 text-base leading-6 font-semibold">
              <span aria-hidden className="nums w-4 shrink-0 text-ink-muted">
                {i + 1}
              </span>
              {stage.title}
            </h3>
            {LANES.map(([key, label]) =>
              stage[key] ? (
                <p
                  key={key}
                  className="text-[0.9375rem] leading-6 text-ink-3 max-lg:ml-7 max-lg:max-w-[40rem]"
                >
                  <span className="font-medium text-ink lg:sr-only">{label}: </span>
                  {stage[key]}
                </p>
              ) : (
                <span key={key} className="max-lg:hidden" />
              ),
            )}
            <p className="text-sm leading-6 max-lg:ml-7">
              <Link to={inSample(stage.place.to)} className={TEXT_LINK}>
                {stage.place.label}
              </Link>
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Pages() {
  return (
    <ul className="grid gap-x-12 md:grid-cols-2">
      {NAV_ITEMS.map(({ to, label, icon: Icon }) => {
        const note = PAGE_NOTES[to];
        return (
          note && (
            <li key={to} className="flex gap-4 border-t border-line py-6">
              <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-accent-fg" />
              <div className="min-w-0">
                <h3 className="text-base leading-6 font-semibold">
                  <Link to={inSample(to)} className="underline-offset-4 hover:underline">
                    {label}
                  </Link>
                  <span className="font-normal text-ink-3">: {note.question}</span>
                </h3>
                <p className="mt-1.5 text-[0.9375rem] leading-relaxed text-ink-3">{note.text}</p>
                <p className="mt-2 text-sm leading-6 text-ink-2">
                  <span className="font-medium text-ink">Try this:</span> {note.tryThis}
                </p>
              </div>
            </li>
          )
        );
      })}
    </ul>
  );
}

function Reading() {
  return (
    <>
      <dl className="border-t border-line">
        {DECISIONS.map(({ decision, means, todo }) => (
          <div
            key={decision}
            className="grid gap-x-8 gap-y-2 border-b border-line py-4 text-[0.9375rem] leading-6 md:grid-cols-[13rem_1fr_1fr] md:items-baseline"
          >
            <dt>
              <DecisionMark decision={decision} />
            </dt>
            <dd className="text-ink-2">{means}</dd>
            <dd className="text-ink-3">{todo}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-14 grid gap-x-12 gap-y-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div>
          <h3 className="text-lg font-semibold">How the score adds up</h3>
          <p className="mt-2 max-w-[40rem] text-[0.9375rem] leading-relaxed text-ink-3">
            Six questions get 0 to 100 points each, and each counts with its weight. Below 25 is
            low, and 75 blocks. Gates come before all of this: one failed gate blocks, whatever the
            score is. Every project can choose its own weights, limits and gates.
          </p>
          <ul className="mt-5">
            {FACTORS.map(({ name, weight, asks }) => (
              <li
                key={name}
                className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 border-t border-line py-3 text-[0.9375rem] sm:grid-cols-[8.5rem_1fr_7rem_2.5rem]"
              >
                <span className="font-medium text-ink">{name}</span>
                <span className="text-ink-3 max-sm:order-last max-sm:col-span-2">{asks}</span>
                <span aria-hidden className="h-1.5 rounded-full bg-surface-4 max-sm:hidden">
                  <span
                    className="block h-full rounded-full bg-accent"
                    style={{ width: `${weight * 4}%` }}
                  />
                </span>
                <span className="nums text-right text-ink-2">{weight}%</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="text-lg font-semibold">Who may do what</h3>
          <p className="mt-2 text-[0.9375rem] leading-relaxed text-ink-3">
            Each role may also do everything that the roles before it may do.
          </p>
          <dl className="mt-5">
            {PEOPLE.map(([role, may]) => (
              <div
                key={role}
                className="grid grid-cols-[6.5rem_1fr] gap-x-4 border-t border-line py-3 text-[0.9375rem] leading-6"
              >
                <dt className="font-medium text-ink">{role}</dt>
                <dd className="text-ink-3">{may}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </>
  );
}

function OwnCode() {
  return (
    <>
      <ol className="grid gap-x-12 md:grid-cols-2">
        {OWN_CODE.map(({ title, text, code }, i) => (
          <li key={title} className="min-w-0 border-t border-line py-6">
            <h3 className="flex gap-3 text-base font-semibold">
              <span aria-hidden className="nums text-ink-muted">
                {i + 1}
              </span>
              {title}
            </h3>
            <p className="mt-1.5 ml-7 text-[0.9375rem] leading-relaxed text-ink-3">{text}</p>
            {code && (
              <pre
                tabIndex={0}
                className="mt-3 ml-7 overflow-x-auto rounded-md border border-line bg-canvas px-3 py-2.5 font-mono text-[0.8125rem] leading-5"
              >
                <code>{code}</code>
              </pre>
            )}
          </li>
        ))}
      </ol>
      <p className="mt-6 max-w-[46rem] text-sm leading-6 text-ink-muted">
        To be honest about it: GitHub and Vercel were not available while this was built. What talks
        to them was tested against stand-ins written from their documentation, and not yet with a
        real account. The first step uses real git repositories on your computer and does not need
        them.
      </p>
    </>
  );
}
