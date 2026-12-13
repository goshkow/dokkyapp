import { exposeActions, remote } from '../lib/mirror';
import { createStore, useStore } from '../lib/store';

/* уведомления */
export interface Toast {
  id: number;
  text: string;
  error: boolean;
  closing: boolean;
}

export const toasts = createStore<{ items: Toast[] }>({ items: [] });
export const useToasts = () => useStore(toasts, (state) => state.items);
let toastId = 0;

function show(text: string, error = false): void {
  const id = ++toastId;
  // длинную ошибку за четыре секунды не прочитать
  const ms = Math.min(9000, Math.max(4300, text.length * 55));
  toasts.set({ items: [...toasts.get().items.filter((item) => !item.closing), { id, text, error, closing: false }].slice(-3) });
  window.setTimeout(() => toasts.set({ items: toasts.get().items.map((item) => (item.id === id ? { ...item, closing: true } : item)) }), ms);
  window.setTimeout(() => toasts.set({ items: toasts.get().items.filter((item) => item.id !== id) }), ms + 200);
}
// поле, меню и панель в стекле - отдельные виды размером с себя: уведомление внутри них легло бы прямо на поле ввода.
// показывает его всегда главный вид
exposeActions({ notify: show });
const showInMain = remote('notify', show);
export function notify(text: string, error = false): void { void showInMain(text, error); }

/** Обработчик ошибок для асинхронных действий интерфейса. */
export function guarded<A extends unknown[]>(action: (...args: A) => unknown | Promise<unknown>) {
  return (...args: A): void => {
    try {
      Promise.resolve(action(...args)).catch((error: unknown) => {
        if ((error as Error)?.name !== 'AbortError') notify((error as Error)?.message || 'Не удалось выполнить действие', true);
      });
    } catch (error) {
      notify((error as Error)?.message || 'Не удалось выполнить действие', true);
    }
  };
}

/* диалоги ввода и подтверждения */
export interface DialogField {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'select';
  value?: string | number;
  placeholder?: string;
  required?: boolean;
  options?: { value: string | number; label: string }[];
  /** Эти пункты сразу завершают диалог, чтобы открыть следующее действие. */
  instantValues?: string[];
}

export interface DialogRequest {
  title: string;
  text?: string;
  fields: DialogField[];
  accept: string;
  /** Путь под текстом: одной строкой, длинный обрезается спереди, целиком виден в подсказке. */
  path?: string;
  /** Действие не вернуть: кнопка красная, Enter его не нажимает. */
  danger?: boolean;
  /** вторая кнопка выбора; если она рекомендована, основной становится она */
  alternative?: string;
  recommended?: 'accept' | 'alternative';
  resolve: (value: Record<string, string> | null) => void;
}

export const dialogs = createStore<{ current: DialogRequest | null }>({ current: null });
export const useDialogRequest = () => useStore(dialogs, (state) => state.current);

export function inputDialog(title: string, fields: DialogField[], accept = 'Сохранить', text?: string, look: Pick<DialogRequest, 'path' | 'danger'> = {}): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    dialogs.get().current?.resolve(null);
    dialogs.set({ current: { title, text, fields, accept, resolve, ...look } });
  });
}

const DESTRUCTIVE = /^(Удалить|Очистить|Откатить|Сбросить)/;
export async function confirmDialog(title: string, text: string, accept = 'Подтвердить', path?: string): Promise<boolean> {
  return (await inputDialog(title, [], accept, text, { path, danger: DESTRUCTIVE.test(accept) })) !== null;
}

/** Выбор из двух действий: 'accept', 'alternative' или null, если окно закрыли. */
export function choiceDialog(title: string, text: string, accept: string, alternative: string, recommended: 'accept' | 'alternative' = 'accept'): Promise<'accept' | 'alternative' | null> {
  return new Promise((resolve) => {
    dialogs.get().current?.resolve(null);
    dialogs.set({ current: {
      title, text, fields: [], accept, alternative, recommended,
      resolve: (value) => resolve(value === null ? null : value.__choice === 'alternative' ? 'alternative' : 'accept'),
    } });
  });
}
