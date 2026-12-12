import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const forkChat = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const togglePin = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('../../state/actions', async (original) => ({ ...(await original<object>()), forkChat, togglePin }));

import type { Message } from '../../lib/journal';
import { ui } from '../../state/ui';
import { view } from '../../state/view';
import { Journal } from './Journal';
import { MessageItem } from './MessageItem';

const message = (role: string, id: number, metadata: Message['metadata'] = {}): Message => ({ id, role, content: 'Текст', metadata }) as Message;
const chat = { id: 7, title: 'Задача', pinned: false };

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

beforeEach(() => {
  forkChat.mockClear();
  togglePin.mockClear();
  ui.set({ scope: 'development' });
  view.set({ chat, project: null });
});
afterEach(cleanup);

it('под ответом: копирование, форк с этого места и закрепление', async () => {
  render(<MessageItem message={message('assistant', 12)} isNew={false} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Форк чата с этого ответа' })); });
  expect(forkChat).toHaveBeenCalledWith(chat, 12);
  fireEvent.click(screen.getByRole('button', { name: 'Закрепить чат' }));
  expect(togglePin).toHaveBeenCalledWith(chat);
  expect(screen.getByRole('button', { name: 'Скопировать ответ' })).toBeTruthy();
  act(() => view.set({ chat: { ...chat, pinned: true } }));
  expect(screen.getByRole('button', { name: 'Открепить чат' }).getAttribute('aria-pressed')).toBe('true');
});

it('под своим сообщением только копирование и правка', () => {
  render(<MessageItem message={message('user', 11)} isNew={false} />);
  expect(screen.getAllByRole('button').map((node) => node.getAttribute('aria-label'))).toEqual(['Скопировать сообщение', 'Изменить сообщение']);
});

it('ответ без действий не получает строку «Работал»', () => {
  const turn = { id: 3, status: 'completed', created_at: '2026-12-12T10:00:00Z', completed_at: '2026-12-12T10:00:07Z', timeline: [{ id: 1, kind: 'agent.step', sequence: 1, payload: { text: 'Думаю…' } }] };
  const answer = message('assistant', 12, { channel: 'final', status: 'completed' } as Message['metadata']);
  const journal = (items: Message[]) => ({ id: 'journal-3', role: 'assistant', content: '', metadata: { kind: 'journal', status: 'completed', work_items: items, turn } }) as unknown as Message;
  const { container, rerender } = render(<Journal message={journal([answer])} turnId="3" />);
  expect(container.textContent).toBe('');
  const work = message('assistant', 10, { channel: 'commentary', status: 'completed', events: [{ event: 'tool.result', data: { id: 'a', name: 'file.read', arguments: { path: 'a.ts' }, result: { ok: true } } }] } as unknown as Message['metadata']);
  rerender(<Journal message={journal([work, answer])} turnId="3" />);
  expect(container.textContent).toContain('Работал 7');
});
