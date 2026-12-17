import type { ReactNode } from 'react';

/** The exact record behind something that was just said in plain words. Closed until asked for. */
export function ForDevelopers({
  label,
  open,
  onToggle,
  className = '',
  children,
}: {
  label: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={(e) => onToggle(e.currentTarget.open)}
      className={`group border-y border-line ${className}`}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2.5 py-3 text-sm text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="size-4 shrink-0 fill-none stroke-current stroke-2 transition-transform duration-200 group-open:rotate-90"
        >
          <path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>
          <span className="font-medium text-ink">For developers:</span> {label}
        </span>
      </summary>
      <div className="pt-2 pb-5">{children}</div>
    </details>
  );
}
