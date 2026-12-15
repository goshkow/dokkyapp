// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatTitle } from './ChatTitle';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let box: HTMLElement;
const show = (id: string, title: string) => act(() => root.render(<ChatTitle id={id} title={title} />));
const letters = () => box.querySelectorAll('.title-letter').length;

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia = (() => ({ matches: false })) as never;
  box = document.createElement('div');
  root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

it('проявляет по буквам название, пришедшее вместо «Новый чат», один раз', () => {
  show('1', 'Новый чат');
  expect(letters()).toBe(0);
  show('1', 'Тест');
  expect(letters()).toBe(4);
  expect(box.textContent).toBe('Тест');
  act(() => { vi.advanceTimersByTime(2000); });
  expect(letters()).toBe(0);
  show('1', 'Другое имя');
  expect(letters()).toBe(0);
  // повторный откат к «Новый чат» и возврат названия не запускают анимацию заново
  show('1', 'Новый чат');
  show('1', 'Другое имя');
  expect(letters()).toBe(0);
});

it('не анимирует готовое название и переход в другой чат', () => {
  show('1', 'Готовое');
  expect(letters()).toBe(0);
  show('1', 'Новый чат');
  show('2', 'Чужое название');
  expect(letters()).toBe(0);
});
