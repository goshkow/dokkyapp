/** Высота прокрутки меняется и при вставке строк, и при изменении размеров уже видимых строк. */
export function observeContentSize(container: HTMLElement, update: () => void): () => void {
  const resize = new ResizeObserver(update);
  resize.observe(container);
  for (const child of container.children) resize.observe(child);
  const changes = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.removedNodes) if (node instanceof Element) resize.unobserve(node);
      for (const node of record.addedNodes) if (node instanceof Element) resize.observe(node);
    }
    update();
  });
  changes.observe(container, { childList: true });
  return () => { changes.disconnect(); resize.disconnect(); };
}
