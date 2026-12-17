import { PageHeader, Tabs } from '@/components/ui';
import { useWorkspaceView } from '@/data/hooks';
import { AccountTab } from './AccountTab';
import { IntegrationsTab } from './IntegrationsTab';
import { MembersTab } from './members/MembersTab';
import { OrganisationTab } from './organisation/OrganisationTab';
import { SampleDataTab } from './SampleDataTab';
import { SystemTab } from './system/SystemTab';

const TABS = [
  { value: 'account', label: 'Account' },
  { value: 'organisation', label: 'Organisation' },
  { value: 'members', label: 'Members and roles' },
  { value: 'integrations', label: 'Integrations' },
  { value: 'system', label: 'System' },
  { value: 'sample', label: 'Sample data' },
] as const;

type Tab = (typeof TABS)[number]['value'];

/** A real organisation has no sample data to look after. */
const LIVE_TABS = TABS.filter(({ value }) => value !== 'sample');

const PANELS: Record<Tab, React.ComponentType> = {
  account: AccountTab,
  organisation: OrganisationTab,
  members: MembersTab,
  integrations: IntegrationsTab,
  system: SystemTab,
  sample: SampleDataTab,
};

export default function SettingsPage() {
  const view = useWorkspaceView();
  const live = view.kind === 'live';
  return (
    <>
      <PageHeader
        title="Settings"
        description={
          live
            ? `Your account, ${view.organizationName} with its members and connections, and the state of the server.`
            : 'Account and System are about you and the running server. The other tabs belong to the sample workspace in this browser.'
        }
      />
      <Tabs<Tab> label="Settings" param="tab" items={live ? LIVE_TABS : TABS}>
        {(tab) => {
          const Panel = PANELS[tab];
          return <Panel />;
        }}
      </Tabs>
    </>
  );
}
