import { beforeEach, expect, it, vi } from 'vitest';
import { chat, resetChat } from './chatCore';
import { respondRequest, showRequests } from './chatAgent';
import { view } from './view';
import { ui } from './ui';
import { api, post } from '../lib/api';

vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), api: vi.fn(), post: vi.fn() }));
vi.mock('./chatActivity', () => ({ onAnswered: vi.fn() }));

const item = { id: 8, turn_id: 3, chat_id: 1, kind: 'approval', payload: {} };

beforeEach(() => {
  vi.resetAllMocks();
  resetChat();
  ui.set({ scope: 'development' });
  view.set({ chat: { id: 1, title: 'Чат' }, version: 1 });
  chat.set({ requests: [item] });
  vi.mocked(api).mockResolvedValue([]);
});

it('два нажатия дают один ответ, запоздалый список не возвращает карточку', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(api).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const old = showRequests();
  await Promise.all([respondRequest(item, { approved: true }), respondRequest(item, { approved: false })]);
  finish([item]);
  await old;
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/api/agent/requests/8/respond', { turn_id: 3, approved: true });
  expect(chat.get().requests).toEqual([]);
});

it('ответ не меняет другой чат с совпавшим номером вопроса', async () => {
  const sent = respondRequest(item, { approved: true });
  const next = { ...item, turn_id: 4, chat_id: 2 };
  view.set({ chat: { id: 2, title: 'Другой' }, version: 2 });
  chat.set({ requests: [next] });
  await sent;
  await respondRequest(item, { approved: true });
  expect(chat.get().requests).toEqual([next]);
  expect(post).toHaveBeenCalledTimes(1);
});

it('после отказа карточка доступна для повторной отправки', async () => {
  vi.mocked(api).mockResolvedValueOnce([item]);
  vi.mocked(post).mockRejectedValueOnce(new Error('offline'));
  await expect(respondRequest(item, { approved: true })).rejects.toThrow('offline');
  expect(chat.get().requests).toEqual([item]);
  await respondRequest(item, { approved: false });
  expect(post).toHaveBeenCalledTimes(2);
  expect(chat.get().requests).toEqual([]);
});
