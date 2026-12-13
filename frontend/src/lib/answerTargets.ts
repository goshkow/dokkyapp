/* Файлы, папки и программы в ответе агента: ссылка на путь и карточка с кнопкой «Открыть». */
// значки lucide строкой: карточка рисуется без React, внутри разметки ответа
const ICONS = {
  ChevronDown: '<path d="m6 9 6 6 6-6"/>',
  AppWindow: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
  File: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/>',
  FileArchive: '<path d="M13.659 22H18a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v11.5"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M8 12v-1"/><path d="M8 18v-2"/><path d="M8 7V6"/><circle cx="8" cy="20" r="2"/>',
  FileCode2: '<path d="M4 12.15V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2h-3.35"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="m5 16-3 3 3 3"/><path d="m9 22 3-3-3-3"/>',
  FileImage: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><circle cx="10" cy="12" r="2"/><path d="m20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22"/>',
  FileSpreadsheet: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M8 13h2"/><path d="M14 13h2"/><path d="M8 17h2"/><path d="M14 17h2"/>',
  FileText: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  FileVideo: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M15.033 13.44a.647.647 0 0 1 0 1.12l-4.065 2.352a.645.645 0 0 1-.968-.56v-4.704a.645.645 0 0 1 .967-.56z"/>',
  Folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  Globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  Presentation: '<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/>',
} as const;
type IconName = keyof typeof ICONS;
const svg = (name: IconName): string => `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

export type TargetAction = 'open' | 'choose' | 'reveal';

/** Ссылка ведёт на файл компьютера, а не на сайт, якорь или внутренний адрес. Диск Windows (C:/...) похож на схему, поэтому отдельно. */
export function isFileTarget(href: string): boolean {
  if (!href || href.startsWith('#') || href.startsWith('//') || href.startsWith('/api/') || href.startsWith('/__rich__/')) return false;
  return /^[a-z]:[\\/]/i.test(href) || !/^[a-z][a-z0-9+.-]*:/i.test(href);
}

const KINDS: Array<[RegExp, IconName, string]> = [
  [/\.(?:app|exe|msi|dmg|pkg|lnk)$/i, 'AppWindow', 'Программа'],
  [/\.(?:docx?|odt|rtf|pdf|txt|md)$/i, 'FileText', 'Документ'],
  [/\.(?:xlsx?|csv|tsv|ods)$/i, 'FileSpreadsheet', 'Таблица'],
  [/\.(?:pptx?|key|odp)$/i, 'Presentation', 'Презентация'],
  [/\.(?:png|jpe?g|gif|webp|svg|heic|bmp|ico)$/i, 'FileImage', 'Изображение'],
  [/\.(?:mp4|mov|webm|mkv|avi|mp3|wav|m4a|ogg)$/i, 'FileVideo', 'Медиа'],
  [/\.(?:zip|rar|7z|tar|gz|tgz)$/i, 'FileArchive', 'Архив'],
  [/\.(?:html?|css|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cpp|h|cs|php|sh|ps1|bat|json|ya?ml|toml|xml|sql)$/i, 'FileCode2', 'Код'],
];

export function targetKind(path: string): { icon: IconName; label: string } {
  if (/^https?:/i.test(path)) return { icon: 'Globe', label: 'Сайт' };
  const known = KINDS.find(([test]) => test.test(path));
  if (known) return { icon: known[1], label: known[2] };
  return /\.[a-z0-9]{1,8}$/i.test(path) ? { icon: 'File', label: 'Файл' } : { icon: 'Folder', label: 'Папка' };
}

export function targetName(path: string): string {
  if (/^https?:/i.test(path)) {
    try { return new URL(path).hostname.replace(/^www\./, ''); } catch { return path; }
  }
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Карточка приложенного файла: значок, имя с видом и кнопка. Нажимается вся целиком, стрелка у файла открывает меню (ContextMenu). */
export function fillCard(link: HTMLAnchorElement, path: string): void {
  const { icon, label } = targetKind(path);
  const part = (className: string, text = '') => {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    return node;
  };
  const glyph = part('answer-attachment-icon');
  glyph.innerHTML = svg(icon);
  const copy = part('answer-attachment-copy');
  const name = document.createElement('strong');
  name.textContent = targetName(path);
  copy.append(name, part('answer-attachment-kind', label));
  link.className = 'answer-attachment';
  link.title = path;
  if (/^https?:/i.test(path)) link.setAttribute('href', path);
  const open = part('answer-attachment-open', 'Открыть');
  if (/^https?:/i.test(path)) { link.replaceChildren(glyph, copy, open); return; }
  const more = part('answer-attachment-more');
  more.innerHTML = svg('ChevronDown');
  more.setAttribute('role', 'button');
  more.tabIndex = 0;
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-label', 'Другие действия с файлом');
  const split = part('answer-attachment-split');
  split.append(open, more);
  link.replaceChildren(glyph, copy, split);
}
