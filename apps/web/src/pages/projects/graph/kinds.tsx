import {
  ArrowRightLeft,
  Database,
  FileCode2,
  FlaskConical,
  KeyRound,
  Plug,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { KIND_WORD, type PartKind } from './parts';

const ICONS: Record<PartKind, LucideIcon> = {
  module: FileCode2,
  endpoint: Plug,
  collection: Database,
  migration: ArrowRightLeft,
  envVar: KeyRound,
  testSuite: FlaskConical,
};

export function KindIcon({ kind, className }: { kind: PartKind; className?: string }) {
  const Icon = ICONS[kind];
  return <Icon aria-hidden className={cn('size-3.5 shrink-0 text-ink-muted', className)} />;
}

/** Kind as an icon with its word for screen readers, for dense lists. */
export const KindMark = ({ kind }: { kind: PartKind }) => (
  <span title={KIND_WORD[kind].one}>
    <KindIcon kind={kind} />
    <span className="sr-only">{KIND_WORD[kind].one}: </span>
  </span>
);
