import { useLayoutEffect, type RefObject } from 'react';

/** Отмечает, что у прокручиваемого блока есть содержимое выше и ниже: край с таким содержимым тает (.fade-scroll). */
export function markEdges(node: HTMLElement): number {
  const rest = node.scrollHeight - node.clientHeight - node.scrollTop;
  node.classList.toggle('above', node.scrollTop > 1);
  node.classList.toggle('below', rest > 1);
  return rest;
}

export function useScrollFade(ref: RefObject<HTMLElement | null>, key?: unknown): void {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const update = () => { markEdges(node); };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(node);
    node.addEventListener('scroll', update, { passive: true });
    update();
    return () => { observer?.disconnect(); node.removeEventListener('scroll', update); };
  }, [ref, key]);
}
