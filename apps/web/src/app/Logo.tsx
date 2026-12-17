/**
 * The Bifröst mark: an arc bridging two points. The near point is open (a change under review),
 * the far one is solid (production). Strokes use currentColor; only the far point carries accent.
 */
export function LogoMark({ className = 'size-6', title }: { className?: string; title?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={`shrink-0 ${className}`}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <path
        d="M5.4 14.2C8 8.6 10 7 12 7s4.6 1.8 7.4 8"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="4.2" cy="16.4" r="2.5" stroke="currentColor" strokeWidth="2" />
      <circle cx="19.8" cy="16.4" r="3.4" className="fill-accent" />
    </svg>
  );
}

/** Mark plus wordmark. */
export function Logo({ className = '' }: { className?: string }) {
  return (
    <span className={`flex items-center gap-2 text-ink ${className}`}>
      <LogoMark />
      <span className="text-[1.0625rem] leading-none font-semibold tracking-[-0.02em]">
        Bifröst
      </span>
    </span>
  );
}
