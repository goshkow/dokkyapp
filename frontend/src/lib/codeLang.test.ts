import { describe, expect, it } from 'vitest';
import { codeLanguage } from './codeLang';

describe('язык блока кода', () => {
  it('показывает понятное имя, а не сокращение модели', () => {
    expect(codeLanguage('py', '').label).toBe('Python');
    expect(codeLanguage('sh', '')).toEqual({ name: 'sh', label: 'Bash' });
    expect(codeLanguage('tsx', '').label).toBe('TSX');
    expect(codeLanguage('yml', '').label).toBe('YAML');
    expect(codeLanguage('pwsh', '').label).toBe('PowerShell');
    expect(codeLanguage('js', '').label).toBe('JavaScript');
  });

  it('незнакомый язык остаётся подписью без подсветки', () => {
    expect(codeLanguage('brainfuck', '+')).toEqual({ name: null, label: 'brainfuck' });
    expect(codeLanguage('text', 'npm test')).toEqual({ name: null, label: 'Текст' });
  });

  it('без подписи узнаёт команды и очевидный код, остальное зовёт текстом', () => {
    expect(codeLanguage(null, 'npm install\nnpm run build').label).toBe('Bash');
    expect(codeLanguage(null, 'import os\n\ndef main():\n    for name in os.listdir("."):\n        print(name)\n\nif __name__ == "__main__":\n    main()').label).toBe('Python');
    expect(codeLanguage(null, '{"a": [1, true]}').label).toBe('JSON');
    expect(codeLanguage(null, '.a { color: red; }').label).toBe('CSS');
    expect(codeLanguage(null, '<div class="a">\n  <p>hi</p>\n</div>').label).toBe('HTML');
    expect(codeLanguage(null, 'SELECT id FROM users').label).toBe('SQL');
    expect(codeLanguage(null, 'src/\n  app.py\n  lib/').label).toBe('Текст');
    expect(codeLanguage(null, '[12:33] ERROR failed at 10.0.0.1:80').label).toBe('Текст');
    expect(codeLanguage(null, 'Привет, это просто строка').label).toBe('Текст');
    expect(codeLanguage(null, '').label).toBe('Код');
  });

  it('пока ответ печатается, язык не угадывает', () => {
    expect(codeLanguage(null, 'npm install', false)).toEqual({ name: null, label: 'Код' });
  });
});
