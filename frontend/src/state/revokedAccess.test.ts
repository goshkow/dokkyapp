import { expect, it, vi } from 'vitest';
import { api, post, put } from '../lib/api';
import { choiceDialog } from './overlay';
import { remote, type RemoteStatus } from './remoteControl';
import { watchRevokedAccess } from './revokedAccess';

vi.mock('../lib/api', () => ({ api: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('./overlay', () => ({ notify: vi.fn(), choiceDialog: vi.fn(),
  dialogs: { get: () => ({ current: null }), subscribe: () => () => {} } }));

it.each(['accept', 'alternative', null] as const)('отзыв после запуска, ответ %s', async answer => {
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue({ enabled: true, state: 'connecting' });
  vi.mocked(choiceDialog).mockResolvedValue(answer);
  const stop = watchRevokedAccess(String(answer));
  await Promise.resolve();
  expect(choiceDialog).not.toHaveBeenCalled();
  const status = { enabled: true, state: 'revoked' } as RemoteStatus;
  remote.set({ status });
  remote.set({ status: { ...status } });
  await Promise.resolve();
  expect(choiceDialog).toHaveBeenCalledTimes(1);
  if (answer === 'accept') expect(post).toHaveBeenCalledWith('/api/remote-control/reconnect');
  else expect(post).not.toHaveBeenCalled();
  if (answer === 'alternative') expect(put).toHaveBeenCalledWith('/api/remote-control', { enabled: false });
  else expect(put).not.toHaveBeenCalled();
  stop();
});

it('при смене аккаунта старое согласие не действует', async () => {
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue({ enabled: true, state: 'revoked' });
  let yes!: () => void;
  vi.mocked(choiceDialog).mockImplementation(() => new Promise(resolve => { yes = () => resolve('accept'); }));
  const stop = watchRevokedAccess('previous');
  await vi.waitFor(() => expect(choiceDialog).toHaveBeenCalledOnce());
  stop();
  yes();
  await Promise.resolve();
  expect(post).not.toHaveBeenCalled();
});
