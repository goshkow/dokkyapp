import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown, markdownHooks } from './markdown';

const BLOCK = 'До блока\n\n```openui-lang\nroot = Card([a])\na = TextContent("x")\n```\n\nПосле блока';

afterEach(() => {
  delete window.DokkyOpenUI;
  markdownHooks.viewsEnabled = undefined;
  document.head.querySelectorAll('script, link[data-dokky-ui]').forEach((node) => node.remove());
});

describe('блоки OpenUI в ответе режима кода', () => {
  it('пока хост не загружен, код блока не показывается текстом и хост начинает грузиться', () => {
    markdownHooks.viewsEnabled = () => true;
    const target = document.createElement('div');
    renderMarkdown(target, BLOCK);
    expect(target.textContent).not.toContain('root = Card');
    expect(target.querySelector('.dv-pending')).not.toBeNull();
    expect(target.textContent).toContain('После блока');
    expect(document.head.querySelector('script[src$="dokky-ui/adaptive-ui.js"]')).not.toBeNull();
  });

  it('блок живёт у постоянного узла и встаёт в своё место после разбора', () => {
    markdownHooks.viewsEnabled = () => true;
    const island = document.createElement('div');
    island.className = 'ou-island';
    const prepare = vi.fn((_owner: HTMLElement, source: string) => source.replace(/```openui-lang[\s\S]*?```/, '\n\n@@OU0@@\n\n'));
    window.DokkyOpenUI = {
      prepareMarkdown: prepare,
      placeHosts: (draft) => draft.querySelectorAll('p').forEach((p) => {
        if (p.textContent?.trim() !== '@@OU0@@') return;
        const host = document.createElement('div');
        host.className = 'ou-host';
        p.replaceWith(host);
      }),
      attach: (target) => target.querySelector('.ou-host')?.append(island),
    };
    const owner = document.createElement('div');
    const draft = document.createElement('div');
    renderMarkdown(draft, BLOCK, true, { owner });
    // черновик для сверки: блок прикрепляет вызывающий, к постоянному узлу
    expect(prepare.mock.calls[0]![0]).toBe(owner);
    expect(draft.querySelector('.ou-host')?.children.length).toBe(0);
    renderMarkdown(owner, BLOCK);
    expect(owner.querySelector('.ou-host > .ou-island')).toBe(island);
    expect(owner.textContent).not.toContain('@@OU0@@');
  });

  it('в файлах проекта и вне режима кода фрагмент остаётся кодом', () => {
    markdownHooks.viewsEnabled = () => false;
    const target = document.createElement('div');
    renderMarkdown(target, BLOCK);
    expect(target.querySelector('pre code')?.textContent).toContain('root = Card');
  });
});
