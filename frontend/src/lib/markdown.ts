import { desktopLink } from './desktopLink';
import { fillCard, isFileTarget } from './answerTargets';
import DOMPurify from 'dompurify';
import { codeLanguage, highlightCode } from './codeLang';
import { marked, Marked } from 'marked';
import { renderMath } from './math';
import { renderView, VIEW_LANGUAGE, VIEW_PENDING, viewPrepare } from './dokkyView';
import { dokkyUiAttach, dokkyUiPlace, dokkyUiPrepare } from './dokkyUi';
import { richChecklist, richHydrate, richPrepare } from './rich';

/** Что нужно разметке от приложения: открыть файл проекта, ссылку и копирование. Подключается при старте. */
export interface MarkdownHooks {
  openProjectFile?: (path: string, action?: 'open' | 'choose' | 'reveal') => void;
  hasProject?: () => boolean;
  /** Пустая подпись - без всплывающего сообщения: кнопка сама показывает, что получилось. */
  copy?: (text: string, event: MouseEvent, success: string) => Promise<boolean> | void;
  /** Режим Докки (чат/поиск): картинки, видео и файлы сайта. */
  richEnabled?: () => boolean;
  /** Режим кода: наглядные блоки ```dokky-view из деталей Докки (lib/dokkyView.ts). */
  viewsEnabled?: () => boolean;
  /** Ссылка в браузерной панели рабочей области; false - панели нет, ссылка уходит в системный браузер. */
  openLink?: (href: string) => boolean;
}

export const markdownHooks: MarkdownHooks = {};

const projectMarkdown = new Marked({
  tokenizer: {
    link(src) {
      // в [C:\](C:/) обратная черта экранирует скобку Markdown
      const root = /^\[([a-z]):\\\]\(\1:\/\)/i.exec(src);
      if (!root) return false;
      const text = root[1] + ':\\';
      return { type: 'link', raw: root[0], href: root[1] + ':/', title: null, text, tokens: [{ type: 'text', raw: text, text }] };
    },
  },
  walkTokens(token) {
    // DOMPurify принимает букву диска за схему URL. Сохраняем путь без расширения списка разрешённых схем
    if (token.type === 'link' && /^[a-z]:[\\/]/i.test(token.href)) token.href = token.href.replace(':', '%3A');
  },
});

export const COPY_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

const DONE_ICON = '<svg class="done" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 10 17.5 19 7.5"/></svg>';

const copied = new WeakMap<HTMLElement, number>();
async function copyBlock(button: HTMLButtonElement, event: MouseEvent): Promise<void> {
  const text = button.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
  if (!(await markdownHooks.copy?.(text, event, ''))) return;
  const label = button.querySelector('span');
  const show = (done: boolean) => {
    button.toggleAttribute('data-done', done);
    if (label) label.textContent = done ? 'Скопировано' : 'Копировать';
  };
  show(true);
  window.clearTimeout(copied.get(button));
  copied.set(button, window.setTimeout(() => show(false), 1500));
}

const desktopHost = () => Boolean(window.koddiDesktop);

export interface RenderOptions {
  message?: unknown;
  streaming?: boolean;
  /** false - файл проекта, а не ответ: наглядные блоки из него не собираются и картинок не тянут. */
  views?: boolean;
  /** Постоянный узел сообщения, когда target - черновик для сверки: блоки OpenUI живут у него, прикрепляет вызывающий. */
  owner?: HTMLElement;
}

/** Разбирает Markdown в безопасные узлы: картинки только вложения проекта (и сайта Докки в чате), код с подсветкой и кнопкой «Копировать». */
export function renderMarkdown(target: HTMLElement, source: string, highlight = true, options: RenderOptions = {}): void {
  const rich = Boolean(markdownHooks.richEnabled?.());
  const views = options.views !== false && Boolean(markdownHooks.viewsEnabled?.());
  const owner = options.owner ?? target;
  const cards: string[] = [];
  if (views) source = source.replace(/^```openui(?:-lang)?\s*\nroot = Attachment\(("(?:[^"\\]|\\.)*")\)\s*\n```[ \t]*$/gm, (_, quoted: string) => {
    try {
      const path = JSON.parse(quoted);
      if (typeof path === 'string' && path && !/[\x00-\x1f]/.test(path)) return `[Открыть](#dokky-attachment-${cards.push(path)})`;
    } catch { /* незаконченный блок */ }
    return _;
  });
  const text = views
    ? dokkyUiPrepare(owner, viewPrepare(String(source ?? ''), Boolean(options.streaming)), Boolean(options.streaming))
    : String(source ?? '');
  const project = markdownHooks.hasProject?.();
  const parser = project ? projectMarkdown : marked;
  const parsed = parser.parse(rich ? richPrepare(text, { streaming: options.streaming }) : text, { gfm: true, breaks: false, async: false }) as string;
  const fragment = DOMPurify.sanitize(rich ? richChecklist(parsed) : parsed, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'iframe', 'form', 'input'],
    FORBID_ATTR: ['style'],
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as DocumentFragment;
  if (views) dokkyUiPlace(fragment);

  fragment.querySelectorAll('img').forEach((image) => {
    const src = image.getAttribute('src') ?? '';
    // картинки сайта и внешние адреса обрабатывает richHydrate, остальное не показывается
    if (rich && (src.startsWith('/__rich__/') || /^https?:\/\//i.test(src))) return;
    if (!/^\/api\/attachments\/\d+\/content$/.test(src)) image.remove();
  });
  target.replaceChildren(fragment);

  target.querySelectorAll('a').forEach((link) => {
    let href = link.getAttribute('href') ?? '';
    const card = cards[Number(/^#dokky-attachment-(\d+)$/.exec(href)?.[1]) - 1];
    if (card) {
      fillCard(link, card);
      href = card;
    }
    if (project && /^[\\/]{2}/.test(href)) {
      link.removeAttribute('href');
      return;
    }
    if (project && isFileTarget(href)) {
      let path = href;
      try { if (!card) path = decodeURIComponent(href); } catch { link.removeAttribute('href'); return; }
      if (/^[\\/]{2}/.test(path)) { link.removeAttribute('href'); return; }
      // меню по правой кнопке собирает ContextMenu по этому пути
      link.dataset.target = path;
      link.removeAttribute('href');
      link.tabIndex = 0;
      link.setAttribute('role', 'link');
      link.onclick = (event) => { event.preventDefault(); markdownHooks.openProjectFile?.(path); };
      link.onkeydown = (event) => { if (event.key === 'Enter') link.click(); };
      link.title = path;
      return;
    } else if (desktopHost() && /^https?:\/\//i.test(href)) {
      link.onclick = (event) => {
        event.preventDefault();
        // в режиме кода ссылка открывается во вкладке браузера рабочей области, с ⌘/Ctrl - в системном браузере
        if (!(event.metaKey || event.ctrlKey) && markdownHooks.openLink?.(href)) return;
        desktopLink(`koddi://open-url?url=${encodeURIComponent(href)}`);
      };
    }
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  });

  target.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    if (!code) return;
    const language = /language-([^\s]+)/.exec(code.className)?.[1] ?? null;
    if (views && language === VIEW_PENDING) {
      const pending = document.createElement('div');
      pending.className = 'dv-pending';
      pending.setAttribute('role', 'status');
      pending.textContent = 'Собираю наглядный блок…';
      pre.replaceWith(pending);
      return;
    }
    if (views && language === VIEW_LANGUAGE) {
      const view = renderView(code.textContent ?? '');
      if (view) { pre.replaceWith(view); return; }
    }
    const source = code.textContent ?? '';
    const known = codeLanguage(language, source, highlight && !options.streaming);
    const painted = highlight && known.name ? highlightCode(source, known.name) : null;
    if (painted !== null) code.innerHTML = painted;
    const container = document.createElement('div');
    container.className = 'code-block';
    const head = document.createElement('div');
    head.className = 'code-head';
    const label = document.createElement('span');
    label.textContent = known.label;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-copy';
    button.setAttribute('aria-label', 'Скопировать код');
    button.innerHTML = `${COPY_ICON}${DONE_ICON}<span>Копировать</span>`;
    button.onclick = (event) => void copyBlock(button, event);
    head.append(label, button);
    pre.replaceWith(container);
    container.append(head, pre);
  });

  target.querySelectorAll('table').forEach((table) => {
    const wrapper = document.createElement('div');
    wrapper.className = 'table-scroll';
    table.replaceWith(wrapper);
    wrapper.append(table);
  });
  if (rich) {
    richHydrate(target, options);
    void renderMath(target);
  }
  if (views && owner === target) dokkyUiAttach(target);
}
