import { afterEach, expect, it, vi } from 'vitest';
import { notifyDesktopReady } from './desktopLink';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['<button id="auth-login"></button>', true],
  ['<main id="shell"></main>', true],
  ['<main id="shell"></main><section id="auth-screen" data-pending></section>', false],
  ['<main id="shell"></main><button id="auth-retry"></button>', false],
  ['<div role="alert"></div>', false],
] as const)('проверяет первый экран при остановленной анимации %s', (markup, expected) => {
  vi.stubGlobal('koddiDesktopLink', vi.fn());
  vi.stubGlobal('requestAnimationFrame', () => 1);
  document.body.innerHTML = markup;
  const ready = vi.fn();
  window.addEventListener('koddi:app-ready', ready);
  try {
    notifyDesktopReady();
    expect(ready).toHaveBeenCalledTimes(expected ? 1 : 0);
  } finally {
    window.removeEventListener('koddi:app-ready', ready);
  }
});
