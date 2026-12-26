/** Системные команды доступны главной странице. Сайт во фрейме работает без моста. */
declare global {
  interface Window { koddiDesktopLink?: (url: string) => void }
}

export function desktopLink(url: string): void {
  if (window.koddiDesktopLink) window.koddiDesktopLink(url);
  else window.location.href = url;
}
