import {
  CircleCheck,
  CircleDashed,
  CircleX,
  ScanLine,
  Unlink,
  type LucideIcon,
} from 'lucide-react';
import type { EntryState } from './chain';

/** Word, icon and text colour of each state, shared by the blocks, the log and the inspector. */
export const ENTRY_LOOK: Record<EntryState, { label: string; icon: LucideIcon; text: string }> = {
  unchecked: { label: 'Not checked', icon: CircleDashed, text: 'text-ink-muted' },
  checking: { label: 'Checking', icon: ScanLine, text: 'text-accent-fg' },
  matches: { label: 'Matches', icon: CircleCheck, text: 'text-success-fg' },
  broken: { label: 'Does not match', icon: CircleX, text: 'text-danger-fg' },
  unproven: { label: 'Unproven', icon: Unlink, text: 'text-ink-muted' },
};
