// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { isFileTarget, targetKind, targetName } from './answerTargets';
import { markdownHooks, renderMarkdown } from './markdown';

const open = vi.fn();
beforeEach(() => {
  open.mockClear();
  markdownHooks.hasProject = () => true;
  markdownHooks.viewsEnabled = () => true;
  markdownHooks.openProjectFile = open;
});
const draw = (text: string) => { const box = document.createElement('div'); renderMarkdown(box, text, false); return box; };

it('отличает файлы от сайтов и якорей', () => {
  for (const path of ['src/app.py', 'docs/', '/Users/me/a.pdf', 'C:/Work/a.docx']) expect(isFileTarget(path)).toBe(true);
  for (const href of ['https://a.ru', 'mailto:a@b.c', '#top', '/api/x', '//host/a', 'javascript:alert(1)']) expect(isFileTarget(href)).toBe(false);
});

it('передаёт пути Windows только обработчику файлов, включая корень диска', () => {
  for (const [source, path] of [
    ['[папка](C:/Проект%20Докки,%20проверка)', 'C:/Проект Докки, проверка'],
    ['[файл](<C:/Тест 1, файл.txt>)', 'C:/Тест 1, файл.txt'],
    ['[exe](C:/Windows/notepad.exe)', 'C:/Windows/notepad.exe'],
    ['[C:\\](C:/)', 'C:/'],
    ['[диск](C:/)', 'C:/'],
  ] as const) {
    const link = draw(source).querySelector('a')!;
    expect(link.dataset.target).toBe(path);
    expect(link.hasAttribute('href')).toBe(false);
    link.click();
    expect(open).toHaveBeenLastCalledWith(path);
  }
  expect(draw('\x60[C:\\](C:/)\x60').querySelector('code')?.textContent).toBe('[C:\\](C:/)');
});

it('не отдаёт сетевые пути браузеру или обработчику файлов', () => {
  for (const href of ['//server/share', '%5C%5Cserver%5Cshare', '/%5Cserver/share']) {
    const box = draw('[сеть](' + href + ')');
    expect(box.querySelector('[href],[data-target]')).toBeNull();
  }
});

it('знает вид и имя цели', () => {
  expect(targetKind('a/Отчёт.docx').label).toBe('Документ');
  expect(targetKind('dist/App.exe').label).toBe('Программа');
  expect(targetKind('src/lib').label).toBe('Папка');
  expect(targetName('https://www.dokky.dev/x')).toBe('dokky.dev');
  expect(targetName('C:\\Work\\a.docx')).toBe('a.docx');
});

it('ссылка на файл открывается нажатием и отдаёт путь меню', () => {
  const link = draw('Готово: [отчёт](docs/%D0%B8%D1%82%D0%BE%D0%B3.md)').querySelector('a')!;
  expect(link.dataset.target).toBe('docs/итог.md');
  link.click();
  expect(open).toHaveBeenCalledWith('docs/итог.md');
});

it('блок Attachment рисует карточку файла и сайта', () => {
  const box = draw('```openui-lang\nroot = Attachment("отчёты/Итог 1.docx")\n```\n\n```openui-lang\nroot = Attachment("https://dokky.dev")\n```');
  const [file, site] = [...box.querySelectorAll<HTMLAnchorElement>('.answer-attachment')];
  expect(file!.textContent).toBe('Итог 1.docxДокументОткрыть');
  expect(file!.querySelector('svg')).toBeTruthy();
  file!.click();
  expect(open).toHaveBeenCalledWith('отчёты/Итог 1.docx');
  expect(file!.querySelector('.answer-attachment-more')!.getAttribute('aria-haspopup')).toBe('menu');
  expect(site!.getAttribute('href')).toBe('https://dokky.dev');
  expect(site!.querySelector('.answer-attachment-more')).toBeNull();
});
