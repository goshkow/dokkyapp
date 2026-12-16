import { afterEach, expect, it } from 'vitest';
import { focusMenuStart, moveMenuFocus } from './menuKeys';

const menu = document.createElement('div');
afterEach(() => {
  menu.replaceChildren();
  menu.remove();
});

it('ставит фокус на выбранную опцию, пропускает скрытые и заблокированные', () => {
  document.body.append(menu);
  menu.innerHTML = `
    <button role="option">Первый</button>
    <div hidden><button role="option">Скрытый</button></div>
    <button role="option" aria-disabled="true">Недоступный</button>
    <button role="option" aria-selected="true">Текущий</button>`;
  focusMenuStart(menu);
  expect(document.activeElement?.textContent).toBe('Текущий');
  moveMenuFocus(new KeyboardEvent('keydown', { key: 'ArrowUp' }), menu);
  expect(document.activeElement?.textContent).toBe('Первый');
  menu.querySelector('button[aria-selected]')!.setAttribute('disabled', '');
  focusMenuStart(menu);
  expect(document.activeElement?.textContent).toBe('Первый');
});

it('из поля поиска стрелка вверх ведёт к последнему доступному пункту', () => {
  document.body.append(menu);
  menu.innerHTML = `
    <input type="search">
    <button role="menuitem">Один</button>
    <button role="menuitem">Два</button>
    <button role="menuitem" disabled>Три</button>`;
  focusMenuStart(menu);
  expect(document.activeElement).toBe(menu.querySelector('input'));
  moveMenuFocus(new KeyboardEvent('keydown', { key: 'ArrowUp' }), menu);
  expect(document.activeElement?.textContent).toBe('Два');
});
