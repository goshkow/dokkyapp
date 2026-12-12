/**
 * Переход между блоками правой панели и их настройкой: блоки съезжаются под первый, рамка настройки вырастает на их месте.
 * Обратно рамка складывается до высоты блока, и блоки разъезжаются по местам.
 */
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { kickGlass } from '../../lib/glass';
import { reducedMotion } from '../../lib/motion';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const FOLD_MS = 260;
const UNFOLD_MS = 340;

const blocks = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>(':scope > .inspector-card')];
const inner = (node: HTMLElement) => [...node.children] as HTMLElement[];

export function usePanelFold(box: RefObject<HTMLElement | null>) {
  const [setup, setSetup] = useState(false);
  const busy = useRef(false);
  /** Высота, с которой новая сторона начинает разворачиваться; null - переход без движения. */
  const from = useRef<number | null>(null);

  const toggle = useCallback((next: boolean) => {
    const node = box.current;
    if (busy.current) return;
    const cards = node ? blocks(node) : [];
    const first = cards[0];
    if (!first || reducedMotion() || typeof first.animate !== 'function') { setSetup(next); return; }
    busy.current = true;
    const timing = { duration: FOLD_MS, easing: EASE, fill: 'forwards' as const };
    const height = next ? Math.max(...cards.map((card) => card.offsetHeight)) : 40;
    const moves = next
      ? cards.flatMap((card, index) => [
        ...(index ? [card.animate([{ transform: 'translateY(0px)' }, { transform: `translateY(${first.offsetTop - card.offsetTop}px)` }], timing)] : []),
        ...inner(card).map((part) => part.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, duration: FOLD_MS * 0.7 })),
      ])
      : [
        first.animate([{ height: `${first.offsetHeight}px`, flex: 'none', overflow: 'hidden' }, { height: `${height}px`, flex: 'none', overflow: 'hidden' }], timing),
        ...inner(first).map((part) => part.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, duration: FOLD_MS * 0.6 })),
      ];
    kickGlass();
    const done = () => {
      from.current = height;
      setSetup(next);
    };
    // свёрнутое окно останавливает анимации: переход всё равно должен закончиться
    const late = new Promise((resolve) => { window.setTimeout(resolve, FOLD_MS + 200); });
    void Promise.race([Promise.allSettled(moves.map((move) => move.finished)), late]).then(done);
  }, [box]);

  useLayoutEffect(() => {
    const start = from.current;
    const node = box.current;
    from.current = null;
    busy.current = false;
    if (start === null || !node) return;
    const cards = blocks(node);
    const first = cards[0];
    if (!first) return;
    if (setup) {
      first.animate([{ height: `${start}px`, flex: 'none', overflow: 'hidden' }, { height: `${first.offsetHeight}px`, flex: 'none', overflow: 'hidden' }], { duration: UNFOLD_MS, easing: EASE });
    } else {
      for (const card of cards.slice(1)) {
        card.animate([{ transform: `translateY(${first.offsetTop - card.offsetTop}px)` }, { transform: 'translateY(0px)' }], { duration: UNFOLD_MS, easing: EASE });
      }
    }
    for (const part of cards.flatMap(inner)) part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: UNFOLD_MS * 0.8, easing: 'ease' });
    kickGlass();
  }, [setup, box]);

  return { setup, toggle };
}
