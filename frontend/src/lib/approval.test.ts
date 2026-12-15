import { describe, expect, it } from 'vitest';
import { approvalGrant, approvalTargets, summarizeApproval, windowDetail } from './approval';

describe('подтверждение действий', () => {
  it('не скрывает отличающуюся цель сервера, другой путь страницы или неизвестное действие', () => {
    expect(approvalTargets('patch.apply', ['src/a', 'src/b'], 'src/a, src/c')).toContain('src/a, src/c');
    expect(approvalTargets('ui.verify', ['https://example.com/a'], 'https://example.com/a/')).toEqual([
      'https://example.com/a/', 'https://example.com/a',
    ]);
    expect(windowDetail('действие: native-other', { command: 'native-other' })).toBe('действие: native-other');
  });
  it('сокращает только согласованные повторы путей и сохраняет расширенную область', () => {
    const files = ['a.ts', 'b,c.ts', 'd.ts', 'e.ts'];
    expect(approvalGrant('правки файла a.ts, правки файла b,c.ts, правки файла d.ts и ещё 1', files)).toContain('этих файлов без запросов до конца чата');
    expect(approvalGrant('правки файла /outside/file.ts', ['file.ts'])).toContain('/outside/file.ts');
    expect(approvalTargets('file.move', ['a', 'b'], 'a → b')).toEqual(['a → b']);
    expect(approvalTargets('file.read_many', files, files.join(', '))).toEqual(files);
  });
  it('показывает путь и объём без содержимого файла и JSON', () => {
    const result = summarizeApproval('file__write_patch', { path: 'src/app.ts', content: 'private code\n'.repeat(10000) });
    expect(result.title).toBe('Изменить файл');
    expect(result.scope).toEqual(['src/app.ts']);
    expect(JSON.stringify(result)).not.toContain('private code');
    expect(JSON.stringify(result).length).toBeLessThan(300);
  });
  it('перечисляет файлы патча без строк изменений', () => {
    const result = summarizeApproval('patch.apply', { patch: '*** Begin Patch\n*** Update File: app.ts\n+secret code\n*** Add File: test.ts\n*** End Patch' });
    expect(result.scope).toEqual(['app.ts', 'test.ts']);
    expect(JSON.stringify(result)).not.toContain('secret code');
  });
  it('сохраняет длинные пути и не добавляет сокращённый список как отдельный файл', () => {
    const files = ['а/дом, тест.txt', 'api/' + 'путь/'.repeat(55) + 'длинный.txt', 'ui/' + 'a'.repeat(150) + '.ts'];
    const patch = files.map(file => `*** Update File: ${file}\n@@\n-old\n+new`).join('\n');
    const { scope } = summarizeApproval('patch.apply', { patch });
    const target = [...files].sort().join(', ').slice(0, 399) + '…';
    expect(scope).toEqual(files);
    expect(approvalTargets('patch.apply', scope, target)).toEqual(files);
    expect(approvalTargets('patch.apply', scope, 'другой/' + target)).toContain('другой/' + target);
  });
  it('показывает объём сценария и программу без тела команды', () => {
    const result = summarizeApproval('shell.run', { command: 'API_KEY=private npm run build\necho private\n'.repeat(15) });
    expect(result.details).toEqual(['Сценарий: 30 строк', 'Запуск: npm run']);
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it('ссылки не раскрывают credentials и query, неизвестные аргументы не выводятся', () => {
    const result = summarizeApproval('browser.navigate', { url: 'https://user:password@example.com/a?token=private#secret', credentials: { key: 'private' } });
    expect(result.scope).toEqual(['https://example.com/a']);
    expect(JSON.stringify(result)).not.toMatch(/password|private|secret/);
  });
  it('соблюдает границы размера и допускает неверные аргументы', () => {
    expect(summarizeApproval('unknown', null).title).toBe('Выполнить действие инструмента');
    expect(summarizeApproval('file.create', { paths: Array.from({ length: 1000 }, (_, n) => `file-${n}`) }).scope).toHaveLength(100);
  });
});

describe('подтверждение гейтов качества', () => {
  it('предупреждает, что мутации и сбор покрытия запускают тесты проекта', () => {
    const result = summarizeApproval('quality.run', { gates: ['crap', 'mutation'], coverage: 'collect' });
    expect(result.title).toBe('Проверить качество кода');
    expect(result.details).toEqual(expect.arrayContaining(['Гейты: crap, mutation', 'Сбор покрытия запускает тесты проекта']));
    expect(result.details.some((line) => line.startsWith('Мутации запускают тесты'))).toBe(true);
  });
});
