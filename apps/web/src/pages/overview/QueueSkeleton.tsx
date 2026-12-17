import { Skeleton } from '@/components/ui';

/** The shape of both faces of the overview: a list on the left, the crossing on the right. */
export const QueueSkeleton = () => (
  <div
    role="status"
    aria-busy
    className="grid gap-x-8 gap-y-6 lg:grid-cols-[25rem_minmax(0,1fr)] xl:grid-cols-[28rem_minmax(0,1fr)]"
  >
    <span className="sr-only">Loading the overview</span>
    <div className="divide-y divide-line rounded-xl border border-line bg-surface">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="p-5">
          <Skeleton lines={2} />
        </div>
      ))}
    </div>
  </div>
);
