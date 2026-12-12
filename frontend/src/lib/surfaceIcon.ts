/* Иконки разделов, чатов и режимов сайта приходят SVG в data: URL. Рисуются настоящим SVG, а не CSS-маской:
   если WebKit не смог разобрать маску, он показывает элемент без неё - сплошным квадратом. */
import DOMPurify from 'dompurify';

const PREFIX = 'data:image/svg+xml;charset=utf-8,';
const LIMIT = 300;
const cache = new Map<string, string>();

/** Очищенная разметка <svg> из data: URL сайта; пустая строка - иконку показывать нечем. */
export function surfaceIconMarkup(icon: string): string {
  if (!icon.startsWith(PREFIX)) return '';
  const known = cache.get(icon);
  if (known !== undefined) return known;
  let source = '';
  try {
    source = decodeURIComponent(icon.slice(PREFIX.length));
  } catch {
    source = '';
  }
  // только фигуры: без ссылок, стилей, картинок и чужих документов внутри
  const clean = source
    ? DOMPurify.sanitize(source, {
      USE_PROFILES: { svg: true },
      FORBID_TAGS: ['style', 'image', 'use', 'a', 'foreignObject', 'script'],
      FORBID_ATTR: ['href', 'xlink:href', 'style', 'class', 'id'],
    }).trim()
    : '';
  const markup = /^<svg[\s>]/i.test(clean) ? clean : '';
  if (cache.size >= LIMIT) cache.clear();
  cache.set(icon, markup);
  return markup;
}
