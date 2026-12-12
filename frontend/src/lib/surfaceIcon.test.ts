import { describe, expect, it } from 'vitest';
import { surfaceIconMarkup } from './surfaceIcon';

const data = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

describe('иконки сайта', () => {
  it('остаётся SVG с фигурами и currentColor', () => {
    const markup = surfaceIconMarkup(data('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 4h16"/></svg>'));
    expect(markup.startsWith('<svg')).toBe(true);
    expect(markup).toContain('stroke="currentColor"');
    expect(markup).toContain('<path d="M4 4h16"');
  });

  it('скрипты, ссылки и чужие ресурсы вычищаются', () => {
    const markup = surfaceIconMarkup(data('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><a href="https://evil.example"><path d="M0 0"/></a><image href="https://evil.example/x.png"/><use href="#x"/><path style="fill:red" d="M1 1"/></svg>'));
    expect(markup).not.toMatch(/script|onload|href|image|<use|style=/i);
  });

  it('не SVG и битый адрес не рисуются', () => {
    expect(surfaceIconMarkup(data('<div>x</div>'))).toBe('');
    expect(surfaceIconMarkup('data:image/svg+xml;charset=utf-8,%E0%A4%A')).toBe('');
    expect(surfaceIconMarkup('https://evil.example/icon.svg')).toBe('');
    expect(surfaceIconMarkup('')).toBe('');
  });
});
