import { KeyRound, Webhook } from 'lucide-react';
import { PageHeader, Tabs } from '@/components/ui';
import { useApiKeys, useWebhooks } from '@/data/hooks';
import { ApiKeysTab } from './ApiKeysTab';
import { WebhooksTab } from './WebhooksTab';

export default function AutomationsPage() {
  const webhooks = useWebhooks();
  const keys = useApiKeys();
  return (
    <>
      <PageHeader
        title="Automations"
        description="Webhooks tell other tools when something happens here. API keys let those tools ask questions and report back."
      />
      <Tabs
        label="Automations"
        param="tab"
        items={[
          {
            value: 'webhooks',
            label: 'Webhooks',
            icon: <Webhook aria-hidden />,
            count: webhooks.data?.length,
          },
          {
            value: 'keys',
            label: 'API keys',
            icon: <KeyRound aria-hidden />,
            count: keys.data?.length,
          },
        ]}
      >
        {(tab) => (tab === 'keys' ? <ApiKeysTab /> : <WebhooksTab />)}
      </Tabs>
    </>
  );
}
