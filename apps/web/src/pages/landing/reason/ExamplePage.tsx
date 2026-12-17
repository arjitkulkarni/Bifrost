import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Glyph } from '@/components/ui/Glyph';
import { buttonClass } from '@/components/ui/buttonClass';
import { prefersStill, useSeen } from '../motion';
import type { Commit } from './code';
import { initials, respond, type User } from './people';
import './example.css';

const VERSIONS: Array<[commit: Commit, label: string]> = [
  ['main', 'Before'],
  ['renamed', 'Renamed'],
  ['both', 'Fixed'],
];

/** What UserCard.tsx puts on the page, or the error it dies with. */
function draw(user: User | undefined) {
  if (!user) return {};
  try {
    // The same call as in line 8 of UserCard.tsx, so the same error in the visitor's own browser.
    return { card: { ...user, initials: initials(user.name!) } };
  } catch (error) {
    return { crash: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}

/**
 * The example web app, cut down to its list and its card. It plays by itself once: the answer of
 * the chosen commit arrives, and somebody opens the first person. Whoever touches it takes over.
 */
export function ExamplePage({
  commit,
  onCommit,
}: {
  commit: Commit;
  onCommit: (commit: Commit) => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  const seen = useSeen(place);
  const [take, setTake] = useState(0);

  return (
    <div ref={place}>
      {/* A new key is a new visit: the page loads again and the scene starts from its beginning. */}
      <Visit key={`${commit}:${take}`} commit={commit} playing={seen} />
      <div className="mt-3 flex items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Version of the records system behind this page"
          className="ex-versions"
        >
          {VERSIONS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={commit === id}
              onClick={() => onCommit(id)}
              className="ex-version"
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setTake(take + 1)}
          className={buttonClass('ghost', 'sm')}
        >
          Replay
        </button>
      </div>
    </div>
  );
}

/** What the scene has got to. `rest` is where it ends, and where a visitor's own clicks count. */
type Beat = 'before' | 'answer' | 'reach' | 'press' | 'rest';
const SCRIPT: Array<[after: number, beat: Beat]> = [
  [900, 'answer'],
  [2100, 'reach'],
  [3000, 'press'],
  [3250, 'rest'],
];

function Visit({ commit, playing }: { commit: Commit; playing: boolean }) {
  const [beat, setBeat] = useState<Beat>(() => (prefersStill() ? 'rest' : 'before'));
  const [selected, setSelected] = useState<string | null>(null);
  /** Somebody uses the page, so the scene stops, and what changes is read aloud. */
  const [byHand, setByHand] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const reload = useRef<HTMLButtonElement>(null);

  const broken = commit === 'renamed';
  const users = respond(commit);
  const { card, crash } = draw(users.find((u) => u.id === selected));
  const answered = beat !== 'before';

  useEffect(() => {
    if (!playing || byHand || prefersStill()) return;
    const first = respond(commit)[0]!.id;
    const timers = SCRIPT.map(([after, next]) =>
      window.setTimeout(() => {
        setBeat(next);
        if (next === 'rest') setSelected(first);
      }, after),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [playing, byHand, commit]);

  // The row that had the focus is gone with the page, so the way back gets it.
  useEffect(() => {
    if (crash && byHand) reload.current?.focus({ preventScroll: true });
  }, [crash, byHand]);

  const takeOver = () => {
    setByHand(true);
    setBeat('rest');
  };
  const onPointerMove = (e: PointerEvent) => {
    // Scrolling moves the page under a pointer that stays where it is. That is nobody's intention.
    if (!byHand && e.pointerType === 'mouse' && (e.movementX || e.movementY)) takeOver();
  };

  return (
    <div>
      <div className="ex-window" data-state={crash ? 'crashed' : undefined}>
        <div aria-hidden className="ex-bar">
          <span className="ex-dots">
            <i />
            <i />
            <i />
          </span>
          <span className="ex-address">accounts.acme.example</span>
        </div>

        <div className="ex-page">
          <div
            className="ex-content"
            inert={Boolean(crash)}
            onPointerMove={onPointerMove}
            onPointerDown={takeOver}
            onFocus={takeOver}
          >
            <p className="ex-title ex-piece">People</p>
            <ul ref={list} className="space-y-1.5">
              {users.map((user, i) => {
                const who = user.name ?? user.fullName!;
                return (
                  <li key={user.id} className="ex-piece">
                    <button
                      type="button"
                      aria-label={user.name ?? `Person ${i + 1}, without a name`}
                      onClick={() => setSelected(user.id)}
                      data-pressed={(i === 0 && beat === 'press') || undefined}
                      data-open={(card && selected === user.id) || undefined}
                      className="ex-row"
                    >
                      <Letters
                        text={who}
                        row={i}
                        state={broken === answered ? (broken ? 'falls' : 'waits') : 'stands'}
                      />
                      {broken && answered && (
                        <span
                          aria-hidden
                          className="ex-note"
                          style={{ '--row': i } as CSSProperties}
                        >
                          name missing
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {card ? (
              <div className="ex-card">
                <span aria-hidden className="ex-avatar">
                  {card.initials}
                </span>
                <div className="min-w-0 text-sm leading-5 text-ink-3">
                  <p className="text-base font-semibold text-ink">{card.name}</p>
                  <p>{card.email}</p>
                  <p>{card.plan === 'pro' ? 'Pro plan' : 'Free plan'}</p>
                </div>
              </div>
            ) : (
              <p className="ex-piece mt-4 border-t border-line pt-4 text-sm text-ink-muted">
                Choose a person.
              </p>
            )}
          </div>

          {crash && (
            <div className="ex-crash">
              <span className="ex-crash-mark">
                <Glyph name="close" className="size-5" weight={2.5} />
              </span>
              <p className="text-sm font-semibold text-ink">The whole page is gone</p>
              <p className="text-xs text-ink-muted">All that the browser has to say about it:</p>
              <p className="font-mono text-xs leading-5 [overflow-wrap:anywhere] text-danger-fg">
                {crash}
              </p>
              <button
                ref={reload}
                type="button"
                onClick={() => {
                  takeOver();
                  setSelected(null);
                  // After React has made the list usable again.
                  requestAnimationFrame(() =>
                    list.current?.querySelector('button')?.focus({ preventScroll: true }),
                  );
                }}
                className={`mt-1 ${buttonClass('secondary', 'sm')}`}
              >
                Reload the page
              </button>
            </div>
          )}

          <span aria-hidden className="ex-pointer" data-beat={playing && !byHand ? beat : 'rest'}>
            <svg viewBox="0 0 24 24" width="22" height="22">
              <path d="M5 2.5v17l4.6-4.3 2.9 6.6 2.9-1.3-2.9-6.4h6.3z" />
            </svg>
          </span>
        </div>
      </div>

      <p
        aria-live={byHand ? 'polite' : 'off'}
        className="mt-2.5 min-h-[3.75rem] text-[0.8125rem] leading-5 text-ink-muted"
      >
        {crash
          ? 'One missing name was enough to take the whole page down. A customer sees only an empty window.'
          : broken && !answered
            ? 'The page as people know it. Now “Name” is renamed behind the scenes.'
            : broken
              ? 'The names are gone. The red notes are ours: a customer sees only empty buttons. Click one.'
              : commit === 'main'
                ? 'Every name is there, and every person opens.'
                : 'Nobody touched the website. It finds “Name” again, so every person opens.'}
      </p>
    </div>
  );
}

/** A name, one letter at a time, so that it can fall out of its row and come back. */
function Letters({
  text,
  row,
  state,
}: {
  text: string;
  row: number;
  state: 'stands' | 'falls' | 'waits';
}) {
  return (
    <span aria-hidden className="ex-name" data-state={state}>
      {[...text].map((letter, i) => (
        <span
          key={i}
          // Neighbours turn different ways, always the same ones, so that nothing looks in step.
          style={
            {
              '--i': i + row * 4,
              '--turn': `${((i * 47 + row * 31) % 90) - 45}deg`,
            } as CSSProperties
          }
        >
          {letter}
        </span>
      ))}
    </span>
  );
}
