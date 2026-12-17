import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { workspace } from '@/data/workspace';
import { Frame, Pointer, type PointerHandle } from './Marks';
import { Panel } from './Panel';
import { CHECKS } from './proofs';
import { forgetBefore, prepareSample, sampleBefore } from './sample';
import { addProof, endTour, forgetProof, getTour, updateTour, useTour } from './session';
import type { TourSession } from './session';
import { bringIntoView, closeDialogs, dwell, find, perform, TICK_MS, until } from './stage';
import { DIALOG, readingTime, resultTime, TOURS, type Step } from './steps';
import './tour.css';

const Receipt = lazy(() => import('./Receipt'));

/**
 * Plays a tour on top of the app. The pages below are the real ones and know nothing about it.
 *
 * There is one player for both ways of taking a tour. With `auto` it reads, points, presses and
 * waits by itself. Without, the same buttons wait for the visitor, who can also press the real ones
 * on the page: a step counts as done when the workspace says so, whoever did it.
 */
export default function TourLayer() {
  const session = useTour();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!session) return;
    if (!session.fresh) return setReady(true);
    setReady(false);
    let left = false;
    prepareSample(session).then(
      () => !left && setReady(true),
      () => !left && setFailed(true),
    );
    return () => {
      left = true;
    };
    // Every other change of the session belongs to a tour that is already prepared.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.startedAt]);

  // The sample data did not download. The page underneath says so and offers to try again.
  useEffect(() => {
    if (failed) endTour();
  }, [failed]);

  if (!session || !ready || session.fresh) return null;
  if (session.finishedAt !== null)
    return (
      <Suspense>
        <Receipt session={session} />
      </Suspense>
    );
  return createPortal(<Player key={session.startedAt} session={session} />, document.body);
}

/** What is only known about the step that is on screen now. */
interface Moment {
  step: Step['id'];
  arrived: boolean;
  busy: boolean;
  stalled: boolean;
}

const START_OF = (step: Step): Moment => ({
  step: step.id,
  arrived: false,
  busy: false,
  stalled: false,
});

const isOn = ({ pathname, search }: { pathname: string; search: string }, at: string): boolean => {
  const wanted = new URL(at, 'http://app');
  const params = new URLSearchParams(search);
  return (
    pathname === wanted.pathname && [...wanted.searchParams].every(([k, v]) => params.get(k) === v)
  );
};

function Player({ session }: { session: TourSession }) {
  const tour = TOURS[session.tour];
  const { auto, speed, proofs } = session;
  const step = tour.steps[session.step]!;
  const proof = proofs.find((p) => p.step === step.id);
  const isDone = proof !== undefined;
  const acts = Boolean(step.act ?? step.waits);

  const [moment, setMoment] = useState(() => START_OF(step));
  const [tookOver, setTookOver] = useState(false);
  if (moment.step !== step.id) setMoment(START_OF(step));
  const { arrived, busy, stalled } = moment;
  const mark = (patch: Partial<Moment>) =>
    setMoment((m) => (m.step === step.id ? { ...m, ...patch } : m));

  const location = useLocation();
  const navigate = useNavigate();
  const here = useRef(location);
  useEffect(() => {
    here.current = location;
  }, [location]);
  const away = arrived && !isOn(location, step.at) && !isDone;

  const panel = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const pointer = useRef<PointerHandle>(null);
  /** Set by "skip the pause", used up by the pause that is running. */
  const hurry = useRef(false);

  const goTo = (at: string) => {
    if (isOn(here.current, at)) return;
    const samePage = new URL(at, 'http://app').pathname === here.current.pathname;
    void navigate(at, { preventScrollReset: samePage });
  };

  const next = () => {
    let i = session.step + 1;
    const seen = (s: Step) => s.target === DIALOG && proofs.some((p) => p.step === s.id);
    // Somebody who went back and comes forward again does not open every dialog a second time.
    while (tour.steps[i] && seen(tour.steps[i]!) && !document.querySelector(DIALOG)) i++;
    if (i < tour.steps.length) updateTour({ step: i });
    else updateTour({ finishedAt: Date.now(), auto: false });
  };
  const back = () => {
    let i = session.step - 1;
    while (i > 0 && tour.steps[i]!.target === DIALOG) i--;
    if (i >= 0) updateTour({ step: i, auto: false });
  };

  const act = async (signal: AbortSignal) => {
    if (!step.act) return;
    mark({ busy: true, stalled: false });
    const hand = {
      panel: () => panel.current,
      speed: () => getTour()?.speed ?? 1,
      pointAt: (element: HTMLElement, s: AbortSignal) =>
        pointer.current?.pointAt(element, s, getTour()?.speed ?? 1) ?? Promise.resolve(),
    };
    const pressed = await perform(step.act.moves, hand, signal);
    const worked = pressed && (await until(() => hasProof(step.id), 20_000, signal));
    mark({ busy: false, stalled: !worked });
    if (!worked) updateTour({ auto: false });
  };

  // Arriving: the right page, nothing open on top of it, and the part in question in view.
  const [manual, setManual] = useState<AbortController | null>(null);
  useEffect(() => {
    const control = new AbortController();
    setManual(control);
    void ignoreAbort(async () => {
      const inDialog = step.target === DIALOG;
      if (!inDialog) closeDialogs();
      goTo(step.at);
      const onPage = () => isOn(here.current, step.at);
      const element = await until(
        () => onPage() && find(step.target),
        inDialog ? 2_500 : 10_000,
        control.signal,
      );
      if (!element && inDialog && !hasProof(step.id)) {
        // A reload closes dialogs. The step before knows how to open this one again.
        const before = tour.steps[session.step - 1]!;
        forgetProof(before.id);
        updateTour({ step: session.step - 1 });
        return;
      }
      if (element) {
        bringIntoView(element, panel.current);
        pointer.current?.hide();
      }
      mark({ arrived: true });
      // Charts and lists that were still loading have pushed the part somewhere else by now.
      await dwell(900, control.signal, {
        speed: () => 1,
        hurry: () => false,
        onProgress: () => {},
      });
      const settled = find(step.target);
      if (settled && onPage()) bringIntoView(settled, panel.current);
    });
    return () => control.abort();
    // Everything used here belongs to the step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id]);

  // Asks the workspace again and again whether the step has worked.
  useEffect(() => {
    if (!arrived) return;
    const check = CHECKS[step.id];
    const look = async () => {
      if (hasProof(step.id)) return;
      const current = getTour();
      if (!current) return;
      const found = check
        ? check({
            state: await workspace.getState(),
            base: current.base,
            path: here.current.pathname,
          })
        : {};
      if (!found) return;
      addProof({ step: step.id, ...found });
      mark({ stalled: false });
    };
    void look();
    const timer = setInterval(() => void look(), TICK_MS);
    return () => clearInterval(timer);
  }, [step.id, arrived]);

  // The autopilot. Pausing aborts it, and playing on starts this step again from its text.
  useEffect(() => {
    if (!auto || !arrived) return;
    const control = new AbortController();
    const { signal } = control;
    hurry.current = false;
    const pause = async (ms: number) => {
      await dwell(ms, signal, {
        speed: () => getTour()?.speed ?? 1,
        hurry: () => hurry.current,
        onProgress: (share) => bar.current?.style.setProperty('transform', `scaleX(${share})`),
      });
      hurry.current = false;
    };
    void ignoreAbort(async () => {
      goTo(step.at);
      const open = acts && !hasProof(step.id);
      await pause(open && step.waits ? 2_500 : readingTime(step));
      if (step.act && !hasProof(step.id)) await act(signal);
      // Also for a step without a button: what it says has to be found before the tour goes on.
      else if (!(await until(() => hasProof(step.id), 40_000, signal))) mark({ stalled: true });
      if (!hasProof(step.id)) return updateTour({ auto: false });
      if (open) {
        await pause(step.movesOn ? 350 : resultTime(step));
      }
      next();
    });
    const drawn = bar.current;
    return () => {
      control.abort();
      mark({ busy: false });
      drawn?.style.setProperty('transform', 'scaleX(0)');
    };
    // See above: the step, and whether the tour plays, are all that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, arrived, step.id]);

  // Without the autopilot, a button whose result is the next step leads there.
  const wasDone = useRef<{ step: Step['id']; done: boolean }>({ step: step.id, done: isDone });
  useEffect(() => {
    const before = wasDone.current;
    wasDone.current = { step: step.id, done: isDone };
    if (auto || !step.movesOn || !isDone || before.step !== step.id || before.done) return;
    const timer = setTimeout(next, TICK_MS * 2);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id, isDone, auto]);

  const main = () => {
    if (auto) hurry.current = true;
    else if (busy) return;
    else if (step.act && !isDone && !stalled) {
      if (manual) void ignoreAbort(() => act(manual.signal));
    } else if (!step.waits || isDone || stalled) next();
  };

  const close = () => {
    const putBack = sampleBefore();
    forgetBefore();
    endTour();
    toast('The tour is closed', {
      description: 'What it changed is still in your sample workspace.',
      action: {
        label: 'Put it back',
        onClick: () =>
          void putBack().then(() => toast.success('The sample is as it was before the tour')),
      },
      duration: 12_000,
    });
  };

  useTakeOver(auto, panel, () => {
    setTookOver(true);
    updateTour({ auto: false });
  });
  useArrowKeys(panel, { main, back });
  useRoomForPanel(panel);

  return (
    <>
      {arrived && !away && <Frame target={step.target} panel={panel} />}
      <Pointer ref={pointer} />
      <Panel
        ref={panel}
        {...{ bar, tour, step, session, proof, busy, stalled, away, tookOver }}
        onMain={main}
        onBack={back}
        onReturn={() => goTo(step.at)}
        onAuto={(on) => {
          setTookOver(false);
          updateTour({ auto: on });
        }}
        onSpeed={() => updateTour({ speed: speed === 1 ? 2 : 1 })}
        onClose={close}
      />
    </>
  );
}

const hasProof = (id: Step['id']) => getTour()?.proofs.some((p) => p.step === id) ?? false;

/** A step that is left while it waits for something is not an error. */
async function ignoreAbort(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
  }
}

/** Anybody who clicks or types in the app while it plays wants to drive. */
function useTakeOver(
  auto: boolean,
  panel: React.RefObject<HTMLElement | null>,
  onTakeOver: () => void,
) {
  const latest = useRef(onTakeOver);
  useEffect(() => {
    latest.current = onTakeOver;
  });
  useEffect(() => {
    if (!auto) return;
    const notice = (event: Event) => {
      // What the tour presses itself is not trusted by the browser, and that is the difference.
      if (!event.isTrusted || panel.current?.contains(event.target as Node)) return;
      if (event instanceof KeyboardEvent) {
        const quiet = ['Shift', 'Control', 'Alt', 'Meta', 'ArrowRight', 'ArrowLeft'];
        if (quiet.includes(event.key)) return;
      }
      latest.current();
    };
    window.addEventListener('pointerdown', notice, true);
    window.addEventListener('keydown', notice, true);
    return () => {
      window.removeEventListener('pointerdown', notice, true);
      window.removeEventListener('keydown', notice, true);
    };
  }, [auto, panel]);
}

/** Parts of the app that have their own use for the arrow keys. */
const USES_ARROWS =
  'input, textarea, select, [contenteditable], [role="tablist"], [role="radiogroup"], ' +
  '[role="slider"], [role="menu"], [role="listbox"], [role="application"], canvas, svg';

function useArrowKeys(
  panel: React.RefObject<HTMLElement | null>,
  actions: { main: () => void; back: () => void },
) {
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as Element | null;
      if (!panel.current?.contains(target) && target?.closest?.(USES_ARROWS)) return;
      if (e.key === 'ArrowRight') latest.current.main();
      else latest.current.back();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [panel]);
}

/** Tells the stylesheet how much room the panel takes, and keeps dialogs open under it. */
function useRoomForPanel(panel: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const { body } = document;
    const measure = () => body.style.setProperty('--tour-panel', `${element.offsetHeight}px`);
    measure();
    body.dataset.touring = '';
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // A click outside closes a dialog. The panel is outside, and still talks about the dialog.
    const stay = (e: Event) => e.stopPropagation();
    element.addEventListener('pointerdown', stay);
    return () => {
      observer.disconnect();
      element.removeEventListener('pointerdown', stay);
      delete body.dataset.touring;
      body.style.removeProperty('--tour-panel');
    };
  }, [panel]);
}
