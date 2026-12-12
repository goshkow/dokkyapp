import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Globe } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultSettings } from '../../lib/types';
import { data } from '../../state/data';
import { CARD_ORDER, type CardName } from './cardOrder';
import { cardShow, cardVisible, PanelSetup } from './PanelSetup';

const save = vi.hoisted(() => vi.fn());
vi.mock('../../state/remote', () => ({ saveInspectorCards: save }));
const titles = Object.fromEntries(CARD_ORDER.map((name) => [name, { title: name, icon: Globe }])) as Record<CardName, { title: string; icon: typeof Globe }>;

beforeEach(() => {
  save.mockReset().mockResolvedValue(undefined);
  data.set({ settings: { ...defaultSettings, inspector_cards: { map: 'off' } } });
});
afterEach(cleanup);

it('по умолчанию блок виден всегда, динамический - только когда нужен, открытый - в любом режиме', () => {
  expect(cardShow({}, 'quality')).toBe('on');
  expect(cardVisible('on', false, false)).toBe(true);
  expect(cardVisible('auto', false, false)).toBe(false);
  expect(cardVisible('auto', true, false)).toBe(true);
  expect(cardVisible('off', true, false)).toBe(false);
  expect(cardVisible('off', false, true)).toBe(true);
});

it('выбор сохраняется, а «всегда» убирает запись из настроек', async () => {
  render(<PanelSetup order={CARD_ORDER} titles={titles} onDone={() => undefined} />);
  const pick = (card: string, mode: string) => screen.getByRole('radiogroup', { name: card }).querySelector(`[aria-label="${mode}"]`) as HTMLElement;
  await act(async () => { fireEvent.click(pick('browser', 'Показывать, когда используется')); });
  expect(save).toHaveBeenLastCalledWith({ map: 'off', browser: 'auto' });
  await act(async () => { fireEvent.click(pick('map', 'Показывать всегда')); });
  expect(save).toHaveBeenLastCalledWith({});
});
