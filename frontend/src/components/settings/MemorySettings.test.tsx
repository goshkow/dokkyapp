import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemorySettings } from './MemorySettings';

vi.mock('../../state/overlay', () => ({ confirmDialog: vi.fn().mockResolvedValue(true), guarded: (fn: () => void) => fn }));

const reply = (value: unknown) => new Response(JSON.stringify(value));
const item = (id: number, content: string, source = 'auto') => ({ id, content, source, created_at: '' });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('память о пользователе и проекте', () => {
  it('позволяет повторить загрузку после ошибки и различает виды предложений', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error('Нет связи'))
      .mockResolvedValueOnce(reply({ enabled: true, user: [], project: [] }))
      .mockResolvedValueOnce(reply([
        { id: 8, kind: 'correction', content: 'Пиши комментарии по-русски' },
        { id: 9, kind: 'skill', content: 'Проверяй верстку' },
      ]));
    vi.stubGlobal('fetch', fetch);
    render(<MemorySettings project={null} say={vi.fn()} />);
    const retry = await screen.findByRole('button', { name: 'Повторить' });
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    const list = await screen.findByRole('list', { name: 'Предложения' });
    expect(list.children).toHaveLength(2);
    expect(list.children[0]?.textContent).toMatch(/Исправление.*Запомнить/);
    expect(list.children[1]?.textContent).toMatch(/Навык.*Создать навык/);
    expect(screen.getAllByRole('button', { name: 'Пропустить' })).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('показывает оба раздела и добавляет пункт в память проекта', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ enabled: true, user: [item(1, 'Пишет на TypeScript')], project: [] }))
      .mockResolvedValueOnce(reply([]))
      .mockResolvedValueOnce(reply({ enabled: true, user: [item(1, 'Пишет на TypeScript')], project: [item(2, 'Лицензия GPL-3.0', 'manual')] }));
    vi.stubGlobal('fetch', fetch);
    const say = vi.fn();
    render(<MemorySettings project={{ id: 7, name: 'Zorya' }} say={say} />);
    expect(await screen.findByText('Пишет на TypeScript')).toBeTruthy();
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/memory?project_id=7');
    const field = screen.getByLabelText('Добавить в память: О проекте «Zorya»');
    fireEvent.change(field, { target: { value: 'Лицензия GPL-3.0' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByText('Лицензия GPL-3.0')).toBeTruthy();
    expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({ scope: 'project', project_id: 7, content: 'Лицензия GPL-3.0' });
    await waitFor(() => expect(say).toHaveBeenCalledWith('Добавлено'));
  });

  it('без проекта есть только память о пользователе, пункт удаляется', async () => {
    // запрос предложений может уйти и после нажатия «Удалить»
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === '/api/memory/suggestions') return reply([]);
      if (url === '/api/memory/1') return reply({ enabled: true, user: [], project: [] });
      if (url === '/api/memory') return reply({ enabled: true, user: [item(1, 'Комментарии по-русски')], project: [] });
      throw new Error(url);
    });
    vi.stubGlobal('fetch', fetch);
    render(<MemorySettings project={null} say={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText('Удалить: Комментарии по-русски'));
    await waitFor(() => expect(screen.queryByText('Комментарии по-русски')).toBeNull());
    expect(fetch).toHaveBeenCalledWith('/api/memory/1', expect.objectContaining({ method: 'DELETE' }));
    expect(screen.queryByText(/О проекте/)).toBeNull();
  });

  it('отклоняет предложение без записи в память', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ enabled: true, user: [], project: [] }))
      .mockResolvedValueOnce(reply([{ id: 8, kind: 'correction', content: 'Пиши комментарии по-русски' }]))
      .mockResolvedValueOnce(reply({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    render(<MemorySettings project={null} say={vi.fn()} />);
    fireEvent.click(await screen.findByText('Пропустить'));
    await waitFor(() => expect(screen.queryByText('Пропустить')).toBeNull());
    expect(fetch.mock.calls[2]?.[0]).toBe('/api/memory/suggestions/8');
    expect(fetch.mock.calls[2]?.[1]?.method).toBe('DELETE');
  });
});
