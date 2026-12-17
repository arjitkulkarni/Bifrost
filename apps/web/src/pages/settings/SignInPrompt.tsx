import { Check, Minus } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { authHref } from '@/app/redirect';
import { Button, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import { useActingUser } from '@/data/hooks';
import { ApiNote } from '../auth/ApiNote';

const Yes = () => (
  <span className="inline-flex items-center gap-1.5">
    <Check aria-hidden className="size-4 text-success-fg" />
    Yes
  </span>
);
const No = () => (
  <span className="inline-flex items-center gap-1.5 text-ink-muted">
    <Minus aria-hidden className="size-4" />
    No
  </span>
);

/** What an account adds, stated exactly, for someone who is already using the app without one. */
export function SignInPrompt() {
  const { pathname, search } = useLocation();
  const actor = useActingUser();
  const from = pathname + search;
  const rows = [
    { what: 'Explore and change the sample workspace', without: <Yes />, withAccount: <Yes /> },
    {
      what: 'Name on reviews and audit entries',
      without: `${actor.name}, a made-up person`,
      withAccount: 'Yours',
    },
    {
      what: 'An organisation of your own, with members and roles',
      without: <No />,
      withAccount: <Yes />,
    },
    {
      what: 'Connect your repositories and have their changes analysed',
      without: <No />,
      withAccount: <Yes />,
    },
    {
      what: 'Webhooks that are sent and API keys that work',
      without: <No />,
      withAccount: <Yes />,
    },
  ];

  return (
    <div className="grid gap-x-14 gap-y-8 pt-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-center">
      <div>
        <h2 className="text-xl leading-7 font-semibold">Use it with your own repositories</h2>
        <p className="mt-2 max-w-[46ch] text-ink-4">
          You are exploring the sample workspace without an account. With one you get an
          organisation that starts empty and is kept on the server.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button asChild variant="primary">
            <Link to={authHref('/register', from)}>Create an account</Link>
          </Button>
          <Button asChild>
            <Link to={authHref('/login', from)}>Sign in</Link>
          </Button>
        </div>
        <div className="mt-5 max-w-[46ch]">
          <ApiNote />
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <Table label="What an account changes">
          <THead>
            <TR>
              <TH>
                <span className="sr-only">What</span>
              </TH>
              <TH>Without</TH>
              <TH>With an account</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map(({ what, without, withAccount }) => (
              <TR key={what}>
                <TD>{what}</TD>
                <TD>{without}</TD>
                <TD>{withAccount}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </div>
  );
}
