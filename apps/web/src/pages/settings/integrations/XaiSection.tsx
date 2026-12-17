import { Link } from 'react-router';
import type { IntegrationDTO } from '@bifrost/shared';
import { formatDateTime, formatRelativeTime, pluralize } from '@/lib/format';
import { FactRow } from '../Section';
import { ConnectionBadge, Notes } from './Connection';
import { connectionState, xaiState } from './details';
import { ServiceSection } from './services';

/** The key belongs to the server, so there is nothing to enter here, only what comes of it. */
export function XaiSection({ integration }: { integration: IntegrationDTO }) {
  const { model, enabled, dailyLimit, last } = xaiState(integration.details);
  const hasKey = integration.status !== 'not_connected';
  return (
    <ServiceSection provider="xai" status={<ConnectionBadge integration={integration} />}>
      <div className="space-y-5">
        <Notes notes={connectionState(integration.details).notes} />
        <dl className="max-w-2xl">
          <FactRow name="Key">Can only be set on the server, by whoever runs it.</FactRow>
          <FactRow name="In this organisation">
            {enabled ? 'Allowed' : 'Switched off'},{' '}
            <Link
              to="?tab=organisation"
              className="text-accent-fg underline-offset-4 hover:underline"
            >
              see the organisation settings
            </Link>
          </FactRow>
          {model && (
            <FactRow name="Model">
              {model}
              {!hasKey && <span className="text-ink-muted">, once the server has a key</span>}
            </FactRow>
          )}
          {dailyLimit !== null && (
            <FactRow name="Limit">
              {dailyLimit === 0
                ? '0 explanations, which switches the model off on this server'
                : `${pluralize(dailyLimit, 'explanation')} in 24 hours. After that, fixed rules write them.`}
            </FactRow>
          )}
          <FactRow name="Last explanation">
            {last ? (
              <>
                {last.byModel
                  ? `Written by ${last.model ?? 'the model'}`
                  : 'Built from the evidence by fixed rules'}
                , <span title={formatDateTime(last.at)}>{formatRelativeTime(last.at)}</span>.
                {last.error && <span className="mt-1 block text-ink-muted">{last.error}</span>}
              </>
            ) : (
              'None yet. One is written for every decision.'
            )}
          </FactRow>
        </dl>
      </div>
    </ServiceSection>
  );
}
