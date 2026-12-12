import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({ scope: 'chat' }));
const switchScope = vi.hoisted(() => vi.fn());
vi.mock('../../state/ui', () => ({ useUi: (select: (state: unknown) => unknown) => select(ui) }));
vi.mock('../../state/remote', () => ({ switchScope }));
vi.mock('../../state/overlay', () => ({ guarded: (run: () => void) => run }));
vi.mock('../../lib/motion', () => ({ reducedMotion: () => true }));

import { layout, ModeSwitch, WIDTH } from './ModeSwitch';

const checked = () => screen.getAllByRole('radio').find((node) => node.getAttribute('aria-checked') === 'true')?.getAttribute('aria-label');
const capsule = () => screen.getByRole('radiogroup').style.getPropertyValue('--cap-left');

beforeEach(() => {
  vi.useFakeTimers();
  ui.scope = 'chat';
  switchScope.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('обе половины одинаковы, а за дорожку капсула не выходит', () => {
  const chat = layout(2, 68);
  const code = layout(32, 98);
  expect(chat.right - chat.left).toBe(code.right - code.left);
  // значок стоит на одном расстоянии от края своей половины в обоих режимах
  expect(chat.chat - chat.left).toBe(code.code - code.left);
  expect(chat.code - chat.right).toBe(code.chat - 2);
  expect(layout(-6, 60).left).toBe(2);
  expect(layout(40, 108).right).toBe(WIDTH - 2);
});

it('выбор виден сразу, нажатие на выбранный режим ничего не делает', () => {
  render(<ModeSwitch />);
  expect(checked()).toBe('Чат');
  fireEvent.click(screen.getByRole('radio', { name: 'Чат' }));
  expect(switchScope).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'Код' }));
  expect(switchScope).toHaveBeenCalledWith('development');
  expect(checked()).toBe('Код');
  expect(capsule()).toBe('32px');
});

it('режим не сменился - капсула возвращается', () => {
  render(<ModeSwitch />);
  fireEvent.click(screen.getByRole('radio', { name: 'Код' }));
  act(() => { vi.advanceTimersByTime(1000); });
  expect(checked()).toBe('Чат');
  expect(capsule()).toBe('2px');
});

it('режим, сменённый не здесь, двигает капсулу; поиск - это тоже чат', () => {
  ui.scope = 'development';
  const { rerender } = render(<ModeSwitch />);
  expect(capsule()).toBe('32px');
  ui.scope = 'search';
  rerender(<ModeSwitch />);
  expect(checked()).toBe('Чат');
  expect(capsule()).toBe('2px');
});

it('стрелки переключают и переводят фокус', () => {
  render(<ModeSwitch />);
  fireEvent.keyDown(screen.getByRole('radio', { name: 'Чат' }), { key: 'ArrowRight' });
  expect(switchScope).toHaveBeenCalledWith('development');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Код');
});
