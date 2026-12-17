import { Link } from 'react-router';
import { Field, Input, Switch } from '@/components/ui';
import { useIntegrations, useIsLive, useServerMeta } from '@/data/hooks';
import { xaiState } from '../integrations/details';
import { Section } from '../Section';

export interface ExplanationsProps {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  model: string;
  onModelChange: (model: string) => void;
  /** Nothing is saved for this organisation, so the model the API names is the server's own. */
  usesDefault: boolean;
  disabled: boolean;
}

/** Whether a language model may write the text next to a decision. */
export function Explanations({
  enabled,
  onEnabledChange,
  model,
  onModelChange,
  usesDefault,
  disabled,
}: ExplanationsProps) {
  const live = useIsLive();
  const { data: meta } = useServerMeta();
  const xai = useIntegrations().data?.find((i) => i.provider === 'xai');
  const serverModel = live && usesDefault && xai ? xaiState(xai.details).model : null;

  return (
    <Section
      title="Written explanations"
      description="Fixed rules explain every decision from its evidence. A language model can write that text instead. It can never change the decision."
    >
      <div className="max-w-md space-y-5">
        <Switch
          trailing
          checked={enabled}
          disabled={disabled}
          onCheckedChange={onEnabledChange}
          label="Let Grok write the explanation"
          description={
            !live
              ? 'Saved, but the sample never asks a model.'
              : meta?.features.grokConfigured === false
                ? 'Without effect for now, because this server has no key for xAI.'
                : 'Sends the recorded results to xAI. Source code, logs and the description of the pull request are never sent.'
          }
        />
        {enabled && (
          <Field
            label="Model"
            optional
            hint={
              <>
                Leave this empty to use the model of the server{serverModel && `, ${serverModel}`}.
                {live && (
                  <>
                    {' '}
                    If xAI does not know the one you enter, fixed rules go on writing and{' '}
                    <Link
                      to="?tab=integrations"
                      className="text-accent-fg underline-offset-4 hover:underline"
                    >
                      Integrations
                    </Link>{' '}
                    shows the reason.
                  </>
                )}
              </>
            }
          >
            <Input
              value={model}
              onChange={(e) => onModelChange(e.target.value)}
              maxLength={80}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Field>
        )}
      </div>
    </Section>
  );
}
