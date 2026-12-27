import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../lib/api';
import { confirmDialog } from '../../state/overlay';
import { ComputerControl } from './ComputerControl';

vi.mock('../../lib/api', () => ({ api: vi.fn() }));
vi.mock('../../state/overlay', () => ({ confirmDialog: vi.fn() }));
vi.mock('../../lib/external', () => ({ openPrivacySettings: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('в Linux объясняет границы доступа и запрашивает разрешение на экран отдельно', async () => {
  const state = { platform: 'linux', enabled: false, ok: false, native_available: true, accessibility: false };
  vi.mocked(api).mockResolvedValueOnce(state).mockResolvedValueOnce({ ...state, enabled: true });
  vi.mocked(confirmDialog).mockResolvedValueOnce(true);
  render(<ComputerControl say={vi.fn()} />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Разрешить Computer Use' }));
  expect(screen.getByText(/at-spi2-core/)).toBeTruthy();
  expect(screen.getByText(/управление отдельным окном недоступно/)).toBeTruthy();
  expect(confirmDialog).toHaveBeenCalledWith('Разрешить управление приложениями?', expect.stringContaining('списки приложений'), 'Разрешить');
  const screenToggle = await screen.findByRole('switch', { name: 'Разрешить запросы на весь экран' });
  expect(screenToggle.getAttribute('aria-checked')).toBe('false');
  expect(api).toHaveBeenCalledTimes(2);
});

it('по умолчанию доступно одно окно, настройка только разрешает запрос', async () => {
  const state = { enabled: true, ok: true };
  vi.mocked(api).mockResolvedValueOnce(state).mockResolvedValueOnce({ ...state, screen_requests: true });
  render(<ComputerControl say={vi.fn()} />);
  const button = await screen.findByRole('switch', { name: 'Разрешить запросы на весь экран' });
  expect(button.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(button);
  await waitFor(() => expect(vi.mocked(api)).toHaveBeenLastCalledWith('/api/computer/screen-requests',
    { method: 'PUT', body: JSON.stringify({ enabled: true }) }));
  await waitFor(() => expect(button.getAttribute('aria-checked')).toBe('true'));
});

it('при ошибке возвращает ограничение одним окном', async () => {
  vi.mocked(api).mockResolvedValueOnce({ enabled: true, ok: true }).mockRejectedValueOnce(new Error('Нет доступа'));
  const say = vi.fn();
  render(<ComputerControl say={say} />);
  const button = await screen.findByRole('switch', { name: 'Разрешить запросы на весь экран' });
  fireEvent.click(button);
  await waitFor(() => expect(say).toHaveBeenCalledWith('Нет доступа'));
  await waitFor(() => expect(button.getAttribute('aria-checked')).toBe('false'));
});
