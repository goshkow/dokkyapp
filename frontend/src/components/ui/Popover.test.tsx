import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { openNativePopup } from '../../lib/nativePopup';
import { Popover } from './Popover';

vi.mock('../../lib/nativePopup', () => ({ nativePopupPossible: () => true, openNativePopup: vi.fn() }));

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('platform-win');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('в Windows меню буфера получает настоящий щелчок в основном окне', () => {
  document.documentElement.classList.add('platform-win');
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });
  render(<Popover open anchor={{ x: 5, y: 7 }} refocusFirst onClose={vi.fn()}>Копировать путь</Popover>);
  expect(openNativePopup).not.toHaveBeenCalled();
  expect(document.querySelector('.popover')?.textContent).toBe('Копировать путь');
});

it('обычное меню Windows остаётся отдельным окном', () => {
  document.documentElement.classList.add('platform-win');
  render(<Popover open anchor={{ x: 5, y: 7 }} onClose={vi.fn()}>Панель</Popover>);
  expect(openNativePopup).toHaveBeenCalledOnce();
});
