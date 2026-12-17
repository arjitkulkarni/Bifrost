import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { sampleHref } from '@/app/workspaceChoice';
import { CANONICAL_PULL_REQUEST_ID } from '@/data/ids';
import { ForDevelopers } from '../ForDevelopers';
import { SectionLink } from '../SectionLink';
import { API_CODE, COMMITS, WEB_CODE, spotId, type Commit, type Spot } from './code';
import { CodePane } from './CodePane';
import { ExamplePage } from './ExamplePage';
import { Findings } from './Findings';
import { Handover } from './Handover';
import { Pipelines } from './Pipelines';
import { respond } from './people';
import './reason.css';

/** Both sides of the bug, the response that crosses between them, and who notices that it broke. */
export default function Reason() {
  // The page opens on the broken commit: most visitors look before they touch anything.
  const [commit, setCommit] = useState<Commit>('renamed');
  const [spot, setSpot] = useState<{ id: string } | null>(null);
  const [showCode, setShowCode] = useState(false);
  const code = useRef<HTMLDivElement>(null);
  const broken = commit === 'renamed';

  // A new object per click, so that asking for the same line twice shows it twice.
  useEffect(() => {
    const line = spot && code.current?.querySelector(`[data-spot="${spot.id}"]`);
    if (!line) return;
    const { top, bottom } = line.getBoundingClientRect();
    if (top > 72 && bottom < window.innerHeight) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    line.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  }, [spot]);

  const choose = (next: Commit) => {
    setCommit(next);
    setSpot(null);
  };
  const show = (next: Spot) => {
    setShowCode(true);
    setSpot({ id: spotId(next) });
  };
  const { sha, subject, says } = COMMITS.find((c) => c.id === commit)!;

  return (
    <div>
      <fieldset className="rs-rail">
        <legend className="sr-only">Version of the records system</legend>
        {COMMITS.map(({ id, label }) => (
          <label key={id} className="rs-stop">
            <input
              type="radio"
              name="reason-commit"
              checked={commit === id}
              onChange={() => choose(id)}
              className="sr-only"
            />
            <span aria-hidden className="rs-dot" />
            <span className="rs-subject">{label}</span>
          </label>
        ))}
      </fieldset>

      <Handover commit={commit} />
      <p aria-live="polite" className="mt-6 text-center text-[0.9375rem] text-ink-3">
        {says}
      </p>

      <div className="mt-12 grid gap-x-10 gap-y-10 lg:mt-14 lg:grid-cols-[minmax(0,1fr)_19rem_minmax(0,1.2fr)]">
        <Witness title="What the usual tests say">
          <Pipelines commit={commit} />
        </Witness>
        <Witness title="What a person sees">
          <ExamplePage commit={commit} onCommit={choose} />
        </Witness>
        <Witness title="What Bifröst says">
          <Findings commit={commit} onShow={show} />
        </Witness>
      </div>

      <ForDevelopers
        label="the code on both sides"
        open={showCode}
        onToggle={setShowCode}
        className="mt-12"
      >
        <p className="text-sm text-ink-3">
          <span className="font-mono text-xs text-ink-muted">{sha}</span> {subject}
        </p>
        <div ref={code} className="mt-4 grid items-start gap-5 lg:grid-cols-2">
          <CodePane
            repository="acme/customer-api"
            role="Sends the response"
            excerpts={API_CODE[commit]}
            added={commit === 'main' ? undefined : /\b(fullName|Deprecated)\b/}
            spot={spot?.id ?? null}
          />
          <div className="min-w-0 space-y-5">
            <CodePane
              repository="acme/customer-web"
              role="Reads the response"
              excerpts={WEB_CODE}
              broken={broken ? /user\.name/ : undefined}
              spot={spot?.id ?? null}
            />
            <div className="rounded-lg border border-line px-4 py-3">
              <p className="mb-1.5 font-mono text-2xs text-ink-muted">GET /api/users/:param</p>
              <Response commit={commit} />
            </div>
          </div>
        </div>
      </ForDevelopers>

      <div className="mt-10 grid gap-x-12 gap-y-6 lg:grid-cols-2">
        <div>
          <h3 className="text-base font-semibold">Why nobody noticed</h3>
          <p className="mt-2 max-w-[36rem] text-[0.9375rem] leading-relaxed text-ink-3">
            Each program is tested by itself. That is like checking that a key is cut perfectly and
            that a lock turns smoothly, without ever putting the key into the lock. Bifröst checks
            whether the two still fit together.
          </p>
        </div>
        <div>
          <h3 className="text-base font-semibold">Is this real?</h3>
          <p className="mt-2 max-w-[36rem] text-[0.9375rem] leading-relaxed text-ink-3">
            The company and its customers are made up. The two programs, the tests and the answers
            are real and were recorded. You can{' '}
            <Link
              to={sampleHref(`/app/pull-requests/${CANONICAL_PULL_REQUEST_ID}`)}
              className={TEXT_LINK}
            >
              open a larger version of this case in the sample
            </Link>
            , where it is change #184, or{' '}
            <SectionLink to="run" className={TEXT_LINK}>
              run it on your own computer
            </SectionLink>
            .
          </p>
        </div>
      </div>
    </div>
  );
}

const TEXT_LINK = 'font-medium text-accent-fg underline-offset-4 hover:underline';

function Witness({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-3 text-base font-semibold text-ink">{title}</h3>
      {children}
    </div>
  );
}

/** The body that the API of this commit sends for the first person. */
function Response({ commit }: { commit: Commit }) {
  const { id, ...fields } = respond(commit)[0]!;
  return (
    <pre className="text-xs leading-5 text-ink-2">
      {'{\n'}
      {Object.entries({ id: `${id.slice(0, 4)}…${id.slice(-4)}`, ...fields }).map(
        ([key, value], i, all) => (
          <span key={key} className={/name/i.test(key) ? 'font-medium text-accent-fg' : undefined}>
            {`  "${key}": "${value}"${i < all.length - 1 ? ',' : ''}\n`}
          </span>
        ),
      )}
      {'}'}
    </pre>
  );
}
