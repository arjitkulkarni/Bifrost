import { Link } from 'react-router';

/** Heading of a summary, with the way to the page that has all of it. */
export function SectionHead({
  id,
  title,
  to,
  link,
}: {
  id: string;
  title: string;
  to: string;
  link: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line pb-3">
      <h2 id={id} className="text-lg leading-7 font-semibold">
        {title}
      </h2>
      <Link
        to={to}
        className="shrink-0 text-sm font-medium text-accent-fg underline-offset-4 hover:underline"
      >
        {link}
      </Link>
    </div>
  );
}
