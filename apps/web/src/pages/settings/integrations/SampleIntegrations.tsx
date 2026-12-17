import { useAuth } from '@/app/auth';
import { OwnWorkspaceButtons } from '../OwnWorkspaceButtons';
import { SourceNote } from '../SourceNote';
import { ServiceSection } from './services';

/** Who connects each service in a real organisation, and where. */
export function SampleIntegrations() {
  const { me } = useAuth();
  return (
    <>
      <SourceNote kind="sample" className="mb-5">
        workspace, so nothing is connected here. Its pull requests are made up, and no token would
        have anything to read.
      </SourceNote>
      <div className="mb-7 flex flex-wrap items-center gap-x-4 gap-y-3">
        <p className="max-w-[60ch] text-sm leading-6 text-ink-4">
          {me
            ? 'Your own organisation has this page with the real connections.'
            : 'With an account you get an organisation of your own, where this page connects them.'}
        </p>
        <div className="flex flex-wrap gap-2">
          <OwnWorkspaceButtons />
        </div>
      </div>
      <ServiceSection provider="github">
        <How>
          An admin adds an access token here. It can be limited to single repositories, is stored
          encrypted, and can be replaced or deleted at any time.
        </How>
      </ServiceSection>
      <ServiceSection provider="vercel">
        <How>
          An admin adds an access token here and says which Vercel project each repository is
          deployed to.
        </How>
      </ServiceSection>
      <ServiceSection provider="xai">
        <How>
          Whoever runs the server sets its key there. Without one, fixed rules write every
          explanation, as they do in this sample.
        </How>
      </ServiceSection>
    </>
  );
}

const How = ({ children }: { children: string }) => (
  <p className="max-w-2xl text-sm leading-6 text-ink-3">{children}</p>
);
