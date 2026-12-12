import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BackgroundAgents } from './BackgroundAgents';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ api }));
afterEach(cleanup);

it('получает результат только для открытого чата', async () => {
  const agent = { id: 8, title: 'Проверка', status: 'running' };
  api.mockResolvedValueOnce({ agents: [agent] }).mockResolvedValueOnce({
    agents: [{ ...agent, status: 'completed', summary: 'Проверено' }],
  });
  render(<BackgroundAgents chatId={7} />);
  await screen.findByText(/Работает/);
  window.dispatchEvent(new CustomEvent('dokky-subagents', { detail: 4 }));
  expect(api).toHaveBeenCalledOnce();
  window.dispatchEvent(new CustomEvent('dokky-subagents', { detail: 7 }));
  await screen.findByText('Проверено');
});

it('не ломает панель плана при ответе без списка', async () => {
  api.mockResolvedValueOnce({});
  render(<BackgroundAgents chatId={9} />);
  await screen.findByText('Не удалось обновить результаты');
});
