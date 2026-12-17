import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Code, ConfirmDialog } from '@/components/ui';
import { useResetWorkspace } from '@/data/hooks';
import { STORAGE_KEY } from '@/data/store';
import { formatBytes, formatDateTime, pluralize } from '@/lib/format';
import { FactRow, Section } from './Section';
import { SourceNote } from './SourceNote';
import { useStoredChanges, type StoredChanges } from './useStoredChanges';

const COLLECTION_NAMES: Record<string, string> = {
  organization: 'organisation settings',
  projects: 'projects',
  repositories: 'repositories',
  components: 'components',
  graphs: 'dependency graphs',
  releases: 'releases',
  members: 'members',
  webhooks: 'webhooks',
  apiKeys: 'API keys',
  audit: 'audit log',
  tampered: 'altered audit entry',
};

const list = new Intl.ListFormat('en-GB', { type: 'conjunction' });

function describeChanges({ collections, pulls }: StoredChanges) {
  const names = collections.map((name) => COLLECTION_NAMES[name] ?? name);
  if (pulls) names.unshift(pluralize(pulls, 'pull request'));
  const text = list.format(names) || 'nothing yet';
  return text[0]!.toUpperCase() + text.slice(1);
}

export function SampleDataTab() {
  const stored = useStoredChanges();
  const reset = useResetWorkspace();

  return (
    <>
      <SourceNote kind="sample" className="mb-7">
        data fills this workspace. The company, the people and the pull requests are made up. The
        risk scores and decisions are calculated from them, by the same rules as in a real
        organisation.
      </SourceNote>

      <Section
        title="Your changes"
        description="Only what you change is written down, and only in this browser. Nothing is sent anywhere."
      >
        <dl aria-live="polite">
          <FactRow name="Changed so far">{describeChanges(stored)}</FactRow>
          <FactRow name="Space used">
            <span className="nums">{stored.bytes ? formatBytes(stored.bytes) : 'None'}</span>
          </FactRow>
          <FactRow name="Kept in">
            Local storage, under <Code>{STORAGE_KEY}</Code>
          </FactRow>
          {stored.anchor && (
            <FactRow name="Sample data built">{formatDateTime(stored.anchor)}</FactRow>
          )}
        </dl>
      </Section>

      <Section
        title="Start again"
        description="Puts every screen back to the original sample data, with dates counted from today."
      >
        <ConfirmDialog
          trigger={<Button icon={<RotateCcw aria-hidden />}>Reset sample workspace</Button>}
          title="Reset the sample workspace?"
          description="Your reviews, releases, webhooks, keys, members and settings of the sample in this browser are dropped. This cannot be undone. Your account and its organisations are not touched."
          confirmLabel="Reset workspace"
          cancelLabel="Keep my changes"
          onConfirm={async () => {
            await reset.mutateAsync();
            toast.success('Sample workspace reset');
          }}
        />
      </Section>
    </>
  );
}
