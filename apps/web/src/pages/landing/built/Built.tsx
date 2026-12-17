import { useNavigate, useSearchParams } from 'react-router';
import { Glyph } from '@/components/ui/Glyph';
import { MarkIcon, type Mark } from '../icons';
import {
  ALL_ITEMS,
  INVENTORY,
  LIMITS,
  STATES,
  countOf,
  type BuildState,
  type Item,
} from './inventory';

const ORDER: BuildState[] = ['works', 'untried', 'missing'];
/** The marks of a report, and bars that differ in shape as well as in colour. */
const LOOK: Record<BuildState, { mark: Mark; text: string; bar: string }> = {
  works: { mark: 'passed', text: 'text-success-fg', bar: 'bg-success-strong' },
  untried: {
    mark: 'warning',
    text: 'text-warning-fg',
    bar: 'border-[1.5px] border-warning-fg bg-warning-tint',
  },
  missing: {
    mark: 'unknown',
    text: 'text-ink-3',
    bar: 'border border-dashed border-ink-muted',
  },
};

/**
 * The filter lives in the URL, so a filtered list can be shared. The hash is written with it,
 * because without it a shared link would open at the top of the page.
 */
function useFilter(): [BuildState | null, (next: BuildState | null) => void] {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const filter = ORDER.find((state) => state === params.get('status')) ?? null;
  const setFilter = (next: BuildState | null) => {
    const updated = new URLSearchParams(params);
    if (next) updated.set('status', next);
    else updated.delete('status');
    void navigate(
      { search: updated.toString(), hash: '#built' },
      { replace: true, preventScrollReset: true },
    );
  };
  return [filter, setFilter];
}

/** The whole inventory, filterable, and what the product cannot do. */
export default function Built() {
  const [filter, setFilter] = useFilter();
  const groups = INVENTORY.map((group) => ({
    ...group,
    items: group.items.filter((i) => !filter || i.state === filter),
  })).filter((group) => group.items.length > 0);

  return (
    <div>
      <div role="group" aria-label="Filter by status">
        {/* One segment per part, so the proportions are the real ones. */}
        <div aria-hidden className="flex gap-[3px]">
          {ORDER.flatMap((state) =>
            ALL_ITEMS.filter((i) => i.state === state).map((i) => (
              <span
                key={i.name}
                className={`h-2.5 flex-1 rounded-[2px] transition-opacity duration-200 ${LOOK[state].bar} ${
                  !filter || filter === state ? '' : 'opacity-25'
                }`}
              />
            )),
          )}
        </div>
        <div className="mt-2 grid gap-x-10 md:grid-cols-3">
          {ORDER.map((state) => (
            <button
              key={state}
              type="button"
              aria-pressed={filter === state}
              onClick={() => setFilter(filter === state ? null : state)}
              className="group flex flex-col border-b-2 border-line py-3 text-left transition-colors duration-150 hover:border-(--ui-control-line-hover) aria-pressed:border-accent"
            >
              <span className="flex items-baseline gap-2.5">
                <span className="nums text-2xl font-semibold tracking-[-0.02em] text-ink">
                  {countOf(state)}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 text-sm font-semibold underline-offset-4 group-hover:underline ${LOOK[state].text}`}
                >
                  <Glyph
                    name={state === 'works' ? 'check' : state === 'untried' ? 'warning' : 'dashed'}
                    className="size-3.5"
                    weight={2.5}
                  />
                  {STATES[state].label}
                </span>
              </span>
              <span className="mt-1 block text-[0.8125rem] leading-5 text-ink-3">
                {STATES[state].meaning}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="mt-6 flex min-h-8 items-center justify-between gap-4">
        <p role="status" className="text-sm text-ink-3">
          {filter
            ? `${STATES[filter].label}: ${countOf(filter)} of ${ALL_ITEMS.length} parts`
            : `All ${ALL_ITEMS.length} parts`}
        </p>
        {filter && (
          <button
            type="button"
            onClick={() => setFilter(null)}
            className="text-sm font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            Show all parts
          </button>
        )}
      </div>

      {groups.map((group) => (
        <section
          key={group.name}
          aria-label={group.name}
          className="grid gap-x-10 gap-y-4 border-t border-line-strong py-7 lg:grid-cols-[13rem_minmax(0,1fr)]"
        >
          <h3 className="text-base leading-snug font-semibold tracking-[-0.01em]">{group.name}</h3>
          <ul className="grid gap-x-10 gap-y-6 md:grid-cols-2">
            {group.items.map((i) => (
              <Entry key={i.name} item={i} />
            ))}
          </ul>
        </section>
      ))}

      <section
        aria-label="Limits"
        className="grid gap-x-10 gap-y-5 border-t border-line-strong pt-7 lg:grid-cols-[13rem_minmax(0,1fr)]"
      >
        <h3 className="text-base leading-snug font-semibold tracking-[-0.01em]">
          What to know before you rely on it
        </h3>
        <dl className="grid gap-x-10 gap-y-6 md:grid-cols-2">
          {LIMITS.map((limit) => (
            <div key={limit.name}>
              <dt className="text-sm font-semibold text-ink">{limit.name}</dt>
              <dd className="mt-1 text-sm leading-[1.4rem] text-ink-3">{limit.what}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

/** A finished part needs no word next to its check. The exceptions say what they are. */
function Entry({ item }: { item: Item }) {
  const { mark, text } = LOOK[item.state];
  return (
    <li className="grid animate-fade-in grid-cols-[1.125rem_minmax(0,1fr)] gap-x-2.5">
      <MarkIcon mark={mark} word={STATES[item.state].label} className="mt-[0.2rem]" />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-ink">
          {item.name}
          {item.state !== 'works' && (
            <span aria-hidden className={`ml-2 text-[0.8125rem] font-medium ${text}`}>
              {STATES[item.state].label}
            </span>
          )}
        </p>
        <p className="mt-1 text-sm leading-[1.4rem] text-ink-3">{item.what}</p>
        {item.path && (
          <p className="mt-1 font-mono text-xs [overflow-wrap:anywhere] text-ink-muted">
            {item.path}
          </p>
        )}
      </div>
    </li>
  );
}
