import { useMemo, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import type { ProjectDTO, RiskPolicy } from '@bifrost/shared';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { Button, DECISION_LOOK, SegmentedControl } from '@/components/ui';
import { useDecisionInputs, useUpdatePolicy } from '@/data/hooks';
import { DEFAULT_POLICY, validatePolicy } from '@/data/policy';
import { GatesEditor } from './GatesEditor';
import { PolicyPreview, previewSentence } from './PolicyPreview';
import { ScoreScale } from './ScoreScale';
import { WeightsEditor } from './WeightsEditor';
import { gateHits, previewPolicy } from './openPulls';

interface PolicyTabProps {
  project: ProjectDTO;
  /** Null while the form shows the saved policy. */
  draft: RiskPolicy | null;
  onDraftChange: (draft: RiskPolicy | null) => void;
}

const samePolicy = (a: RiskPolicy, b: RiskPolicy) =>
  JSON.stringify({ ...a, version: '' }) === JSON.stringify({ ...b, version: '' });

const APPROVAL_COUNTS = ['0', '1', '2', '3', '4', '5'].map((value) => ({ value, label: value }));
const NO_PULLS: never[] = [];

export function PolicyTab({ project, draft, onDraftChange }: PolicyTabProps) {
  const saved = project.policy;
  const policy = draft ?? saved;
  const pulls = useDecisionInputs(project.id).data ?? NO_PULLS;
  const update = useUpdatePolicy();
  const isAdmin = useIsAdmin();
  const disabled = !isAdmin || update.isPending;

  const problems = validatePolicy(policy);
  // Nothing can be calculated under a policy that could not be saved, so the saved one stands in.
  const usable = problems.length === 0 ? policy : saved;
  const previews = useMemo(() => previewPolicy(pulls, saved, usable), [pulls, saved, usable]);
  const hits = useMemo(() => gateHits(pulls, usable), [pulls, usable]);

  const edit = (patch: Partial<RiskPolicy>) => {
    const next = { ...policy, ...patch };
    onDraftChange(samePolicy(next, saved) ? null : next);
  };
  const restoreDefaults = () => edit({ ...DEFAULT_POLICY, version: saved.version });

  const save = () =>
    update.mutate(
      { projectId: project.id, policy },
      {
        onSuccess: ({ project: next, changed }) => {
          onDraftChange(null);
          toast.success(`Saved as ${next.policy.version}`, {
            description:
              changed.length === 0
                ? 'No open pull request changed decision.'
                : changed.map((c) => `#${c.number} is now ${DECISION_LOOK[c.to].label}.`).join(' '),
          });
        },
        onError: (error) => toast.error('The policy was not saved', { description: error.message }),
      },
    );

  return (
    <>
      {!isAdmin && <RoleNote what="Changing the risk policy" className="mb-5" />}
      <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-12">
          <Section
            title="What the score is made of"
            description="Each factor is scored from 0 to 100. Its weight decides how much of that reaches the total."
            action={
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw aria-hidden />}
                disabled={disabled || samePolicy(policy, DEFAULT_POLICY)}
                onClick={restoreDefaults}
              >
                Use the default policy
              </Button>
            }
          >
            <WeightsEditor
              weights={policy.weights}
              disabled={disabled}
              onChange={(weights) => edit({ weights })}
            />
          </Section>
          <Section
            title="What a score means"
            description="The upper scale names a score. The lower one acts on it. The dots are this project's open pull requests."
          >
            <ScoreScale limits={policy} pulls={previews} disabled={disabled} onChange={edit} />
          </Section>
          <Section
            title="Gates"
            description="A closed gate means Blocked, whatever the score. Switching a gate off turns its failures into warnings."
          >
            <GatesEditor
              gates={policy.gates}
              hits={hits}
              disabled={disabled}
              onChange={(gates) => edit({ gates })}
            />
          </Section>
          <Section
            title="Approvals needed to release"
            description="Counted per commit, one per reviewer. Blocked and Incomplete always need an override by an admin or owner."
          >
            <div className="flex flex-wrap gap-x-12 gap-y-5">
              {(['READY', 'READY_WITH_WARNINGS'] as const).map((decision) => (
                <div key={decision}>
                  <p aria-hidden className="mb-1.5 text-sm font-medium text-ink-2">
                    {DECISION_LOOK[decision].label}
                  </p>
                  <SegmentedControl
                    label={`Approvals needed when ${DECISION_LOOK[decision].label}`}
                    options={APPROVAL_COUNTS.map((o) => ({ ...o, disabled }))}
                    value={String(policy.approvalsRequired[decision])}
                    onValueChange={(count) =>
                      edit({
                        approvalsRequired: {
                          ...policy.approvalsRequired,
                          [decision]: Number(count),
                        },
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </Section>
        </div>
        <div className="min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto">
          <PolicyPreview previews={previews} dirty={draft !== null} />
          <p className="mt-3 text-[0.8125rem] leading-5 text-ink-muted">
            Current version <span className="font-mono text-xs">{saved.version}</span>. Merged and
            closed pull requests keep the policy they were decided under.
          </p>
        </div>
      </div>
      {draft && (
        <div className="sticky bottom-4 z-20 mt-8 flex animate-pop-in flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-surface px-4 py-3 shadow-pop">
          <p className="min-w-0 flex-1 basis-60 text-sm text-ink-3">
            {problems[0] ?? previewSentence(previews)}
          </p>
          <Button variant="ghost" disabled={update.isPending} onClick={() => onDraftChange(null)}>
            Discard changes
          </Button>
          <Button
            variant="primary"
            loading={update.isPending}
            disabled={problems.length > 0 || !isAdmin}
            onClick={save}
          >
            Save policy
          </Button>
        </div>
      )}
    </>
  );
}

interface SectionProps {
  title: string;
  description: string;
  action?: ReactNode;
  children: ReactNode;
}

const Section = ({ title, description, action, children }: SectionProps) => (
  <section>
    <div className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1 basis-72">
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="mt-1 max-w-[62ch] text-sm text-ink-muted">{description}</p>
      </div>
      {action}
    </div>
    {children}
  </section>
);
