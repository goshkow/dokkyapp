/** Системные команды доступны главной странице. Сайт во фрейме работает без моста. */
declare global {
  interface Window { koddiDesktopLink?: (url: string) => void }
}

export function desktopLink(url: string): void {
  if (window.koddiDesktopLink) window.koddiDesktopLink(url);
  else window.location.href = url;
}

export function notifyDesktopReady(): void {
  if (!window.koddiDesktopLink || document.querySelector('#auth-retry, #auth-screen[data-pending]')) return;
  if (document.querySelector('#shell, #auth-login')) window.dispatchEvent(new Event('koddi:app-ready'));
}
