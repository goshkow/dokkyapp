/**
 * Порядок блоков правой панели: блоки переставляют перетаскиванием за заголовок или Alt+стрелками.
 * Порядок хранится в настройках, поэтому одинаков в главном виде и в плитке.
 */
import { mergeOrder } from '../../lib/order';
import { placeCard, dragSlot, useReorder } from '../../lib/reorder';
import { useData } from '../../state/data';
import { saveInspectorOrder } from '../../state/remote';

export { dragSlot, placeCard };

export const CARD_ORDER = ['environment', 'context', 'diff', 'files', 'map', 'quality', 'browser', 'plan', 'executors'] as const;
export type CardName = (typeof CARD_ORDER)[number];

/** Сохранённый порядок без неизвестных и повторов; новые блоки встают на свои места по умолчанию. */
export const normalizeOrder = (saved: readonly unknown[] | null | undefined): CardName[] => mergeOrder(saved, CARD_ORDER);

export function useCardOrder(hidden: (name: CardName) => boolean) {
  const saved = useData((s) => s.settings.inspector_order);
  return useReorder<CardName>({ stored: normalizeOrder(saved), hidden, item: '.inspector-card[data-card]', attr: 'card', handle: '.card-head', save: saveInspectorOrder });
}
