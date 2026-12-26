import { desktopLink } from './desktopLink';
import { safeSource } from './cloud';

export const SITE = 'https://dokky.dev/';

/** Открывает http(s)-ссылку в системном браузере (в окне приложения через мост хоста). */
export function openExternal(url: string): boolean {
  const safe = safeSource({ url });
  if (!safe) return false;
  if (window.koddiDesktop) desktopLink(`koddi://open-url?url=${encodeURIComponent(safe.href)}`);
  else window.open(safe.href, '_blank', 'noopener,noreferrer');
  return true;
}

/** Открывает раздел «Конфиденциальность» Системных настроек macOS (только в окне приложения). */
export function openPrivacySettings(pane: 'accessibility' | 'screen_recording'): boolean {
  if (!window.koddiDesktop) return false;
  desktopLink(`koddi://open-privacy-settings?pane=${pane}`);
  return true;
}
