import { expect, it } from 'vitest';
import { testResult, testStatus, testSubject } from './testProgress';

it('узнаёт прогон тестов и его предмет', () => {
  expect(testSubject('.venv/bin/python -m pytest tests/test_remote_api.py -q')).toBe('test_remote_api');
  expect(testSubject('npx vitest run src/lib/journal.test.ts')).toBe('journal');
  expect(testSubject('pytest tests/test_a.py tests/test_b.py')).toBe('2 файла');
  expect(testSubject('npm test')).toBe('');
  expect(testSubject('ls tests')).toBeNull();
  expect(testSubject('cat tests/test_a.py')).toBeNull();
});

it('считает результат, а не показывает точки', () => {
  expect(testResult('....F....  [ 12%]\n......... [ 24%]')).toBe('1 с ошибкой, 17 прошло');
  expect(testResult('...\n5 failed, 625 passed, 65 skipped, 2392 warnings in 12.3s')).toBe('5 с ошибкой, 625 прошло, 65 пропущено');
  expect(testResult(' Test Files  85 passed (85)\n      Tests  2 failed | 405 passed (407)\n   Duration  5s')).toBe('2 с ошибкой, 405 прошло');
  expect(testResult('collecting ...')).toBe('');
});

it('собирает короткий статус', () => {
  expect(testStatus('pytest tests/test_pay.py', '....')).toBe('Тестирую test_pay · 4 прошло');
  expect(testStatus('npm test', '')).toBe('Прогоняю тесты');
  expect(testStatus('npm run build', '....')).toBeNull();
});
