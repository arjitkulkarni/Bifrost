import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { audit as recorded, auditVerify, me as recordedMe } from '@/testing/fixtures';
import { fail, fakeApi, ME, meAs, pageOf, UNREACHABLE } from '@/testing/live';
import { logOnApi, openLive, reduceMotion } from './testing';

beforeEach(() => void reduceMotion());

const heading = (name: string | RegExp) => screen.findByRole('heading', { name });
const verify = async (user: ReturnType<typeof openLive>['user'], button = 'Verify the chain') =>
  user.click(await screen.findByRole('button', { name: button }));
/** The result next to "Checked in this browser" or "Checked by the API". */
const resultOf = (name: string) => screen.getByText(name).closest('div')!;

describe('the audit log of an organisation', () => {
  it.each(['viewer', 'developer', 'reviewer'] as const)(
    'tells a %s that it is for admins, without asking the API',
    async (role) => {
      const server = fakeApi({ 'GET /auth/me': meAs(role) });
      openLive('/app/audit?entry=3', { me: meAs(role) });
      expect(await screen.findByText('The audit log is for admins')).toBeInTheDocument();
      expect(
        screen.getByText(
          `Reading the audit log takes the admin role or higher. Your role is ${role}.`,
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open pull requests' })).toBeInTheDocument();
      expect(server.calls.filter((call) => call.path.startsWith('/audit'))).toEqual([]);
      expect(server.unhandled).toEqual([]);
    },
  );

  it('is checked by the browser and the API, with the entries the API really sends', async () => {
    const server = fakeApi({
      'GET /auth/me': recordedMe,
      'GET /audit': ({ query }) =>
        pageOf(recorded.items.slice(0, Number(query.get('pageSize'))), {
          pageSize: Number(query.get('pageSize')),
          total: recorded.total,
        }),
      'GET /audit/verify': auditVerify,
    });
    const { user } = openLive('/app/audit', { me: recordedMe });
    await heading('30 entries, not checked yet');
    expect(within(resultOf('Checked by the API')).getByText('Not checked yet')).toBeInTheDocument();
    await verify(user);
    await heading('The chain holds: 30 of 30 entries match');
    expect(
      await screen.findByText(
        /This browser and the API each worked out every hash and found the same\./,
      ),
    ).toBeInTheDocument();
    expect(resultOf('Checked in this browser')).toHaveTextContent(/Entries 1 to 30 match/);
    expect(resultOf('Checked by the API')).toHaveTextContent('All 30 entries match');
    // Changing an entry to see what happens is for the sample only.
    expect(screen.queryByRole('button', { name: /Tamper|Restore/ })).not.toBeInTheDocument();
    expect(server.unhandled).toEqual([]);
  });

  it('keeps the result of the browser when the API does not answer', async () => {
    const { server } = await logOnApi(8);
    server.set({ 'GET /audit/verify': UNREACHABLE });
    const { user } = openLive();
    await verify(user);
    await heading('The chain holds: 8 of 8 entries match');
    expect(await screen.findByText(/The API gave no result\./)).toBeInTheDocument();
    expect(resultOf('Checked by the API')).toHaveTextContent(/^Checked by the APINo result\./);
  });

  it('does not start a check without the entries that are stored now', async () => {
    const { server } = await logOnApi(8);
    const { user } = openLive();
    await heading('8 entries, not checked yet');
    server.set({
      'GET /audit': fail(503, 'service_unavailable', 'The database does not answer.'),
    });
    await verify(user);
    await heading('The check could not start');
    expect(screen.getByText(/Nothing was checked\./)).toBeInTheDocument();
    expect(screen.queryByText(/The chain holds/)).not.toBeInTheDocument();
  });

  it('shows where somebody with access to the database changed an entry', async () => {
    const { rewrite, log, server } = await logOnApi(9);
    const { user } = openLive();
    await heading('9 entries, not checked yet');
    // After the page was loaded: a check has to read the entries again to see it.
    rewrite(6, { metadata: { ...log.entries[5]!.metadata, decision: 'BLOCKED' } });
    await verify(user);
    await heading('The chain breaks at entry 6');
    expect(
      screen.getByText(
        /no longer gives the hash that was recorded for it, so it was changed afterwards\. The 5 entries before it match\. The 3 after it rest on it, so they prove nothing\./,
      ),
    ).toBeInTheDocument();
    expect(resultOf('Checked in this browser')).toHaveTextContent('Entry 6 does not match');
    await waitFor(() =>
      expect(resultOf('Checked by the API')).toHaveTextContent('Entry 6 does not match'),
    );
    expect(await screen.findByText(/The hashes differ, so this entry was changed/)).toBeVisible();
    const row = (await screen.findByRole('button', { name: 'Blocked: customer-api #6' })).closest(
      'tr',
    )!;
    expect(row).toHaveTextContent('Does not match');
    expect(server.unhandled).toEqual([]);
  });

  it('names an entry that is missing, and says so when it is opened', async () => {
    const { remove } = await logOnApi(9);
    remove(4);
    const { user } = openLive('/app/audit?entry=4');
    expect(await screen.findByText('There is no entry 4')).toBeInTheDocument();
    expect(screen.getByText(/one with this number was written and is missing now/)).toBeVisible();
    await verify(user);
    await heading('The chain breaks at entry 5');
    expect(
      screen.getByText(/Entry 4 is missing: entry 5 comes right after entry 3\./),
    ).toBeInTheDocument();
  });

  it('does not hide that the two checks disagree', async () => {
    const { server } = await logOnApi(7);
    server.set({ 'GET /audit/verify': { valid: false, checked: 2, firstBrokenSeq: 3 } });
    const { user } = openLive();
    await verify(user);
    await heading('The two checks disagree about entry 3');
    expect(screen.getByText(/Only the API found that it does not match\./)).toBeInTheDocument();
  });

  it('keeps a result when entries are written meanwhile, and counts them', async () => {
    const { write } = await logOnApi(6);
    const { user, client } = openLive();
    await verify(user);
    await heading('The chain holds: 6 of 6 entries match');
    await write(2);
    await client.invalidateQueries();
    expect(
      await screen.findByText(/2 entries were written since\. Verify again to include them\./),
    ).toBeInTheDocument();
    await heading('The chain holds: 6 of 6 entries match');
    const newest = (await screen.findByRole('button', { name: 'Ready: customer-api #8' })).closest(
      'tr',
    )!;
    expect(newest).toHaveTextContent('Not checked');
    await verify(user, 'Verify again');
    await heading('The chain holds: 8 of 8 entries match');
  });

  it('counts right when an entry is written between the two checks', async () => {
    const { server } = await logOnApi(6);
    server.set({ 'GET /audit/verify': { valid: true, checked: 7, firstBrokenSeq: null } });
    const { user } = openLive();
    await verify(user);
    await heading('The chain holds: 7 of 7 entries match');
    expect(
      screen.getByText(/One of them started later and saw a newer entry\./),
    ).toBeInTheDocument();
  });

  it('draws the newest part of a long log, and opens an older entry from a link', async () => {
    const { server } = await logOnApi(1120);
    const { user } = openLive('/app/audit?entry=12');
    await heading('1,120 entries, not checked yet');
    expect(screen.getByText(/The newest 1,000 are drawn here\./)).toBeInTheDocument();
    expect(screen.getByRole('slider')).toHaveAttribute('min', '121');
    expect(await screen.findByText(/drawn from entry 121 on, so this entry is not/)).toBeVisible();
    const entry = screen.getByRole('region', { name: 'Entry 12' });
    expect(within(entry).getByRole('heading')).toHaveTextContent('Ready: customer-api #12');

    await verify(user);
    await heading('The chain holds: 1,120 of 1,120 entries match');
    expect(
      await screen.findByText(/The API worked out every hash, and this browser the newest 1,000\./),
    ).toBeInTheDocument();
    expect(server.unhandled).toEqual([]);
  });
});

describe('the log of an organisation', () => {
  it('asks the API for every filter and page', async () => {
    const { server } = await logOnApi(40);
    const { user, router } = openLive();
    await screen.findByRole('table');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by action' }), [
      'auth.login',
    ]);
    expect(await screen.findByText('8 entries')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Signed in' })[0]!);
    await user.click(screen.getByRole('button', { name: 'Every entry about the same thing' }));
    await waitFor(() =>
      expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
        entry: '40',
        type: 'user',
        target: ME.user.id,
      }),
    );
    expect(screen.getByText(/Only entries about one thing/)).toBeInTheDocument();
    const asked = server.sent('GET /audit').at(-1)!.query;
    expect(asked.get('targetId')).toBe(ME.user.id);
    expect(asked.get('targetType')).toBe('user');

    await user.click(screen.getByRole('button', { name: 'Show everything' }));
    await user.click(await screen.findByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('16 to 30 of 40 entries')).toBeInTheDocument();
    expect(server.unhandled).toEqual([]);
  });

  it('goes to the last page when the one in the address does not exist', async () => {
    await logOnApi(20);
    openLive('/app/audit?page=9');
    expect(await screen.findByText('16 to 20 of 20 entries')).toBeInTheDocument();
  });

  it('keeps a filter it has no name for visible', async () => {
    await logOnApi(3);
    openLive('/app/audit?action=deployment.rolled_back');
    const select = await screen.findByRole('combobox', { name: 'Filter by action' });
    expect(select).toHaveDisplayValue('Deployment rolled back');
    expect(await screen.findByText('No entries match these filters')).toBeInTheDocument();
  });

  it('says what happened when it cannot be read, and tries again', async () => {
    const { server } = await logOnApi(3);
    const answer = fail(500, 'internal', 'Something went wrong on our side.');
    server.set({ 'GET /audit': answer });
    const { user } = openLive();
    await screen.findByText('Could not load the audit log');
    server.set({ 'GET /audit': pageOf([]) });
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Nothing has been recorded yet')).toBeInTheDocument();
  });
});

describe('a hash that somebody kept', () => {
  it('is found again, or says what it means that it is not', async () => {
    const { log } = await logOnApi(6);
    const { user } = openLive();
    const field = await screen.findByRole('textbox', { name: 'Look for a hash you kept' });
    await user.click(field);
    await user.paste(log.entries[3]!.hash.toUpperCase());
    expect(await screen.findByText(/Entry 4 has this hash\./)).toBeInTheDocument();
    await user.clear(field);
    await user.paste('f'.repeat(64));
    expect(await screen.findByText(/No entry has this hash\./)).toBeInTheDocument();
    await user.clear(field);
    await user.paste('not a hash');
    expect(await screen.findByText('A hash has 64 digits from 0 to 9 and a to f.')).toBeVisible();
  });
});
