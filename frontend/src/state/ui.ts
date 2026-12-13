import { codeFontStack } from '../lib/codeFonts';
import { createStore, useStore } from '../lib/store';

export type Theme = 'dark' | 'light';
export type Surface = 'one-color' | 'chat-dark' | 'side-dark';
export type Scope = 'chat' | 'search' | 'development';

export interface UiState {
  leftOpen: boolean;
  /** На экране редактор сайта во всю ширину: меню живёт по этому значению, а не по `leftOpen`. null - обычный экран. */
  leftWide: boolean | null;
  rightOpen: boolean;
  theme: Theme;
  surface: Surface;
  baseSize: number;
  uiFont: 'inter' | 'system';
  codeFont: string;
  motion: 'full' | 'reduced';
  chatWidth: 'compact' | 'standard' | 'wide';
  scope: Scope;
}

export const ui = createStore<UiState>({
  leftOpen: true,
  leftWide: null,
  rightOpen: false,
  theme: 'dark',
  surface: 'side-dark',
  baseSize: 14,
  uiFont: 'inter',
  codeFont: 'system',
  motion: 'full',
  chatWidth: 'standard',
  scope: 'development',
});

/** Открыто ли левое меню на самом деле. Настройка человека при редакторе не меняется и возвращается сама. */
export const leftShown = (state: UiState = ui.get()): boolean => state.leftWide ?? state.leftOpen;

export const useUi = <S,>(selector: (state: UiState) => S): S => useStore(ui, selector);

const CHAT_WIDTH = { compact: 680, standard: 760, wide: 1080 } as const;

/** Переносит настройки в атрибуты и переменные корня: дальше всё считает CSS. */
export function applyAppearance(state: UiState = ui.get()): void {
  const root = document.documentElement;
  root.dataset.theme = state.theme;
  root.dataset.surface = state.surface;
  root.dataset.motion = state.motion;
  root.dataset.uiFont = state.uiFont;
  root.style.setProperty('--base', `${Math.min(20, Math.max(8, state.baseSize))}px`);
  root.style.setProperty('--code-font', codeFontStack(state.codeFont));
  root.style.setProperty('--chat-width', `${CHAT_WIDTH[state.chatWidth]}px`);
}
