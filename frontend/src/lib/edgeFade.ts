/**
 * Широкие блоки (таблицы, код, формулы) прокручиваются внутри колонки чата. Вместо резкой обрезки край, за который
 * уходит содержимое, плавно растворяется: сила затухания растёт вместе со сдвигом, а у самого края без «лишнего»
 * содержимого градиента нет (стили - styles/blocks.css, [data-edge-fade]).
 */
const SELECTOR = '.table-scroll, .code-block pre, .rich-math, .message-body > table';
const MAX_FADE = 36;

function update(node: HTMLElement): void {
  const room = node.scrollWidth - node.clientWidth;
  if (room < 2) {
    if (node.hasAttribute('data-edge-fade')) {
      node.removeAttribute('data-edge-fade');
      node.style.removeProperty('--fade-l');
      node.style.removeProperty('--fade-r');
    }
    return;
  }
  const left = Math.min(MAX_FADE, Math.max(0, node.scrollLeft));
  const right = Math.min(MAX_FADE, Math.max(0, room - node.scrollLeft));
  node.setAttribute('data-edge-fade', '');
  node.style.setProperty('--fade-l', `${left.toFixed(1)}px`);
  node.style.setProperty('--fade-r', `${right.toFixed(1)}px`);
}

export function initEdgeFade(): void {
  let frame = 0;
  const pending = new Set<HTMLElement>();
  const flush = () => {
    frame = 0;
    for (const node of pending) {
      if (node.isConnected) update(node);
      else resize.unobserve(node);
    }
    pending.clear();
  };
  const schedule = (node: HTMLElement) => {
    pending.add(node);
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) schedule(entry.target as HTMLElement);
  });
  const watch = (node: HTMLElement) => {
    resize.observe(node);
    schedule(node);
  };
  // При потоковом ответе и вводе текста не обходим заново код и таблицы всей переписки.
  new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const block = target?.closest<HTMLElement>(SELECTOR);
      if (block) schedule(block);
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(SELECTOR)) watch(node);
        if (node.childElementCount) node.querySelectorAll<HTMLElement>(SELECTOR).forEach(watch);
      }
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  // scroll не всплывает, но ловится на стадии перехвата
  document.addEventListener('scroll', (event) => {
    const node = event.target;
    if (node instanceof HTMLElement && node.matches(SELECTOR)) update(node);
  }, { capture: true, passive: true });
  document.querySelectorAll<HTMLElement>(SELECTOR).forEach(watch);
}
