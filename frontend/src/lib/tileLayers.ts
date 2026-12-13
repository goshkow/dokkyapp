/**
 * Слои страницы над блоками в нативном стекле (поле ввода и таблетки). Стекло лежит выше страницы, поэтому меню или
 * карточка, которые заходят на поле, спрятались бы под ним. Пока они пересекаются, хост держит стекло ниже страницы:
 * слой ложится поверх, а незакрытая часть поля остаётся на виду.
 */
const FLOATING = '.popover, .plan-tip, .composer-suggest, .message-rail-card.is-visible, .toast-stack > *';
const CONTENT = '[data-glass="composer"], [data-glass="pill"], [data-glass="mode"], [data-glass="product"]';

const crosses = (a: DOMRect, b: DOMRect): boolean => a.width > 0 && b.width > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export const hasFloating = (): boolean => document.querySelector(FLOATING) !== null;

export function coversContent(): boolean {
  const layers = [...document.querySelectorAll<HTMLElement>(FLOATING)].filter((node) => node.checkVisibility());
  if (!layers.length) return false;
  const blocks = [...document.querySelectorAll<HTMLElement>(CONTENT)].filter((node) => node.checkVisibility()).map((node) => node.getBoundingClientRect());
  return layers.some((layer) => {
    const box = layer.getBoundingClientRect();
    return blocks.some((block) => crosses(box, block));
  });
}

/** Плитка левого меню: отступ от края окна и скругление те же, что в macos_tiles.py. */
const MENU_GAP = 8;
const MENU_RADIUS = 22;
export function menuTile(): { x: number; y: number; w: number; h: number; r: number; o: number } | null {
  const width = document.getElementById('main')?.getBoundingClientRect().left ?? 0;
  if (width < 4 * MENU_GAP) return null;
  return { x: MENU_GAP, y: MENU_GAP, w: Math.round(width) - 2 * MENU_GAP, h: window.innerHeight - 2 * MENU_GAP, r: MENU_RADIUS, o: 1 };
}
