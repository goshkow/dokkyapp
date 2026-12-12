/** Прогон тестов одной короткой строкой: что проверяем и что вышло, без точек и служебных слов раннера. */

const RUNNER = /(?:^|[\s;&|/\\])(?:pytest|vitest|jest|mocha|ava|rspec|phpunit|ctest|unittest|playwright\s+test|(?:go|cargo|dotnet|swift|mix|deno|bun)\s+test|(?:npm|pnpm|yarn)\s+(?:run\s+)?test\S*|(?:gradlew?|mvnw?)\s[^;&|]*\btest)\b/i;
const TEST_FILE = /[^\s"'`;&|()]*(?:\btests?[\w-]*|[._-](?:test|spec))\.(?:py|[cm]?[jt]sx?|rb|go|php|rs|cs|java|kt|swift)\b/gi;

/** Предмет прогона или null, если команда не про тесты. */
export function testSubject(command: string): string | null {
  if (!RUNNER.test(command)) return null;
  const files = [...new Set((command.match(TEST_FILE) ?? []).map((path) => path.split(/[\\/]/).pop()!.replace(/\.(?:test|spec)?\.?[a-z]+$/i, '')))];
  if (files.length === 1) return files[0]!;
  return files.length ? `${files.length} ${files.length < 5 ? 'файла' : 'файлов'}` : '';
}

const WORDS: Array<[RegExp, string]> = [
  [/^(?:failed|failures?|failing|errors?)$/i, 'с ошибкой'],
  [/^(?:passed|passing|ok)$/i, 'прошло'],
  [/^(?:skipped|pending|todo|ignored)$/i, 'пропущено'],
];

const PROGRESS = /^([.FEsxX]{2,})(?:\s*\[\s*\d+%\])?$/;

/** Счёт из вывода раннера: итоговая строка, а пока её нет - точки прогресса pytest. Пустая строка, если считать нечего. */
export function testResult(output: string): string {
  const lines = output.slice(-20_000).split(/[\r\n]+/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    // у vitest и jest рядом стоят счёт файлов и счёт тестов: нужен второй
    if (/^\s*(?:Test Files|Test Suites|Snapshots)\b/.test(lines[index]!)) continue;
    const counts = new Map<string, number>();
    for (const [, number, word] of lines[index]!.matchAll(/(\d+)\s+([a-z]+)\b/gi)) {
      const label = WORDS.find(([test]) => test.test(word!))?.[1];
      if (label) counts.set(label, (counts.get(label) ?? 0) + Number(number));
    }
    const text = WORDS.map(([, label]) => label).filter((label, at, all) => all.indexOf(label) === at && counts.get(label)).map((label) => `${counts.get(label)} ${label}`);
    if (text.length) return text.join(', ');
  }
  const dots = lines.map((line) => PROGRESS.exec(line.trim())?.[1] ?? '').join('');
  if (!dots) return '';
  const failed = dots.replace(/[^FE]/g, '').length;
  const passed = dots.replace(/[^.]/g, '').length;
  return [failed && `${failed} с ошибкой`, passed && `${passed} прошло`].filter(Boolean).join(', ');
}

/** Ряды точек раннера в живом выводе - одной строкой со счётом: сами точки человеку ничего не говорят. */
export function foldProgress(lines: string[]): string[] {
  const result: string[] = [];
  let rows: string[] = [];
  const flush = () => {
    if (!rows.length) return;
    const share = /\[\s*(\d+)%\]/.exec(rows.findLast((row) => row.includes('%')) ?? '')?.[1];
    result.push([testResult(rows.join('\n')) || 'идут тесты', share && `${share}%`].filter(Boolean).join(' · '));
    rows = [];
  };
  for (const line of lines) {
    if (PROGRESS.test(line.trim())) { rows.push(line); continue; }
    flush();
    result.push(line);
  }
  flush();
  return result;
}

/** «Тестирую payments · 47 прошло» во время прогона. */
export function testStatus(command: string, output: string): string | null {
  const subject = testSubject(command);
  if (subject === null) return null;
  const result = testResult(output);
  return `${subject ? `Тестирую ${subject}` : 'Прогоняю тесты'}${result ? ` · ${result}` : ''}`;
}
