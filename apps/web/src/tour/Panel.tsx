import type { Ref } from 'react';
import { ArrowLeft, ArrowRight, Check, Pause, Play, X } from 'lucide-react';
import { Button, IconButton, Spinner } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { Proof, TourSession } from './session';
import { chaptersOf, type Step, type Tour } from './steps';

export interface PanelProps {
  ref: Ref<HTMLDivElement>;
  bar: Ref<HTMLDivElement>;
  tour: Tour;
  step: Step;
  session: TourSession;
  proof: Proof | undefined;
  /** A button is being pressed for the visitor. */
  busy: boolean;
  /** The step has not worked within a reasonable time. */
  stalled: boolean;
  /** The visitor is on another page than the step. */
  away: boolean;
  tookOver: boolean;
  onMain: () => void;
  onBack: () => void;
  onReturn: () => void;
  onAuto: (auto: boolean) => void;
  onSpeed: () => void;
  onClose: () => void;
}

/** The text of the tour. It sits where subtitles sit, so that the page keeps the room it needs. */
export function Panel({
  ref,
  bar,
  tour,
  step,
  session,
  proof,
  busy,
  stalled,
  away,
  tookOver,
  onMain,
  onBack,
  onReturn,
  onAuto,
  onSpeed,
  onClose,
}: PanelProps) {
  const { auto, speed } = session;
  const open = !proof && Boolean(step.act ?? step.waits);
  const last = session.step === tour.steps.length - 1;
  const main = open ? (step.act?.label ?? step.waits) : last ? 'See the receipt' : 'Next';
  const waiting = open && !step.act && !stalled;

  return (
    <div
      ref={ref}
      // A modal dialog hides everything outside of it from screen readers, except live regions.
      aria-live="off"
      className="tour-panel"
    >
      <section
        aria-label={`${tour.name}, step ${session.step + 1} of ${tour.steps.length}`}
        className="animate-pop-in overflow-hidden rounded-xl border border-line-strong bg-surface shadow-pop"
      >
        <div aria-hidden className="h-0.5 bg-surface-3">
          <div ref={bar} className="h-full origin-left scale-x-0 bg-accent" />
        </div>
        <div className="flex items-center gap-3 px-4 pt-3 sm:px-5">
          <Chapters tour={tour} at={session.step} />
          <IconButton label="Close the tour" size="sm" className="-mr-2" onClick={onClose}>
            <X aria-hidden />
          </IconButton>
        </div>

        <div className="flex flex-col gap-x-8 gap-y-3 px-4 pt-1.5 pb-4 sm:px-5 md:flex-row md:items-end">
          <div aria-live="polite" className="min-w-0 flex-1 md:min-h-[6.25rem]">
            <h2 className="text-[1.0625rem] leading-6 font-semibold">{step.title}</h2>
            <p className="mt-1 max-w-[68ch] text-[0.9375rem] leading-6 text-ink-3">{step.text}</p>
            <p className="mt-1.5 flex min-h-5 items-start gap-1.5 text-[0.8125rem] leading-5">
              {stalled ? (
                <span className="text-warning-fg">
                  This step did not finish. Do it on the page, or go on without it.
                </span>
              ) : proof?.text ? (
                <span className="flex animate-fade-in items-start gap-1.5 text-success-fg">
                  <Check aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>
                    <span className="sr-only">Checked: </span>
                    {proof.text}
                    {proof.entry !== undefined && (
                      <span className="nums text-ink-muted"> Audit entry {proof.entry}.</span>
                    )}
                  </span>
                </span>
              ) : tookOver && !auto ? (
                <span className="text-ink-muted">
                  You took over, so the autopilot stopped. Continue here, or let it play on.
                </span>
              ) : null}
            </p>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2">
            <IconButton
              label="Back"
              size="sm"
              disabled={session.step === 0 || busy}
              onClick={onBack}
              className="mr-auto md:mr-0"
            >
              <ArrowLeft aria-hidden />
            </IconButton>
            {auto ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  className="nums w-12 px-0"
                  aria-label={`Speed ${speed}, press to change`}
                  onClick={onSpeed}
                >
                  {speed}×
                </Button>
                <Button
                  size="sm"
                  className="w-24"
                  icon={<Pause aria-hidden />}
                  onClick={() => onAuto(false)}
                >
                  Pause
                </Button>
                <IconButton label="Skip the pause" size="sm" onClick={onMain}>
                  <ArrowRight aria-hidden />
                </IconButton>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Play aria-hidden />}
                  onClick={() => onAuto(true)}
                >
                  Autoplay
                </Button>
                {away && !busy ? (
                  <Button size="sm" variant="primary" onClick={onReturn}>
                    Take me back
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={busy}
                    disabled={waiting}
                    icon={waiting ? <Spinner /> : undefined}
                    iconRight={open ? undefined : <ArrowRight aria-hidden />}
                    onClick={onMain}
                  >
                    {stalled ? 'Go on' : main}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function Chapters({ tour, at }: { tour: Tour; at: number }) {
  const chapters = chaptersOf(tour);
  return (
    <ol aria-label="Chapters" className="flex min-w-0 flex-1 gap-1.5 sm:gap-3">
      {chapters.map(({ name, first, steps }) => {
        const inside = at >= first && at < first + steps.length;
        const share = Math.min(1, Math.max(0, (at - first + 1) / steps.length));
        return (
          <li
            key={name}
            aria-current={inside ? 'step' : undefined}
            className={cn('min-w-0 flex-1', inside && 'max-sm:flex-[2.5]')}
          >
            <span
              className={cn(
                'block truncate text-xs leading-5',
                inside ? 'font-medium text-ink' : 'text-ink-muted max-sm:invisible',
              )}
            >
              {name}
            </span>
            <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-surface-4">
              <span
                className="block h-full origin-left rounded-full bg-accent transition-transform duration-300"
                style={{ transform: `scaleX(${share})` }}
              />
            </span>
          </li>
        );
      })}
    </ol>
  );
}
