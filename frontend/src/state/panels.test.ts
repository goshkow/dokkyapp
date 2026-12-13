import { afterEach, describe, expect, it, vi } from 'vitest';
import { leaveWide, setPanel, setPanelPersistence, setWide, setWideCloser, togglePanel } from './panels';
import { leftShown, ui } from './ui';

afterEach(() => {
  setPanelPersistence(() => undefined);
  setWideCloser(() => undefined);
  ui.set({ leftOpen: true, leftWide: null });
});

describe('левое меню при редакторе на всю ширину', () => {
  it('уезжает и возвращается таким, каким было', () => {
    setWide(true);
    expect(leftShown()).toBe(false);
    setWide(false);
    expect(leftShown()).toBe(true);
    ui.set({ leftOpen: false });
    setWide(true);
    setWide(false);
    expect(leftShown()).toBe(false);
  });

  it('открытое поверх редактора не запоминается', () => {
    const save = vi.fn();
    setPanelPersistence(save);
    ui.set({ leftOpen: false });
    setWide(true);
    togglePanel('left');
    expect(leftShown()).toBe(true);
    // редактор сообщает о себе повторно: меню, открытое человеком, остаётся
    setWide(true);
    expect(leftShown()).toBe(true);
    setWide(false);
    expect(leftShown()).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it('настройки, пришедшие во время редактора, меняют обычное меню, а не это', () => {
    setWide(true);
    setPanel('left', false, false);
    expect(ui.get().leftOpen).toBe(false);
    expect(leftShown()).toBe(false);
  });

  it('«Назад» закрывает редактор, а без него идёт обычным путём', () => {
    const close = vi.fn();
    setWideCloser(close);
    expect(leaveWide()).toBe(false);
    setWide(true);
    expect(leaveWide()).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });
});
