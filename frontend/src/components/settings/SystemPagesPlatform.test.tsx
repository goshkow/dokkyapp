import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openExternal } from '../../lib/external';
import { updates } from '../../state/updates';
import { SystemPage } from './SystemPages';
import { UpdatesPage } from './UpdatesPage';

vi.mock('../../state/data', () => ({ useData: () => ({ render_mode: 'gpu' }), saveSettings: vi.fn(), APPEARANCE_DEFAULTS: {} }));
vi.mock('../../state/overlay', () => ({ confirmDialog: vi.fn(), guarded: (fn: unknown) => fn }));
vi.mock('../../lib/external', () => ({ openExternal: vi.fn(), SITE: 'https://example.com' }));
vi.mock('../../lib/glass', () => ({ glassActive: () => false, glassCapable: () => document.documentElement.classList.contains('glass-capable'), setGlassEnabled: vi.fn() }));
vi.mock('./GeneralPage', () => ({ saveKey: vi.fn() }));

afterEach(() => { cleanup(); document.documentElement.className = ''; vi.unstubAllGlobals(); updates.set({ value: null }); });

const show = () => render(<SystemPage say={() => undefined} />);

describe('настройки системы показывают только то, что есть в этой ОС', () => {
  it('в Windows есть аппаратное ускорение и нет Liquid Glass', () => {
    document.documentElement.classList.add('platform-win');
    show();
    expect(screen.queryByText('Аппаратное ускорение')).not.toBeNull();
    expect(screen.queryByText('Liquid Glass')).toBeNull();
  });

  it('в macOS настройки стекла и управления вынесены из системы', () => {
    document.documentElement.classList.add('platform-mac', 'glass-capable');
    show();
    expect(screen.queryByText('Liquid Glass')).toBeNull();
    expect(screen.queryByText('Разрешить Computer Use')).toBeNull();
    expect(screen.queryByText('Аппаратное ускорение')).toBeNull();
  });

  it('в macOS без стекла раздела «Отрисовка» нет совсем', () => {
    document.documentElement.classList.add('platform-mac');
    show();
    expect(screen.queryByText('Отрисовка')).toBeNull();
  });

  it('в Linux предлагает автозапуск без настроек Direct3D', () => {
    document.documentElement.classList.add('platform-linux');
    show();
    expect(screen.getByRole('switch', { name: 'Запускать при входе в Linux' })).toBeTruthy();
    expect(screen.queryByText('Отрисовка')).toBeNull();
  });

  it('для deb открывает публичный релиз и не предлагает автоматическую установку', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'disabled', method: 'deb', current: '1.3.0', available: null,
    }))));
    vi.mocked(openExternal).mockReturnValueOnce(true);
    render(<UpdatesPage say={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть GitHub Releases' }));
    expect(openExternal).toHaveBeenCalledWith('https://github.com/goshkow/dokkyapp/releases/latest');
    expect(screen.queryByText('Проверить обновления')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
