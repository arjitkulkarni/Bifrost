import { ArrowRight, Plus } from 'lucide-react';
import { SectionLink } from '../SectionLink';
import { Architecture } from './Architecture';
import { DESIGN_DECISIONS } from './decisions';
import { HashChain } from './HashChain';

export default function Why() {
  return (
    <div>
      <div
        aria-hidden
        className="hidden grid-cols-[minmax(0,7fr)_minmax(0,5fr)_1.25rem] gap-x-12 pb-2.5 text-[0.8125rem] text-ink-muted md:grid"
      >
        <span>We chose</span>
        <span>It costs</span>
      </div>
      <div className="border-t border-line-strong">
        {DESIGN_DECISIONS.map((d, i) => (
          // A shared name lets the browser keep one open at a time, and find-in-page opens the rest.
          <details
            key={d.id}
            name="design-decision"
            open={i === 0}
            className="group border-b border-line"
          >
            <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_1.25rem] gap-x-4 gap-y-1 py-4 md:grid-cols-[minmax(0,7fr)_minmax(0,5fr)_1.25rem] md:gap-x-12 [&::-webkit-details-marker]:hidden">
              <span className="text-[1.0625rem] leading-snug font-semibold tracking-[-0.01em] text-ink transition-colors duration-150 group-hover:text-accent-fg lg:text-lg lg:leading-snug">
                {d.chose}
              </span>
              <span className="text-sm leading-6 text-ink-3 max-md:col-start-1 max-md:row-start-2">
                {d.cost}
              </span>
              <Plus
                aria-hidden
                className="mt-0.5 size-5 text-ink-muted transition-transform duration-200 ease-out-soft group-open:rotate-45 max-md:row-start-1 max-md:col-start-2"
              />
            </summary>
            <div className="animate-fade-in pb-8 md:grid md:grid-cols-[minmax(0,7fr)_minmax(0,5fr)_1.25rem] md:gap-x-12">
              <div className="max-w-[38rem] space-y-3 text-[0.9375rem] leading-relaxed text-ink-3">
                {d.because.map((p) => (
                  <p key={p}>{p}</p>
                ))}
              </div>
              <div className="mt-4 space-y-2 text-sm md:mt-1">
                <p className="text-ink-muted">
                  In the repository
                  <span className="mt-0.5 block font-mono text-xs [overflow-wrap:anywhere] text-ink-2">
                    {d.path}
                  </span>
                </p>
                {d.link && (
                  <SectionLink
                    to={d.link.to}
                    className="inline-flex items-center gap-1.5 font-medium text-accent-fg underline-offset-4 hover:underline"
                  >
                    {d.link.label}
                    <ArrowRight aria-hidden className="size-4" />
                  </SectionLink>
                )}
              </div>
              {d.demo === 'hash-chain' && (
                <div className="mt-6 md:col-span-3">
                  <HashChain />
                </div>
              )}
            </div>
          </details>
        ))}
      </div>
      <Architecture />
    </div>
  );
}
