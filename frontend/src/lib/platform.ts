/** Система, в которой запущено окно: подписи и подсказки называют её клавиши и настройки, а не чужие. */
const root = document.documentElement;

export const isMac = (): boolean => root.classList.contains('platform-mac');
export const isWindows = (): boolean => root.classList.contains('platform-win');
export const isLinux = (): boolean => root.classList.contains('platform-linux');

/** Реальный режим процесса, который может отличаться от настройки до перезапуска. */
export function renderMode(): 'gpu' | 'software' | 'safe' {
  const native = root.dataset.renderer;
  if (native === 'software' || native === 'safe') return native;
  if (navigator.userAgent.includes('KoddiRender/safe')) return 'safe';
  return navigator.userAgent.includes('KoddiRender/software') ? 'software' : 'gpu';
}

/** Название ОС для подсказок; в браузере без окна Докки - нейтральное «системы». */
export const osName = (): string => (isMac() ? 'macOS' : isWindows() ? 'Windows' : isLinux() ? 'Linux' : 'системы');

/** Главный модификатор в подписях: ⌘ на Mac, Ctrl в остальных. */
export const mod = (): string => (isMac() ? '⌘' : 'Ctrl+');
