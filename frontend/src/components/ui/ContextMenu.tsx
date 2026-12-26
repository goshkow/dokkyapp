import { desktopLink } from '../../lib/desktopLink';
import { useCallback, useEffect, useRef, useState } from 'react';
import { copyText } from '../../lib/clipboard';
import { Popover } from './Popover';
import { isMac, isWindows, mod } from '../../lib/platform';
import { markdownHooks } from '../../lib/markdown';
import { ui } from '../../state/ui';

/* Своё контекстное меню вместо родного меню браузера (назад, перезагрузить, исходный код страницы).
   Показывается там, где есть что делать: выделенный текст, поле ввода, ссылка. Свои меню (чаты) не трогаются. */

declare global {
  interface Window {
    koddiPageAction?: (name: string, event: Event) => Promise<boolean>;
  }
}

type Action = 'cut' | 'copy' | 'paste' | 'selectAll';

interface Entry {
  label: string;
  hint?: string;
  disabled?: boolean;
  run?: (event: Event) => void | Promise<void>;
  separator?: boolean;
}

interface State {
  x: number;
  y: number;
  entries: Entry[];
  /** Стрелка карточки файла: меню раскрывается от неё, а не от точки нажатия. */
  anchor?: { current: HTMLElement };
  /** элемент, который держал фокус до меню: действие выполняется над ним */
  restore: HTMLElement | null;
}

const EDITABLE = 'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="range"]), [contenteditable=""], [contenteditable="true"]';

const selectedText = (editable: HTMLElement | null): string => {
  if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
    return editable.value.slice(editable.selectionStart ?? 0, editable.selectionEnd ?? 0);
  }
  return window.getSelection()?.toString() ?? '';
};

const openLink = (href: string): void => {
  if (window.koddiDesktop) desktopLink(`koddi://open-url?url=${encodeURIComponent(href)}`);
  else window.open(href, '_blank', 'noopener,noreferrer');
};

async function perform(action: Action, event: Event): Promise<void> {
  if (window.koddiDesktop && typeof window.koddiPageAction === 'function') {
    await window.koddiPageAction(action, event);
    return;
  }
  // в обычном браузере: вставка через буфер, остальное родными командами
  if (action === 'paste') {
    try {
      const text = await navigator.clipboard.readText();
      const target = document.activeElement;
      if (target?.matches('[data-auto-attach-paste="true"]')) {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', text);
        if (!target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))) return;
      }
      document.execCommand('insertText', false, text);
    } catch {
      /* буфер недоступен */
    }
    return;
  }
  document.execCommand(action);
}

/** Что ещё можно сделать с файлом из ответа, кроме «Открыть»: меню по правой кнопке и стрелка на карточке. */
const fileEntries = (path: string): Entry[] => [
  { label: 'Открыть в…', run: () => markdownHooks.openProjectFile?.(path, 'choose') },
  { label: isMac() ? 'Показать в Finder' : isWindows() ? 'Показать в Проводнике' : 'Показать в папке', run: () => markdownHooks.openProjectFile?.(path, 'reveal') },
  { label: 'Копировать путь', run: async (event) => { await copyText(path, event as MouseEvent, 'Путь скопирован'); } },
];

function buildEntries(target: Element): Entry[] {
  const editable = target.closest<HTMLElement>(EDITABLE);
  const link = target.closest<HTMLAnchorElement>('a[href]');
  const href = link && /^https?:/i.test(link.href) ? link.href : '';
  const text = selectedText(editable);
  const entries: Entry[] = [];
  const path = target.closest<HTMLElement>('a[data-target]')?.dataset.target;
  if (path) entries.push({ label: 'Открыть', run: () => markdownHooks.openProjectFile?.(path) }, ...fileEntries(path));
  if (href) {
    // в режиме кода у ссылки два пути: вкладка браузера рабочей области или системный браузер
    if (ui.get().scope === 'development' && markdownHooks.openLink) {
      entries.push({ label: 'Открыть в рабочей области', run: () => { if (!markdownHooks.openLink?.(href)) openLink(href); } });
      entries.push({ label: 'Открыть в браузере по умолчанию', run: () => openLink(href) });
    } else entries.push({ label: 'Открыть ссылку', run: () => openLink(href) });
    entries.push({ label: 'Копировать ссылку', run: async (event) => { await copyText(href, event as MouseEvent, 'Ссылка скопирована'); } });
  }
  if (editable) {
    const readOnly = (editable as HTMLInputElement).readOnly || (editable as HTMLInputElement).disabled;
    if (entries.length) entries.push({ label: '', separator: true });
    entries.push({ label: 'Вырезать', hint: `${mod()}X`, disabled: !text || readOnly, run: (event) => perform('cut', event) });
    entries.push({ label: 'Копировать', hint: `${mod()}C`, disabled: !text, run: (event) => perform('copy', event) });
    entries.push({ label: 'Вставить', hint: `${mod()}V`, disabled: readOnly, run: (event) => perform('paste', event) });
    entries.push({ label: '', separator: true });
    entries.push({ label: 'Выделить всё', hint: `${mod()}A`, run: (event) => perform('selectAll', event) });
  } else if (text) {
    if (entries.length) entries.push({ label: '', separator: true });
    entries.push({ label: 'Копировать', hint: `${mod()}C`, run: (event) => perform('copy', event) });
  }
  return entries;
}

export function ContextMenu() {
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const last = useRef<State | null>(null);
  if (state) last.current = state;
  const opened = useRef<HTMLElement | null>(null);
  opened.current = open ? state?.anchor?.current ?? null : null;

  useEffect(() => {
    const onContext = (event: MouseEvent) => {
      // у чатов и других мест своё меню: оно уже вызвало preventDefault
      if (event.defaultPrevented) return;
      event.preventDefault();
      const target = event.target as Element | null;
      if (!target?.closest) return;
      const entries = buildEntries(target);
      if (!entries.length) {
        setOpen(false);
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      setState({ x: event.clientX, y: event.clientY, entries, restore: active && active !== document.body ? active : null });
      setOpen(true);
    };
    // стрелка лежит внутри карточки, которая сама открывает файл: нажатие перехватывается раньше неё
    const onMore = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
      const more = (event.target as Element | null)?.closest?.<HTMLElement>('.answer-attachment-more');
      const path = more?.closest<HTMLElement>('a[data-target]')?.dataset.target;
      if (!more || !path) return;
      event.preventDefault();
      event.stopPropagation();
      if (opened.current === more) { setOpen(false); return; }
      setState({ x: 0, y: 0, entries: fileEntries(path), anchor: { current: more }, restore: null });
      setOpen(true);
    };
    document.addEventListener('contextmenu', onContext);
    document.addEventListener('click', onMore, true);
    document.addEventListener('keydown', onMore, true);
    return () => {
      document.removeEventListener('contextmenu', onContext);
      document.removeEventListener('click', onMore, true);
      document.removeEventListener('keydown', onMore, true);
    };
  }, []);

  const close = useCallback(() => setOpen(false), []);
  const shown = state ?? last.current;
  return (
    <Popover open={open && Boolean(state)} anchor={shown?.anchor ?? (shown ? { x: shown.x, y: shown.y } : null)} align={shown?.anchor ? 'end' : 'start'} onClose={close} refocusFirst label="Действия" minWidth={210} className="context-menu">
      {shown?.entries.map((entry, index) =>
        entry.separator ? (
          <div key={index} className="menu-separator" role="separator" />
        ) : (
          <button
            key={index}
            type="button"
            role="menuitem"
            className="menu-item"
            disabled={entry.disabled}
            // не отнимаем фокус и выделение у поля, над которым вызвано меню
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              const restore = shown.restore;
              setOpen(false);
              restore?.focus({ preventScroll: true });
              void entry.run?.(event.nativeEvent);
            }}
          >
            <span>{entry.label}</span>
            {entry.hint && <kbd className="menu-hint">{entry.hint}</kbd>}
          </button>
        ),
      )}
    </Popover>
  );
}
