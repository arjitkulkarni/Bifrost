/**
 * The few icons of the first screen. They look like the lucide icons used everywhere else, but
 * lucide brings 2.5 KB of runtime with the first one, which the landing page would download before
 * it shows anything. Always decorative: the words next to a glyph carry the meaning.
 */
const PATHS = {
  arrow: 'M5 12h14M12 5l7 7-7 7',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  dashed: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  stop: 'm15 9-6 6M9 9l6 6M8 2h8l6 6v8l-6 6H8l-6-6V8z',
  warning:
    'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4',
  moon: 'M21 12.5A9 9 0 1 1 11.5 3c.4 0 .6.5.4.8a6 6 0 0 0 8.3 8.3c.3-.2.8 0 .8.4',
};

export type GlyphName = keyof typeof PATHS;

interface GlyphProps {
  name: GlyphName;
  className?: string;
  weight?: number;
}

export function Glyph({ name, className, weight = 2 }: GlyphProps) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      // Eight dashes exactly fill the circle.
      strokeDasharray={name === 'dashed' ? '4.1 3.754' : undefined}
      className={className}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
