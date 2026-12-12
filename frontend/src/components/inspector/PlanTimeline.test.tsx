import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlanTimeline } from './PlanTimeline';

const mocks = vi.hoisted(() => ({ api: vi.fn(), jump: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: mocks.api }));
vi.mock('../../state/chatSearch', () => ({ jumpToChatMessage: mocks.jump }));
beforeEach(() => { mocks.api.mockReset(); mocks.jump.mockReset(); });
afterEach(cleanup);

it('показывает вопросы, догружает ранние и переходит к выбранному', async () => {
  mocks.api.mockResolvedValueOnce({ items: [{ id: 8, content: 'Новый вопрос', created_at: '' }], before: 8 })
    .mockResolvedValueOnce({ items: [{ id: 4, content: 'Первый вопрос', created_at: '' }], before: null });
  render(<PlanTimeline chatId={3} latestUser={8} />);
  fireEvent.click(screen.getByText('История запросов'));
  await screen.findByRole('button', { name: 'Новый вопрос' });
  fireEvent.click(screen.getByRole('button', { name: 'Ранние запросы' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Первый вопрос' }));
  await waitFor(() => expect(mocks.jump).toHaveBeenCalledWith(4));
  expect(mocks.api.mock.calls[1]?.[0]).toBe('/api/chats/3/messages/timeline?before=8');
});

it('не показывает ответ от другого чата', async () => {
  let resolve!: (value: unknown) => void;
  mocks.api.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const { rerender } = render(<PlanTimeline chatId={3} latestUser={8} />);
  fireEvent.click(screen.getByText('История запросов'));
  rerender(<PlanTimeline chatId={4} latestUser={9} />);
  resolve({ items: [{ id: 8, content: 'Старый чат', created_at: '' }], before: null });
  await waitFor(() => expect(screen.queryByText('Старый чат')).toBeNull());
});
