const ITEMS = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="option"]';

function availableItems(menu: HTMLElement, selector = ITEMS) {
  return [...menu.querySelectorAll<HTMLElement>(selector)].filter(
    (item) => !item.matches(':disabled, [aria-disabled="true"]') && !item.closest('[hidden], [inert]'),
  );
}

function focusItem(item: HTMLElement) {
  item.focus({ preventScroll: true });
  item.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
}

export function focusMenuStart(menu: HTMLElement) {
  const [search] = availableItems(menu, 'input:not([type]), input[type="text"], input[type="search"]');
  const items = availableItems(menu);
  // список селекторов в querySelector вернул бы первый пункт по порядку в DOM, даже если выбран последний
  const target = search ?? items.find((item) => item.getAttribute('aria-selected') === 'true') ?? items[0];
  if (target) focusItem(target);
}

/** Стрелки, Home, End и поиск пункта по первой букве внутри меню; true - клавиша обработана. */
export function moveMenuFocus(event: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault(): void }, menu: HTMLElement | null): boolean {
  if (!menu) return false;
  const items = availableItems(menu);
  if (!items.length) return false;
  const index = items.indexOf(document.activeElement as HTMLElement);
  let next: HTMLElement | undefined;
  if (event.key === 'ArrowDown') next = items[(index + 1) % items.length];
  else if (event.key === 'ArrowUp') next = index <= 0 ? items.at(-1) : items[index - 1];
  else if (event.key === 'Home') next = items[0];
  else if (event.key === 'End') next = items.at(-1);
  else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && event.key !== ' ') {
    next = items.find((item) => item.textContent?.trim().toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()));
  }
  if (!next) return false;
  event.preventDefault();
  focusItem(next);
  return true;
}
