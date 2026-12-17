/**
 * Keyboard and screen-reader equivalent of the canvas: one button per node, hidden until it
 * receives focus. A single tab stop with arrow keys inside, so a page with a scene on it does
 * not gain a dozen extra stops.
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import { StatusWord } from './SceneLabels';
import type { SceneNode, ShownStatus } from './types';

export interface NodeListProps {
  label: string;
  nodes: readonly SceneNode[];
  shown: ReadonlyMap<string, ShownStatus>;
  /** The node the picture is currently about. */
  current: string | null;
  onSelect(id: string | null): void;
  onFocusNode(id: string | null): void;
}

const STEP: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

export function NodeList({ label, nodes, shown, current, onSelect, onFocusNode }: NodeListProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const stop = Math.min(active, nodes.length - 1);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && current) {
      e.stopPropagation();
      onSelect(null);
      return;
    }
    const last = nodes.length - 1;
    const step = STEP[e.key];
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? last
          : step
            ? (stop + step + last + 1) % (last + 1)
            : -1;
    if (next < 0) return;
    e.preventDefault();
    setActive(next);
    list.current?.querySelectorAll('button')[next]?.focus();
  };

  return (
    <div
      ref={list}
      data-scene-controls=""
      role="group"
      aria-label={`${label}. Choose a part to see what depends on it. Arrow keys move, Escape clears.`}
      onKeyDown={onKeyDown}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        setOpen(false);
        onFocusNode(null);
      }}
      className={
        open
          ? 'absolute bottom-3 left-3 right-3 z-10 flex max-h-[60%] max-w-xl animate-fade-in flex-wrap gap-1 overflow-y-auto rounded-lg border border-line bg-surface p-2 shadow-pop'
          : 'sr-only'
      }
    >
      {nodes.map((n, i) => {
        const status = shown.get(n.id) ?? 'idle';
        return (
          <button
            key={n.id}
            type="button"
            tabIndex={i === stop ? 0 : -1}
            aria-pressed={n.id === current}
            onFocus={() => {
              setActive(i);
              onFocusNode(n.id);
            }}
            onClick={() => onSelect(n.id)}
            className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs text-ink-2 hover:bg-surface-2 aria-pressed:border-accent aria-pressed:bg-accent-tint"
          >
            {n.label}
            {status !== 'idle' && <StatusWord status={status} />}
          </button>
        );
      })}
    </div>
  );
}
