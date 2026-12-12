/**
 * Перестановка перетаскиванием или Alt+стрелками: блоки правой панели, разделы, проекты и чаты левого меню.
 * Контейнеру нужен position: relative, от него считаются места элементов.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { guarded } from '../state/overlay';
import { ui } from '../state/ui';
import { kickGlass } from './glass';

const THRESHOLD = 5;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';

/**
 * Поставить блок на место slot среди видимых блоков. Скрытые (обзорные при открытом блоке)
 * остаются рядом со своими соседями, а не уезжают в конец.
 */
export function placeCard<T extends string>(order: readonly T[], name: T, slot: number, visible: (name: T) => boolean): T[] {
  const rest = order.filter((item) => item !== name);
  const shown = rest.filter(visible);
  const next = [...rest];
  if (!shown.length) return [...order];
  const clamped = Math.max(0, Math.min(slot, shown.length));
  const at = clamped < shown.length ? next.indexOf(shown[clamped] as T) : next.indexOf(shown[shown.length - 1] as T) + 1;
  next.splice(at, 0, name);
  return next;
}

/** Сколько нужно зайти на соседа, чтобы поменяться с ним местами: половина высокого блока была бы слишком далеко. */
const SWAP_DEPTH = 32;
/** Разворот считается только после такого сдвига, иначе дрожание руки меняло бы блоки туда-обратно. */
const TURN = 4;

/**
 * Новое место перетаскиваемого блока среди остальных. Решает зашедший на соседа край блока, а не центры:
 * поэтому менять местами одинаково быстро и низкие блоки, и развёрнутые на весь экран.
 */
export function dragSlot(slot: number, direction: -1 | 0 | 1, top: number, height: number, others: readonly { top: number; height: number }[]): number {
  let next = slot;
  if (direction < 0) {
    while (next > 0) {
      const other = others[next - 1] as { top: number; height: number };
      if (top >= other.top + other.height - Math.min(other.height / 2, SWAP_DEPTH)) break;
      next -= 1;
    }
  } else if (direction > 0) {
    while (next < others.length) {
      const other = others[next] as { top: number; height: number };
      if (top + height <= other.top + Math.min(other.height / 2, SWAP_DEPTH)) break;
      next += 1;
    }
  }
  return next;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, index) => item === b[index]);

interface Drag<T> { name: T; pointer: number; startY: number; startTop: number; grab: number; moved: boolean; before: T[]; lastY: number; direction: -1 | 0 | 1 }

/** Элементы в порядке перестановки. Список мог обновиться посреди перетаскивания: нового не теряем, пропавшее не рисуем. */
export function inOrder<T extends { id: number | string }>(items: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...items].sort((a, b) => (rank.get(String(a.id)) ?? -1) - (rank.get(String(b.id)) ?? -1));
}

/** Фокус возвращается на то, за что элемент двигали: сам заголовок или кнопку в нём. */
function focusHandle(node: HTMLElement | undefined, handle: string): void {
  const head = node?.querySelector<HTMLElement>(handle);
  (head?.matches('button') ? head : head?.querySelector<HTMLElement>('button') ?? head)?.focus();
}

/** У края прокручиваемой области список подлистывается вслед за курсором. */
const EDGE = 34;
function nudge(box: HTMLElement, y: number): void {
  const scroller = box.closest<HTMLElement>('.sidebar-scroll');
  if (!scroller) return;
  const { top, bottom } = scroller.getBoundingClientRect();
  if (y < top + EDGE) scroller.scrollTop -= 10;
  else if (y > bottom - EDGE) scroller.scrollTop += 10;
}

export interface ReorderOptions<T extends string> {
  /** Сохранённый порядок всех элементов, вместе со скрытыми. */
  stored: T[];
  hidden?: (name: T) => boolean;
  /** Прямой потомок контейнера, который едет целиком; его имя лежит в data-атрибуте attr. */
  item: string;
  attr: string;
  /** Часть элемента, за которую его берут. */
  handle: string;
  save: (next: T[]) => void | Promise<void>;
  disabled?: boolean;
}

/** Перетаскивание с FLIP-анимацией: соседи едут через element.animate, стекло под ними следует сдвигу. */
export function useReorder<T extends string>({ stored, hidden = () => false, item, attr, handle, save, disabled = false }: ReorderOptions<T>) {
  const [local, setLocal] = useState<T[] | null>(null);
  const order = local ?? stored;
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag<T> | null>(null);
  const tops = useRef<Map<string, number> | null>(null);
  const refocus = useRef<T | null>(null);
  const droppedAt = useRef(0);
  const escape = useRef<((event: globalThis.KeyboardEvent) => void) | null>(null);
  const [dragging, setDragging] = useState<T | null>(null);

  // сохранённый порядок догнал локальный: дальше снова показываем настройки
  const storedKey = stored.join();
  useEffect(() => {
    if (local && !drag.current && same(local, stored)) setLocal(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedKey, local, dragging]);

  const cards = () => [...(box.current?.querySelectorAll<HTMLElement>(`:scope > ${item}`) ?? [])];
  const cardOf = (name: string) => cards().find((node) => node.dataset[attr] === name);
  const reduced = () => ui.get().motion === 'reduced';

  /** Запомнить видимое положение блоков (со сдвигом идущих анимаций) до перестановки, чтобы после неё доиграть движение. */
  const remember = () => {
    const top = box.current?.getBoundingClientRect().top ?? 0;
    tops.current = new Map(cards().map((node) => [node.dataset[attr] ?? '', node.getBoundingClientRect().top - top]));
  };

  const follow = () => {
    const current = drag.current;
    const node = current && cardOf(current.name);
    if (!current || !node) return;
    node.style.transform = `translateY(${current.pointer - current.startY - (node.offsetTop - current.startTop)}px)`;
  };

  useLayoutEffect(() => {
    const before = tops.current;
    tops.current = null;
    if (before) {
      for (const node of cards()) {
        const name = node.dataset[attr] ?? '';
        if (name === drag.current?.name) continue;
        const shift = (before.get(name) ?? node.offsetTop) - node.offsetTop;
        if (!shift || reduced()) continue;
        node.animate([{ transform: `translateY(${shift}px)` }, { transform: 'translateY(0px)' }], { duration: 220, easing: EASE });
      }
      follow();
      kickGlass();
    }
    if (refocus.current) {
      focusHandle(cardOf(refocus.current), handle);
      refocus.current = null;
    }
  });

  const saveRef = useRef(save);
  saveRef.current = save;
  const commit = useCallback((next: T[], previous: T[]) => {
    if (same(next, previous)) return;
    setLocal(next);
    void guarded(async () => {
      try {
        await saveRef.current(next);
      } catch (error) {
        remember();
        setLocal(null);
        throw error;
      }
    })();
  }, []);

  const finish = (cancel: boolean) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (escape.current) window.removeEventListener('keydown', escape.current, true);
    escape.current = null;
    setDragging(null);
    const node = cardOf(current.name);
    if (!current.moved) return;
    droppedAt.current = performance.now();
    if (cancel) {
      // блок едет на старое место из-под курсора вместе с соседями
      remember();
      if (node) node.style.transform = '';
      setLocal(current.before);
    } else {
      if (node) {
        const offset = node.getBoundingClientRect().top;
        node.style.transform = '';
        const shift = offset - node.getBoundingClientRect().top;
        if (shift && !reduced()) node.animate([{ transform: `translateY(${shift}px)` }, { transform: 'translateY(0px)' }], { duration: 200, easing: EASE });
      }
      commit(order, current.before);
    }
    kickGlass();
  };

  const latest = useRef(finish);
  latest.current = finish;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || drag.current) return;
    const head = (event.target as Element).closest(handle);
    const node = head?.closest<HTMLElement>(item);
    const name = node?.dataset[attr] as T | undefined;
    // вложенные списки: за свой заголовок элемент берёт только его собственный контейнер
    if (!head || !node || !name || node.parentElement !== box.current || hidden(name)) return;
    drag.current = { name, pointer: event.clientY, startY: event.clientY, startTop: node.offsetTop, grab: event.clientY - node.getBoundingClientRect().top, moved: false, before: order, lastY: event.clientY, direction: 0 };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    current.pointer = event.clientY;
    if (!current.moved) {
      if (Math.abs(event.clientY - current.startY) < THRESHOLD) return;
      current.moved = true;
      box.current?.setPointerCapture(event.pointerId);
      escape.current = (key) => {
        if (key.key !== 'Escape') return;
        key.preventDefault();
        key.stopPropagation();
        latest.current(true);
      };
      window.addEventListener('keydown', escape.current, true);
      setDragging(current.name);
    }
    const node = cardOf(current.name);
    if (!node || !box.current) return;
    nudge(box.current, event.clientY);
    if (Math.abs(event.clientY - current.lastY) >= TURN) {
      current.direction = event.clientY > current.lastY ? 1 : -1;
      current.lastY = event.clientY;
    }
    const top = event.clientY - box.current.getBoundingClientRect().top + box.current.scrollTop - current.grab;
    const others = cards().filter((other) => other !== node && !hidden(other.dataset[attr] as T));
    const slot = dragSlot(others.filter((other) => other.offsetTop < node.offsetTop).length, current.direction, top, node.offsetHeight, others.map((other) => ({ top: other.offsetTop, height: other.offsetHeight })));
    const next = placeCard(order, current.name, slot, (name) => !hidden(name));
    if (!same(next, order)) {
      remember();
      setLocal(next);
    } else follow();
    kickGlass();
  };

  const onPointerUp = () => finish(false);

  /** Клик, которым закончилось перетаскивание, не должен раскрывать блок. */
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    // click приходит сразу за pointerup, но не обязательно в той же задаче
    if (performance.now() - droppedAt.current > 400) return;
    droppedAt.current = 0;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    const node = (event.target as Element).closest(handle)?.closest<HTMLElement>(item);
    const name = node?.dataset[attr] as T | undefined;
    if (!name || node?.parentElement !== box.current || drag.current) return;
    event.preventDefault();
    const shown = order.filter((item) => item !== name && !hidden(item));
    const slot = order.filter((item) => !hidden(item)).indexOf(name) + (event.key === 'ArrowUp' ? -1 : 1);
    if (slot < 0 || slot > shown.length) return;
    remember();
    refocus.current = name;
    commit(placeCard(order, name, slot, (item) => !hidden(item)), order);
  };

  return {
    order,
    dragging,
    box,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: () => finish(true), onClickCapture, onKeyDown },
  };
}
