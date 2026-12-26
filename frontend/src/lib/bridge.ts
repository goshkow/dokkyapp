import { desktopLink } from './desktopLink';
/** Мост окна Qt. Его создаёт desktop-window.js, внедрённый хостом; в браузере моста нет. */
interface WindowBridge {
  adjustWidth(side: string, delta: number, ms: number, callback: (result: string) => void): void;
  command(action: string): void;
  /** Liquid Glass: включение и тема (JSON). */
  setGlass?(payload: string): void;
  /** Рамки блоков вида плитки (карточки правой панели): под каждым хост кладёт своё нативное стекло (JSON). */
  regions?(payload: string): void;
  /** Тема и цвет фона страницы: хост запоминает их для заставки следующего запуска (JSON). */
  appearance?(payload: string): void;
  /** Связь видов приложения через хост (lib/mirror.ts). */
  relay?(payload: string): void;
  /** Поверх страницы открыто модальное окно: плитки стекла уходят под страницу, чтобы окно и его фон лежали над ними (JSON). */
  overlay?(payload: string): void;
  /** Состояние панелей для нативных плиток: открыты ли, ширины, время и кривая движения (JSON). */
  panels?(payload: string): void;
  /** Клавиатуру нужно вернуть в поле ввода: у него свой веб-вид над лентой. */
  focusComposer?(payload: string): void;
  /** Навигация с клавиатуры: клавиатура переходит в вид роли (main, sidebar, inspector, composer). */
  focusView?(role: string): void;
  /** Тариф и лимиты для меню значка в трее (JSON). */
  tray?(payload: string): void;
  /** Список выбора системным меню поверх плиток стекла; ответ приходит в koddiPopupResult (JSON). */
  popupMenu?(payload: string): void;
  /** Окно меню поверх приложения: якорь в координатах страницы, размер панели, закрытие. */
  popupOpen?(payload: string): void;
  popupResize?(payload: string): void;
  popupClose?(payload: string): void;
  /** Агент закончил или ждёт ответа: хост покажет уведомление, если окно не на переднем плане (JSON). */
  agentNotice?(payload: string): void;
}

declare global {
  interface Window {
    koddiWindowBridge?: WindowBridge;
    koddiDesktop?: boolean;
    koddiPopupShown?: () => void;
    koddiPopupBlur?: () => void;
    koddiPopupResult?: (id: number, value: string | null) => void;
  }
}

export const hasWindowBridge = () => Boolean(window.koddiWindowBridge);

let announced = '';
let announcements = 0;
/** Окно приложения называется по режиму («Докки» или «Докки Code»); сообщаем хосту только при смене режима. */
export function announceProduct(scope: string): void {
  if (!window.koddiDesktop || announced === scope) return;
  announced = scope;
  // одинаковый адрес подряд Chromium может не передать хосту: добавляем счётчик
  desktopLink(`koddi://product?mode=${scope}&n=${++announcements}`);
}

/** Просит окно вырасти у нужного края (при нехватке места - у противоположного) плавно, с той же кривой, что и панель. */
export function growWindow(delta: number, ms: number, side: 'left' | 'right' = 'right'): boolean {
  const bridge = window.koddiWindowBridge;
  if (!bridge?.adjustWidth) return false;
  try {
    bridge.adjustWidth(side, Math.round(delta), Math.round(ms), () => undefined);
    return true;
  } catch {
    return false; /* окно без моста */
  }
}

export interface PanelsAnnouncement {
  left: boolean;
  right: boolean;
  lw: number;
  rw: number;
  animate: boolean;
  ms: number;
  c: number[];
}

/** Сообщает хосту, какие панели открыты: нативные плитки стекла двигает AppKit в то же время и с той же кривой. */
export function announcePanels(state: PanelsAnnouncement): void {
  try {
    window.koddiWindowBridge?.panels?.(JSON.stringify(state));
  } catch {
    /* окно без моста */
  }
}

/** Сообщает хосту, открыто ли модальное окно: нативные плитки лежат над страницей и иначе закрывали бы его. */
export function announceOverlay(active: boolean, content = false): void {
  try {
    window.koddiWindowBridge?.overlay?.(JSON.stringify({ active, content }));
  } catch {
    /* окно без моста */
  }
}

/** Сообщает хосту тему и цвет фона: при следующем запуске заставка и окно сразу выглядят так же, как страница. */
export function announceAppearance(theme: string, color: number[] | null): void {
  if (!color) return;
  try {
    window.koddiWindowBridge?.appearance?.(JSON.stringify({ theme: theme === 'light' ? 'light' : 'dark', color }));
  } catch {
    /* окно без моста */
  }
}

/** Хост передаёт клавиатуру виду поля ввода (нативное стекло над лентой). */
export function announceComposerFocus(): void {
  try {
    window.koddiWindowBridge?.focusComposer?.('1');
  } catch {
    /* окно без моста */
  }
}

export interface TrayLimit { remaining: number; resets_at: number | null }
export interface TrayChat { id: number; title: string; mark: 'working' | 'question' | 'done' }
export interface TrayPayload {
  plan: string | null;
  window: (TrayLimit & { hours: number }) | null;
  total: TrayLimit | null;
  /** Тема меню трея на Windows; на macOS меню системное. */
  theme?: 'dark' | 'light';
  /** Чаты, которые работают, ждут ответа или закончили, пока их не открыли: щелчок в меню открывает чат. */
  chats?: TrayChat[];
}

/** Передаёт хосту лимиты для меню значка в трее; false - моста ещё нет, отправить позже. */
export function announceTray(payload: string): boolean {
  const bridge = window.koddiWindowBridge;
  if (!bridge?.tray) return false;
  try {
    bridge.tray(payload);
    return true;
  } catch {
    return false; /* окно без моста */
  }
}

export type AgentNoticeKind = 'done' | 'question' | 'approval' | 'stalled' | 'limit';

// настройка «уведомления» живёт в хранилище данных, а оно мост не импортирует: хранилище вешает проверку сюда
let noticesAllowed: () => boolean = () => true;
export function setNoticeGate(allowed: () => boolean): void {
  noticesAllowed = allowed;
}

/** Уведомление о работе агента (в том числе stalled и limit из плашек чата); показывать ли его, решает хост по состоянию окна. */
export function announceAgentNotice(chatId: number, kind: AgentNoticeKind, title: string): void {
  if (!noticesAllowed()) return;
  try {
    window.koddiWindowBridge?.agentNotice?.(JSON.stringify({ chat_id: chatId, kind, title }));
  } catch {
    /* окно без моста */
  }
}

export interface PopupItem { value: string; label: string; disabled?: boolean }

let popupSeq = 0;
const popupWaiting = new Map<number, (value: string | null) => void>();

/** Системное меню хоста у точки страницы; null - закрыли без выбора. Без моста сразу null. */
export function popupMenu(at: { x: number; y: number }, items: PopupItem[], selected: string | null): Promise<string | null> {
  const bridge = window.koddiWindowBridge;
  if (!bridge?.popupMenu) return Promise.resolve(null);
  window.koddiPopupResult ??= (id, value) => {
    const done = popupWaiting.get(id);
    popupWaiting.delete(id);
    done?.(value);
  };
  const id = ++popupSeq;
  return new Promise((resolve) => {
    popupWaiting.set(id, resolve);
    try {
      bridge.popupMenu!(JSON.stringify({ id, x: Math.max(0, at.x), y: Math.max(0, at.y), vw: innerWidth, vh: innerHeight, items, selected }));
    } catch {
      popupWaiting.delete(id);
      resolve(null);
    }
  });
}
