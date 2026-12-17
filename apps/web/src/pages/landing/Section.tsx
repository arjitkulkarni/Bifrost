import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { buttonClass } from '@/components/ui/buttonClass';
import {
  getSection,
  loadSection,
  subscribeSections,
  type PartId,
  type SectionId,
} from './sections';

interface SectionProps {
  id: SectionId;
  title: string;
  intro: ReactNode;
  /** Roughly the height of the body, so that little moves when it arrives. */
  reserve: string;
  className?: string;
}

/** The part's code, fetched when its place on the page comes into view, or earlier if idle. */
function usePart(id: PartId) {
  const place = useRef<HTMLDivElement>(null);
  const Body = useSyncExternalStore(subscribeSections, () => getSection(id));

  useEffect(() => {
    if (Body || !place.current) return;
    // Without a margin: it would pull the first section into the first download of every visit.
    const near = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void loadSection(id);
    });
    near.observe(place.current);
    return () => near.disconnect();
  }, [Body, id]);

  return [place, Body] as const;
}

/** Heading and introduction at once, interactive body when its code has loaded. */
export function Section({ id, title, intro, reserve, className = '' }: SectionProps) {
  const [place, Body] = usePart(id);

  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={`scroll-mt-14 overflow-x-clip border-b border-line ${className}`}
    >
      <div className="mx-auto max-w-[78rem] px-4 pt-16 pb-16 sm:px-6 lg:px-8 lg:pt-24 lg:pb-28">
        <header className="grid gap-x-12 gap-y-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-end">
          <h2
            id={`${id}-title`}
            tabIndex={-1}
            className="display-title max-w-[38rem] text-[2rem] outline-none sm:text-[2.5rem] lg:text-[2.875rem]"
          >
            {title}
          </h2>
          <div className="max-w-[34rem] text-[0.9375rem] leading-relaxed text-ink-3 lg:pb-1.5 lg:text-base lg:leading-relaxed">
            {intro}
          </div>
        </header>
        <div ref={place} className={`mt-10 lg:mt-14 ${Body ? '' : reserve}`}>
          {Body === 'failed' ? <Failed id={id} /> : Body && <Body />}
        </div>
      </div>
    </section>
  );
}

/** A part below the last section. It brings its own heading, so there is nothing to show before. */
export function Late({ id, reserve }: { id: PartId; reserve: string }) {
  const [place, Body] = usePart(id);
  if (Body && Body !== 'failed') return <Body />;
  return (
    <div ref={place} className={`mx-auto max-w-[78rem] px-4 sm:px-6 lg:px-8 ${reserve}`}>
      {Body === 'failed' && <Failed id={id} />}
    </div>
  );
}

function Failed({ id }: { id: PartId }) {
  return (
    <div className="border-t border-line pt-6 text-sm text-ink-3">
      <p>This part did not load. Check your connection and try again.</p>
      <button
        type="button"
        onClick={() => void loadSection(id)}
        className={`mt-3 ${buttonClass('secondary', 'sm')}`}
      >
        Try again
      </button>
    </div>
  );
}
