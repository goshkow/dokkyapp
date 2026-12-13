import { call, isMirror } from '../lib/mirror';
import { leftShown, ui, type UiState } from './ui';

let ready = false;
export const markShellReady = () => { ready = true; };
export const isShellReady = () => ready;

type Persist = (name: 'left' | 'right', open: boolean) => void;
let persist: Persist = () => undefined;
export const setPanelPersistence = (fn: Persist) => { persist = fn; };

/** Запоминает, открыта ли панель. Окно растёт и панель выезжает в `state/shellMotion.ts`, когда панель реально показана. */
export function setPanel(name: 'left' | 'right', open: boolean, save = true): void {
  // вид плитки состоянием панелей не владеет: просит главный вид
  if (isMirror) { void call('main', 'setPanel', [name, open, save]).catch(() => undefined); return; }
  // меню, открытое поверх редактора, - дело одного этого редактора: запоминать его незачем
  if (name === 'left' && save && ui.get().leftWide !== null) { ui.set({ leftWide: open }); return; }
  const key: keyof UiState = name === 'left' ? 'leftOpen' : 'rightOpen';
  if (ui.get()[key] === open) return;
  ui.set({ [key]: open } as Partial<UiState>);
  if (save) persist(name, open);
}

export const togglePanel = (name: 'left' | 'right') => setPanel(name, !(name === 'left' ? leftShown() : ui.get().rightOpen));

let closeWide: () => void = () => undefined;
/** Редактор закрывает страница сайта: она спросит о несохранённом и проиграет уход. */
export const setWideCloser = (fn: () => void) => { closeWide = fn; };

/** «Назад» из редактора - выход из него, а не прошлый экран приложения. */
export function leaveWide(): boolean {
  if (ui.get().leftWide === null) return false;
  closeWide();
  return true;
}

/** Редактор открылся на всю ширину: меню уезжает. Закрылся - меню такое, каким было. */
export function setWide(wide: boolean): void {
  if ((ui.get().leftWide !== null) !== wide) ui.set({ leftWide: wide ? false : null });
}
