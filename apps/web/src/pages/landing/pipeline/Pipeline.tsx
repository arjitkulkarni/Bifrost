import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { Link } from 'react-router';
import { sampleHref } from '@/app/workspaceChoice';
import { Glyph } from '@/components/ui/Glyph';
import { buttonClass } from '@/components/ui/buttonClass';
import { CANONICAL_PULL_REQUEST_ID } from '@/data/ids';
import { ForDevelopers } from '../ForDevelopers';
import { prefersStill, useSeen } from '../motion';
import { PICTURES } from './Pictures';
import { STEPS } from './steps';
import { useClock } from './useClock';
import { rollMs, useRoll } from './useRoll';
import './pipeline.css';

/** Long enough to read a sheet's two lines before the change moves on. */
const STEP_MS = 2400;
/** The first walk is there to be seen, not read, and ends at the decision. */
const FIRST_WALK_MS = 1500;
const LAST = STEPS.length - 1;
/** What people came for. The first walk stops here, and without motion the deck starts here. */
const DECISION = STEPS.findIndex((s) => s.id === 'decide');
const SWIPE = 40;

/** The cube carries the state of the change on its front. */
const SIGNS = {
  none: 'M6 3v12M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 9a9 9 0 0 1-9 9',
  danger: 'M18 6 6 18M6 6l12 12',
  success: 'M20 6 9 17l-5-5',
  warning: 'M12 5v8M12 18.5v.01',
};

/**
 * The recorded run as a deck of eight planks. Each holds a folded sheet that swings up when the
 * change rolls past, so the deck fills with the artefacts that the decision rests on.
 */
export default function Pipeline() {
  const [at, setAt] = useState(() => (prefersStill() ? DECISION : 0));
  const [playing, setPlaying] = useState(false);
  /** Stopped half way, so the button goes on instead of starting over. */
  const [paused, setPaused] = useState(false);
  const [walk, setWalk] = useState<'waiting' | 'first' | 'asked'>('waiting');
  /** Stays open from step to step, for somebody who wants to read all the records. */
  const [showRecord, setShowRecord] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const seen = useSeen(stage, 0.7);
  const deck = useRef<HTMLOListElement>(null);
  const touchedAt = useRef<number | null>(null);
  const step = STEPS[at]!;
  const clock = useClock(step.at);
  const { cube, shade, trail, reached, landed } = useRoll(at);
  const stepMs = walk === 'first' ? FIRST_WALK_MS : STEP_MS;
  const end = walk === 'first' ? DECISION : LAST;

  // Walks once by itself when it comes into view, unless somebody was faster.
  if (seen && walk === 'waiting' && !prefersStill()) {
    setWalk('first');
    setPlaying(true);
  }

  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      setAt(Math.min(end, at + 1));
      if (at + 1 < end) return;
      setPlaying(false);
      setPaused(end < LAST);
    }, stepMs);
    return () => window.clearTimeout(timer);
  }, [playing, at, end, stepMs]);

  const go = (index: number) => {
    setWalk('asked');
    setPlaying(false);
    setPaused(false);
    setAt(Math.max(0, Math.min(LAST, index)));
  };
  const play = () => {
    setWalk('asked');
    if (!playing && !paused) setAt(0);
    setPaused(playing);
    setPlaying(!playing);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(LAST, at + by));
    go(next);
    deck.current?.querySelectorAll('button')[next]?.focus();
  };

  // Looking from the side that the mouse is on gives the deck its depth.
  const look = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    const { left, width } = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--look', `${((e.clientX - left) / width) * 2 - 1}`);
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={play} className={buttonClass('primary')}>
          {playing ? 'Pause' : paused ? 'Go on' : 'Play the recording'}
        </button>
        <button
          type="button"
          aria-label="Previous step"
          disabled={at === 0}
          onClick={() => go(at - 1)}
          className={`rotate-180 ${buttonClass('secondary', 'icon-md')}`}
        >
          <Glyph name="arrow" />
        </button>
        <button
          type="button"
          aria-label="Next step"
          disabled={at === LAST}
          onClick={() => go(at + 1)}
          className={buttonClass('secondary', 'icon-md')}
        >
          <Glyph name="arrow" />
        </button>
        <p className="nums ml-2 text-sm text-ink-muted">
          Step {at + 1} of {STEPS.length},{' '}
          <span className="font-medium text-ink">{clock.toFixed(1)} s</span> after it was proposed
        </p>
      </div>

      <div
        ref={stage}
        className="pl-stage"
        data-playing={playing || undefined}
        style={
          { '--at': at, '--step-ms': `${stepMs}ms`, '--roll-ms': `${rollMs(1)}ms` } as CSSProperties
        }
        onPointerMove={look}
        onPointerLeave={(e) => e.currentTarget.style.setProperty('--look', '0')}
        onPointerDown={(e) => {
          touchedAt.current = e.pointerType === 'mouse' ? null : e.clientX;
        }}
        onPointerUp={(e) => {
          const moved = touchedAt.current === null ? 0 : e.clientX - touchedAt.current;
          if (Math.abs(moved) > SWIPE) go(at - Math.sign(moved));
        }}
      >
        <ol ref={deck} className="pl-deck" onKeyDown={onKeyDown}>
          {STEPS.map((s, i) => (
            <li
              key={s.id}
              className="pl-plank"
              data-state={i === at ? 'here' : i < at ? 'done' : 'ahead'}
              data-up={i <= reached || undefined}
              data-tone={s.tone}
            >
              <button
                type="button"
                aria-current={i === at ? 'step' : undefined}
                aria-label={`Step ${i + 1}, ${s.name}`}
                onClick={() => go(i)}
                className="pl-hit"
              >
                <span aria-hidden className="pl-slot" />
                <span aria-hidden className="pl-sheet">
                  <span className="pl-side pl-back" />
                  <span className="pl-side pl-print">
                    {PICTURES[s.id]}
                    <span className="pl-sheet-big">{s.sheet[0]}</span>
                    <span className="pl-sheet-small">{s.sheet[1]}</span>
                  </span>
                </span>
                <span aria-hidden className="pl-front">
                  <span className="pl-name">{s.name}</span>
                  <span className="nums pl-time">{s.at.toFixed(1)} s</span>
                </span>
              </button>
            </li>
          ))}
          <li aria-hidden className="pl-lane" data-tone={STEPS[Math.min(reached, at)]!.tone}>
            <span ref={trail} className="pl-trail" />
            {landed && <span key={at} className="pl-ring" />}
            <span ref={shade} className="pl-shade" />
            <span ref={cube} className="pl-cube">
              <i data-side />
              <i data-side />
              <i data-side />
              <i data-side />
              <i className="pl-face">
                <svg viewBox="0 0 24 24">
                  <path d={SIGNS[STEPS[Math.min(reached, at)]!.tone ?? 'none']} />
                </svg>
              </i>
            </span>
          </li>
        </ol>
      </div>

      <div
        aria-live={playing ? 'off' : 'polite'}
        className="grid gap-x-12 gap-y-8 border-t border-line pt-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
      >
        <div>
          <h3 className="text-xl font-semibold tracking-[-0.015em] text-ink">{step.title}</h3>
          <p className="mt-3 max-w-[32rem] text-[0.9375rem] leading-relaxed text-ink-3 lg:min-h-[6.25rem]">
            {step.what}
          </p>
          <p className="mt-5 max-w-[32rem] border-l-2 border-line pl-4 text-[0.8125rem] leading-5 text-ink-muted">
            This is a real recording with two very small programs. A script played the people, so
            they answer within seconds. Real people and larger programs take longer.
          </p>
          <Link
            to={sampleHref(`/app/pull-requests/${CANONICAL_PULL_REQUEST_ID}`)}
            className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            Open such a report in the sample
            <Glyph name="arrow" className="size-4" />
          </Link>
        </div>
        {/* Reserved for the tallest step, so that playing does not move the page. */}
        <div className="min-h-[24rem] lg:min-h-[22rem]">
          <h4 className="text-sm font-semibold text-ink">What this step found</h4>
          <div key={step.id} className="pl-artefact mt-3 border-t border-line pt-1">
            {step.shows}
          </div>
          <ForDevelopers
            label={step.record.name}
            open={showRecord}
            onToggle={setShowRecord}
            className="mt-5"
          >
            <p className="mb-3 text-sm leading-6 text-ink-3">{step.record.what}</p>
            {step.record.body}
          </ForDevelopers>
        </div>
      </div>
    </div>
  );
}
