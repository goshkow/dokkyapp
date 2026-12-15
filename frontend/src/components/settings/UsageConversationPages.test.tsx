import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { resetCloudPreferences } from '../../state/cloudPrefs';
import { data } from '../../state/data';
import { ConversationPage } from './UsageConversationPages';

afterEach(() => {
  cleanup();
  data.set({ account: null });
  resetCloudPreferences();
  vi.restoreAllMocks();
});

it('без входа объясняет, где войти, и не запрашивает облачные настройки', () => {
  data.set({ account: { authenticated: false, internal_test: true } });
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Нет входа'));
  render(<ConversationPage say={vi.fn()} />);
  expect(screen.getByText(/войдите в разделе «Аккаунт»/)).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it('без списка моделей позволяет повторить загрузку и настроить ответы', async () => {
  data.set({ account: { authenticated: true, bootstrap: {} } });
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ detail: 'Сеть недоступна' }, { status: 503 }))
    .mockImplementation(async () => Response.json({ detail: 'standard', sources: 'both' }));
  render(<ConversationPage say={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
  expect(await screen.findByText('Полнота ответов')).toBeTruthy();
  expect(screen.queryByText('Режим для новых чатов')).toBeNull();
});
