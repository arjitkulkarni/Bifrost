import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/cn';
import { useParamState } from './useParamState';

export interface TabItem<V extends string = string> {
  value: V;
  label: ReactNode;
  /** Shown after the label in quieter type. */
  count?: number;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps<V extends string = string> {
  /** Names the tab list for screen readers, e.g. "Pull request sections". */
  label: string;
  items: ReadonlyArray<TabItem<V>>;
  /** Keep the active tab in this URL search parameter, so it survives reload and sharing. */
  param?: string;
  /** Controlled value. Ignored when `param` is set. */
  value?: V;
  /** Tab shown first. Defaults to the first enabled item. */
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  className?: string;
  /** The active tab's content, usually as a function of the active value. */
  children: ReactNode | ((active: V) => ReactNode);
  panelClassName?: string;
}

/**
 * Tabs following the WAI-ARIA pattern: arrow keys, Home and End move and activate. Only the
 * active panel is rendered, so a heavy tab (a graph, a scene) costs nothing until it is opened.
 */
export function Tabs<V extends string>({
  label,
  items,
  param,
  value,
  defaultValue,
  onValueChange,
  className,
  children,
  panelClassName,
}: TabsProps<V>) {
  const id = useId();
  const fallback = defaultValue ?? items.find((item) => !item.disabled)?.value ?? items[0]!.value;
  const allowed = items.filter((item) => !item.disabled).map((item) => item.value);
  const [urlValue, setUrlValue] = useParamState(param ?? null, allowed, fallback);
  const [localValue, setLocalValue] = useState<V>(fallback);
  const active = param ? urlValue : (value ?? localValue);

  const listRef = useRef<HTMLDivElement>(null);
  const underline = useUnderline(listRef, active);

  const select = (next: V) => {
    if (next === active) return;
    if (param) setUrlValue(next);
    else setLocalValue(next);
    onValueChange?.(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const index = allowed.indexOf(active);
    const moves: Record<string, number> = {
      ArrowRight: (index + 1) % allowed.length,
      ArrowLeft: (index - 1 + allowed.length) % allowed.length,
      Home: 0,
      End: allowed.length - 1,
    };
    const next = allowed[moves[e.key] ?? -1];
    if (next === undefined) return;
    e.preventDefault();
    select(next);
    listRef.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next)}"]`)?.focus();
  };

  return (
    <div className={className}>
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="relative flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]"
      >
        {items.map((item) => {
          const selected = item.value === active;
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              id={`${id}-tab-${item.value}`}
              data-value={item.value}
              aria-selected={selected}
              aria-controls={selected ? `${id}-panel` : undefined}
              tabIndex={selected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => select(item.value)}
              className={cn(
                'inline-flex h-10 shrink-0 items-center gap-2 px-3 text-sm font-medium whitespace-nowrap transition-colors duration-150',
                '-outline-offset-2 disabled:opacity-45 [&_svg]:size-4',
                selected ? 'text-ink' : 'text-ink-muted hover:text-ink',
              )}
            >
              {item.icon}
              {item.label}
              {item.count !== undefined && (
                <span
                  className={cn('nums text-xs', selected ? 'text-accent-fg' : 'text-ink-muted')}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 h-0.5 bg-accent transition-[translate,width] duration-200 ease-out-soft"
          style={underline}
        />
      </div>
      <div
        key={active}
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-tab-${active}`}
        tabIndex={0}
        className={cn('animate-fade-in pt-5 outline-offset-4', panelClassName)}
      >
        {typeof children === 'function' ? children(active) : children}
      </div>
    </div>
  );
}

/** Position of the sliding underline, re-measured when fonts load or the list is resized. */
function useUnderline(listRef: React.RefObject<HTMLDivElement | null>, active: string) {
  const [style, setStyle] = useState({ translate: '0px', width: 0 });
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const tab = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab) setStyle({ translate: `${tab.offsetLeft}px`, width: tab.offsetWidth });
    };
    measure();
    const tab = list.querySelector<HTMLElement>('[aria-selected="true"]');
    // Keep the active tab in view when the list scrolls sideways on a phone. Not scrollIntoView:
    // that also scrolls the page, which then opens half way down when the tabs are below the fold.
    if (tab) {
      const end = tab.offsetLeft + tab.offsetWidth;
      if (tab.offsetLeft < list.scrollLeft) list.scrollLeft = tab.offsetLeft;
      else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = end - list.clientWidth;
    }
    const observer = new ResizeObserver(measure);
    for (const child of list.children) observer.observe(child);
    return () => observer.disconnect();
  }, [listRef, active]);
  return style;
}
