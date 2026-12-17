import type { ReactNode } from 'react';
import { GitPullRequest, PenLine, Rocket, type LucideIcon } from 'lucide-react';
import { Section } from '../Section';

type Provider = 'github' | 'vercel' | 'xai';

/** What each service is for. True whether or not it is connected, and in both workspaces. */
const SERVICES: Record<Provider, { name: string; icon: LucideIcon; purpose: string }> = {
  github: {
    name: 'GitHub',
    icon: GitPullRequest,
    purpose:
      'Where changes come from. Bifröst reads both sides of a pull request, starts its checks in GitHub Actions and reports the decision there, as a commit status and one comment that it keeps up to date.',
  },
  vercel: {
    name: 'Vercel',
    icon: Rocket,
    purpose:
      'Where a change is deployed. Bifröst compares the names of the environment variables a change needs with the ones your project has. It never reads their values.',
  },
  xai: {
    name: 'xAI',
    icon: PenLine,
    purpose:
      'Lets Grok write the explanation of a decision from recorded results. It gets no source code, and it cannot change the decision.',
  },
};

export interface ServiceSectionProps {
  provider: Provider;
  status?: ReactNode;
  children: ReactNode;
}

export function ServiceSection({ provider, status, children }: ServiceSectionProps) {
  const { name, icon: Icon, purpose } = SERVICES[provider];
  return (
    <Section
      title={
        <span className="flex items-center gap-2.5 text-lg">
          <Icon aria-hidden className="size-5 text-ink-3" />
          {name}
        </span>
      }
      description={
        <>
          {status && <div className="mt-1.5 mb-3">{status}</div>}
          {purpose}
        </>
      }
    >
      {children}
    </Section>
  );
}
