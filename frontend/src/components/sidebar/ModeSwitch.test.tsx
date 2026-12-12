import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({ scope: 'chat' }));
const switchScope = vi.hoisted(() => vi.fn());
vi.mock('../../state/ui', () => ({ useUi: (select: (state: unknown) => unknown) => select(ui) }));
vi.mock('../../state/remote', () => ({ switchScope }));
vi.mock('../../state/overlay', () => ({ guarded: (run: () => void) => run }));

import { ModeSwitch } from './ModeSwitch';

const checked = () => screen.getAllByRole('radio').find((node) => node.getAttribute('aria-checked') === 'true')?.getAttribute('aria-label');
const capsule = () => screen.getByRole('radiogroup').style.getPropertyValue('--share');

beforeEach(() => {
  vi.useFakeTimers();
  ui.scope = 'chat';
  switchScope.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('выбор виден сразу, нажатие на выбранный режим ничего не делает', () => {
  render(<ModeSwitch />);
  expect(checked()).toBe('Чат');
  fireEvent.click(screen.getByRole('radio', { name: 'Чат' }));
  expect(switchScope).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'Код' }));
  expect(checked()).toBe('Код');
  expect(capsule()).toBe('1');
  // тяжёлая смена режима начинается после первого кадра капсулы
  expect(switchScope).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(50); });
  expect(switchScope).toHaveBeenCalledWith('development');
});

it('режим не сменился - капсула возвращается', () => {
  render(<ModeSwitch />);
  fireEvent.click(screen.getByRole('radio', { name: 'Код' }));
  act(() => { vi.advanceTimersByTime(1000); });
  expect(checked()).toBe('Чат');
  expect(capsule()).toBe('0');
});

it('режим, сменённый не здесь, двигает капсулу; поиск - это тоже чат', () => {
  ui.scope = 'development';
  const { rerender } = render(<ModeSwitch />);
  expect(capsule()).toBe('1');
  ui.scope = 'search';
  rerender(<ModeSwitch />);
  expect(checked()).toBe('Чат');
  expect(capsule()).toBe('0');
});

it('стрелки переключают и переводят фокус', () => {
  render(<ModeSwitch />);
  fireEvent.keyDown(screen.getByRole('radio', { name: 'Чат' }), { key: 'ArrowRight' });
  act(() => { vi.advanceTimersByTime(50); });
  expect(switchScope).toHaveBeenCalledWith('development');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Код');
});

it('капсулу можно перетащить: за край она не выходит, отпущенная дальше середины остаётся', () => {
  render(<ModeSwitch />);
  const root = screen.getByRole('radiogroup');
  root.setPointerCapture = vi.fn();
  fireEvent.pointerDown(root, { button: 0, clientX: 10, pointerId: 1 });
  fireEvent.pointerMove(root, { clientX: 28, pointerId: 1 });
  expect(Number(capsule())).toBeCloseTo(0.6);
  expect(root.hasAttribute('data-dragging')).toBe(true);
  fireEvent.pointerMove(root, { clientX: 90, pointerId: 1 });
  expect(capsule()).toBe('1');
  fireEvent.pointerUp(root, { clientX: 90, pointerId: 1 });
  expect(root.hasAttribute('data-dragging')).toBe(false);
  act(() => { vi.advanceTimersByTime(50); });
  expect(switchScope).toHaveBeenCalledWith('development');
});
