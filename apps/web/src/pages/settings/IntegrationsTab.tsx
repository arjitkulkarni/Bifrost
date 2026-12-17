import { useIsLive } from '@/data/hooks';
import { LiveIntegrations } from './integrations/LiveIntegrations';
import { SampleIntegrations } from './integrations/SampleIntegrations';

export function IntegrationsTab() {
  return useIsLive() ? <LiveIntegrations /> : <SampleIntegrations />;
}
