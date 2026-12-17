import { useState, type CSSProperties } from 'react';
import { PARTS, type Part, type PartId } from './parts';
import './architecture.css';

/**
 * The repository as blocks on a floor. Picking one lifts it and marks what it leans on. The
 * picture repeats the list beside it, so assistive technology gets the list and skips the rest.
 */
export function Architecture() {
  const [picked, setPicked] = useState<PartId>('api');
  const part = PARTS.find((p) => p.id === picked)!;
  const used = new Set(part.uses.map((u) => u.id));
  const usedBy = PARTS.filter((p) => p.uses.some((u) => u.id === picked));

  return (
    <div className="mt-20 grid gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,27rem)] lg:items-start">
      <div className="min-w-0">
        <h3 className="display-title text-2xl lg:text-[1.75rem]">What it is made of</h3>
        <p className="mt-2 max-w-[34rem] text-[0.9375rem] leading-relaxed text-ink-3">
          One repository with four packages and one database. Pick a block to see what it does and
          what it leans on.
        </p>
        <div aria-hidden className="ar-view">
          <div className="ar-world">
            <i className="ar-link ar-link-web" data-on={picked === 'web' || undefined} />
            <i className="ar-link ar-link-engine" data-on={picked === 'api' || undefined} />
            <i className="ar-link ar-link-mongo" data-on={picked === 'api' || undefined} />
            <i className="ar-link ar-link-mongo-low" data-on={picked === 'api' || undefined} />
            {PARTS.map((p) => (
              <Block
                key={p.id}
                part={p}
                state={p.id === picked ? 'picked' : used.has(p.id) ? 'used' : undefined}
                onPick={() => setPicked(p.id)}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="lg:pt-2">
        <div role="group" aria-label="Parts of the repository" className="flex flex-wrap gap-1.5">
          {['web', 'api', 'engine', 'shared', 'mongo'].map((id) => {
            const p = PARTS.find((x) => x.id === id)!;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={picked === id}
                onClick={() => setPicked(p.id)}
                className="h-8 rounded-md border border-(--ui-control-line) px-2.5 font-mono text-xs text-ink-3 transition-colors duration-150 hover:border-(--ui-control-line-hover) hover:text-ink aria-pressed:border-accent aria-pressed:bg-accent-tint aria-pressed:text-accent-fg"
              >
                {p.name}
              </button>
            );
          })}
        </div>
        <div aria-live="polite" className="mt-5 lg:min-h-[23rem]">
          <p className="text-lg font-semibold tracking-[-0.01em] text-ink">{part.role}</p>
          <p className="mt-2 text-[0.9375rem] leading-relaxed text-ink-3">{part.what}</p>
          <dl className="mt-4 border-t border-line text-sm">
            <Fact name="Built with">{part.stack.join(', ')}</Fact>
            {part.uses.map((u) => (
              <Fact key={u.id} name={`Uses ${PARTS.find((p) => p.id === u.id)!.name}`}>
                {u.how}
              </Fact>
            ))}
            {usedBy.length > 0 && (
              <Fact name="Used by">{usedBy.map((p) => p.name).join(', ')}</Fact>
            )}
          </dl>
        </div>
      </div>
    </div>
  );
}

function Fact({ name, children }: { name: string; children: string }) {
  return (
    <div className="grid grid-cols-[10.5rem_minmax(0,1fr)] gap-4 border-b border-line py-2">
      <dt className="text-ink-muted">{name}</dt>
      <dd className="text-ink-2">{children}</dd>
    </div>
  );
}

function Block({
  part,
  state,
  onPick,
}: {
  part: Part;
  state?: 'picked' | 'used';
  onPick: () => void;
}) {
  const { x, z, w, d, h, y } = part.box;
  const style = { '--x': x, '--z': z, '--w': w, '--d': d, '--h': h, '--y': y } as CSSProperties;
  return (
    <div className="ar-box" data-part={part.id} data-state={state} style={style} onClick={onPick}>
      <i className="ar-front">{part.name}</i>
      <i className="ar-side" />
      <i className="ar-top" />
    </div>
  );
}
