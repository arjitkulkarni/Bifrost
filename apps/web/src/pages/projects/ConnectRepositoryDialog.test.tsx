import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fail, fakeApi, ME, renderLive } from '@/testing/live';
import { ConnectRepositoryDialog, fromAddress } from './ConnectRepositoryDialog';

const PROJECT = 'c0000000000000000000001c';
const CUSTOMER_API = { fullName: 'acme/customer-api', localPath: 'D:\\repos\\acme\\customer-api' };

function open({ local = false, github = 'connected' } = {}) {
  const server = fakeApi({
    'GET /auth/me': ME,
    'GET /meta': { version: '1', environment: 'test', features: { localRepositories: local } },
    'GET /integrations': [{ provider: 'github', status: github, details: {} }],
    'GET /integrations/local-repositories': [CUSTOMER_API],
    'GET /projects/:id/repositories': [],
    'POST /projects/:id/repositories': ({ body }) => ({
      id: 'r1',
      projectId: PROJECT,
      fullName: (body as { fullName: string }).fullName,
      webhookError: null,
    }),
  });
  const onOpenChange = vi.fn();
  const page = renderLive(
    [
      {
        path: '/',
        element: <ConnectRepositoryDialog open projectId={PROJECT} onOpenChange={onOpenChange} />,
      },
    ],
    '/',
  );
  return { ...page, server, onOpenChange, dialog: within(screen.getByRole('dialog')) };
}
const POST = 'POST /projects/:id/repositories';

describe('ConnectRepositoryDialog', () => {
  it('connects a GitHub repository by its address', async () => {
    const { user, dialog, server, onOpenChange } = open();
    await user.type(
      await dialog.findByLabelText(/Repository/),
      'https://github.com/acme/customer-api/pull/3',
    );
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('acme/customer-api is connected')).toBeInTheDocument();
    expect(server.sent(POST)[0]!.body).toEqual({
      provider: 'github',
      fullName: 'acme/customer-api',
      installWebhook: true,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('explains a wrong name, and stays open with the reason when the API refuses', async () => {
    const { user, dialog, server, onOpenChange } = open();
    await user.type(await dialog.findByLabelText(/Repository/), 'customer-api');
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    expect(dialog.getByText(/Enter it as owner\/name/)).toBeInTheDocument();
    expect(server.sent(POST)).toEqual([]);

    server.set({ [POST]: fail(409, 'conflict', 'It is already connected to this project.') });
    await user.clear(dialog.getByLabelText(/Repository/));
    await user.type(dialog.getByLabelText(/Repository/), 'acme/customer-api');
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    expect(await dialog.findByText('It is already connected to this project.')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('offers what the server found on its own disk, when GitHub is not connected', async () => {
    const { user, dialog, server } = open({ local: true, github: 'not_connected' });
    await user.selectOptions(
      await dialog.findByLabelText(/Found on the server/),
      CUSTOMER_API.fullName,
    );
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('acme/customer-api is connected')).toBeInTheDocument();
    expect(server.sent(POST)[0]!.body).toEqual({ provider: 'local', ...CUSTOMER_API });
  });

  it('says where to connect GitHub first, and offers no folders on a server without them', async () => {
    const { dialog } = open({ github: 'not_connected' });
    expect(await dialog.findByRole('link', { name: 'Add an access token' })).toHaveAttribute(
      'href',
      '/app/settings?tab=integrations',
    );
    expect(dialog.queryByLabelText(/Folder/)).not.toBeInTheDocument();
  });
});

it.each([
  ['git@github.com:acme/api.git', 'acme/api'],
  ['https://github.com/acme/api', 'acme/api'],
  [' acme/api ', 'acme/api'],
])('reads %s as %s', (text, name) => expect(fromAddress(text)).toBe(name));
