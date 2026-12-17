import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { buttonClass } from '@/components/ui/buttonClass';
import { SectionLink } from '../SectionLink';
import { WorkspaceLink } from '../WorkspaceLink';
import { useHasSession } from '../session';
import { Readout } from './Readout';
import { EDGES, LAYERS, RUNS, nodesFor, type Run } from './runs';

/** Downloaded after the headline has painted. The box around it already has its final size. */
const ImpactScene = lazy(() => import('@/scene'));

/** Time for the bridge to assemble before the first pull request crosses by itself. */
const FIRST_RUN_AFTER = 2400;

export function Hero() {
  const signedIn = useHasSession();
  const [run, setRun] = useState<Run | null>(null);
  const [origin, setOrigin] = useState<string | null>(null);
  /** Without WebGL2 the bridge is a drawing, and a drawing cannot be turned. */
  const [flat, setFlat] = useState(false);
  const touched = useRef(false);

  const play = (next: Run | null, from = next?.origin ?? null) => {
    touched.current = true;
    setRun(next);
    setOrigin(from);
  };
  /** A part where a recorded pull request starts plays it. The others only show what they carry. */
  const pick = (id: string | null) => play(RUNS.find((r) => r.origin === id) ?? null, id);

  // The case the product was built for crosses once, so the picture explains itself. It never
  // replaces something the visitor has already picked.
  const start = () => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    return window.setTimeout(
      () => {
        if (!touched.current) play(RUNS[0]!);
      },
      still ? 0 : FIRST_RUN_AFTER,
    );
  };

  return (
    <section aria-labelledby="hero-title" className="border-b border-line">
      <div className="relative md:grid md:grid-cols-[1.15fr_0.85fr] xl:block xl:h-[min(54rem,calc(100svh-3.5rem))] xl:min-h-[41rem]">
        <div className="pointer-events-none relative z-10 mx-auto w-full max-w-[90rem] px-4 pt-10 sm:px-6 sm:pt-14 md:pr-0 xl:px-10 xl:pt-12 xl:[@media(max-height:52rem)]:pt-8">
          <div className="max-w-[36rem] [&_a]:pointer-events-auto">
            <h1
              id="hero-title"
              className="display-title text-[2.375rem] sm:text-5xl xl:text-[3.25rem] xl:leading-[1.08] xl:[@media(max-height:52rem)]:text-[2.75rem]"
            >
              See what a change will break before your customers do
            </h1>
            <p className="mt-5 max-w-[30rem] text-base leading-relaxed text-ink-3 xl:text-[1.0625rem] xl:[@media(max-height:52rem)]:mt-4">
              Most software is several programs that rely on each other. Change one, and another can
              stop working while every test still says that all is well. Bifröst checks them
              together and gives one clear answer: safe to release, or not yet.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-3 xl:[@media(max-height:52rem)]:mt-5">
              <WorkspaceLink own={signedIn} />
              {signedIn ? (
                <WorkspaceLink own={false} variant="secondary" />
              ) : (
                <Link to="/register" className={buttonClass('secondary')}>
                  Create an account
                </Link>
              )}
            </div>
            <p className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-accent-fg [&_a]:underline-offset-4 [&_a]:hover:underline">
              <Link to="/tryme">Take the guided tour</Link>
              <SectionLink to="reason">See the problem in one picture</SectionLink>
            </p>
          </div>
        </div>

        {/* As wide as the text column's container, so that the bridge keeps clear of the text on
            every window size, and starts a little further right for the same reason. */}
        <div className="relative mt-4 h-[25rem] sm:h-[30rem] md:col-span-2 md:row-start-2 md:h-[26rem] lg:h-[32rem] xl:absolute xl:inset-x-0 xl:top-24 xl:bottom-12 xl:mx-auto xl:mt-0 xl:h-auto xl:max-w-[90rem] xl:pl-48 xl:[@media(max-height:52rem)]:top-12 xl:[@media(max-height:52rem)]:bottom-20 xl:[@media(max-height:52rem)]:pl-80">
          <SceneBoundary>
            <Suspense fallback={null}>
              <Started onStart={start} />
              <ImpactScene
                nodes={nodesFor(run)}
                edges={EDGES}
                origin={origin}
                onSelect={pick}
                onStatic={() => setFlat(true)}
                layers={LAYERS}
                ariaLabel="A bridge of five plates: stored data, records system, requests, website and customers"
              />
            </Suspense>
          </SceneBoundary>
        </div>

        {/* Right under the bridge, so that a thumb on a button does not push the bridge away. */}
        <div className="relative z-10 border-y border-line bg-surface md:col-span-2 md:row-start-3 md:border-b-0 xl:absolute xl:inset-x-0 xl:bottom-0">
          <div className="mx-auto flex max-w-[90rem] flex-col gap-x-6 gap-y-2 px-4 py-3 sm:px-6 xl:flex-row xl:items-center xl:px-10">
            <p id="hero-runs" className="shrink-0 text-sm font-medium text-ink">
              Send a change across
            </p>
            <div
              role="group"
              aria-labelledby="hero-runs"
              className="-mx-1 grid grid-cols-2 gap-1 sm:flex"
            >
              {RUNS.map((r) => (
                <button
                  key={r.commit}
                  type="button"
                  aria-pressed={run === r}
                  onClick={() => play(run === r ? null : r)}
                  className="h-10 rounded-md px-3 text-left text-sm text-ink-3 transition-colors duration-150 hover:bg-surface-3 hover:text-ink aria-pressed:bg-accent-tint aria-pressed:font-medium aria-pressed:text-accent-fg xl:h-9"
                >
                  {r.label}
                </button>
              ))}
            </div>
            <p className="text-[0.8125rem] leading-5 text-ink-muted xl:ml-auto xl:max-w-[32rem] xl:text-right">
              Real results, recorded on 15 December 2026 with a small example company.
              {!flat && ' Click any part, or drag to turn the bridge.'}
            </p>
          </div>
        </div>

        <div className="relative z-10 mx-auto w-full max-w-[90rem] px-4 py-6 sm:px-6 md:col-start-2 md:row-start-1 md:self-end md:pb-0 xl:pointer-events-none xl:absolute xl:inset-x-0 xl:bottom-20 xl:px-10">
          <div className="min-h-[19rem] md:min-h-0 xl:pointer-events-auto xl:ml-auto xl:w-[22.5rem]">
            <Readout run={run} origin={origin} />
          </div>
        </div>
      </div>
    </section>
  );
}

/** Mounts together with the scene, because Suspense holds it back until the code has arrived. */
function Started({ onStart }: { onStart: () => number }) {
  const start = useRef(onStart);
  useEffect(() => {
    const timer = start.current();
    return () => window.clearTimeout(timer);
  }, []);
  return null;
}

/** A scene that cannot load must not take the page with it: the buttons and readout still work. */
class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="absolute inset-x-4 top-1/2 text-center text-sm text-ink-muted">
        The 3D view did not load. The example changes and their results still work.
      </p>
    );
  }
}
