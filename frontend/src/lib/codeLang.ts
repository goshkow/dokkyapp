import hljs from 'highlight.js/lib/common';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import nginx from 'highlight.js/lib/languages/nginx';
import powershell from 'highlight.js/lib/languages/powershell';

hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('nginx', nginx);
hljs.registerLanguage('powershell', powershell);

/* как модель подписывает блок -> язык подсветки */
const ALIASES: Record<string, string> = {
  txt: 'plaintext', text: 'plaintext', plain: 'plaintext', output: 'plaintext', log: 'plaintext', console: 'shell', terminal: 'bash',
  cmd: 'powershell', bat: 'powershell', ps: 'powershell', pwsh: 'powershell', docker: 'dockerfile', vue: 'xml', svelte: 'xml',
  ks: 'javascript', gs: 'javascript', json5: 'json', jsonc: 'json', jsonl: 'json', env: 'ini', conf: 'ini', cfg: 'ini', 'objective-c': 'objectivec',
};
/* имена, под которыми языки знают люди; остальным hljs даёт своё */
const NAMES: Record<string, string> = {
  bash: 'Bash', shell: 'Терминал', powershell: 'PowerShell', xml: 'HTML', plaintext: 'Текст', ini: 'INI', python: 'Python', 'python-repl': 'Python',
  javascript: 'JavaScript', typescript: 'TypeScript', yaml: 'YAML', json: 'JSON', css: 'CSS', scss: 'SCSS', less: 'Less', sql: 'SQL', csharp: 'C#', cpp: 'C++',
  objectivec: 'Objective-C', dockerfile: 'Dockerfile', nginx: 'Nginx', makefile: 'Makefile', markdown: 'Markdown', vbnet: 'VB.NET', php: 'PHP', diff: 'Изменения',
};
const OWN: Record<string, string> = {
  jsx: 'JSX', tsx: 'TSX', toml: 'TOML', xml: 'XML', svg: 'SVG', vue: 'Vue', svelte: 'Svelte', zsh: 'Zsh', cmd: 'CMD', bat: 'CMD', env: '.env', console: 'Терминал', terminal: 'Терминал', log: 'Лог', output: 'Вывод', ks: 'After Effects',
};
/* автоопределение hljs путает короткий Python с CSS, поэтому без подписи смотрим на верные признаки языка */
const SIGNS: [string, RegExp][] = [
  ['diff', /^(?:diff --git |@@ -\d+(?:,\d+)? \+\d+)/m],
  ['xml', /^\s*<(?:!doctype|\?xml|[a-z][\w-]*(?:\s[^<>]*)?>)[\s\S]*<\/?[a-z][\w-]*[^<>]*>\s*$/i],
  ['php', /^\s*<\?php/],
  ['bash', /^#!.*\b(?:ba|z)?sh\b/],
  ['python', /^(?:#!.*python|\s*(?:async )?def \w+\(.*\).*:\s*$|from [\w.]+ import |import [\w.]+(?: as \w+)?\s*$|\s*class \w+(?:\(.*\))?:\s*$|if __name__ == )/m],
  ['go', /^(?:package \w+\s*$|func (?:\(\w+ \*?\w+\) )?\w+\()/m],
  ['rust', /^\s*(?:pub )?(?:fn \w+.*(?:->|\{)|use \w+(?:::[\w{}*, ]+)+;|impl\b.*\{)/m],
  ['csharp', /^\s*(?:using System[\w.]*;|namespace [\w.]+)/m],
  ['cpp', /^\s*#include\s*[<"]/m],
  ['java', /^\s*(?:import java[\w.]*;|public (?:final |abstract )?class \w+)/m],
  ['dockerfile', /^FROM [\w./:-]+(?: AS \w+)?\s*$/m],
  ['sql', /^\s*(?:select\b[\s\S]+\bfrom\b|insert into |update \w+ set |create (?:table|index|view) |alter table |delete from )/i],
  ['typescript', /^\s*(?:export )?(?:interface \w+[^;]*\{|type \w+(?:<.*>)? =)|\b(?:const|let) \w+: \w+/m],
  ['javascript', /^\s*(?:(?:export )?(?:default )?(?:async )?function\b|(?:export )?(?:const|let|var) [\w{[][^\n]*=|import .* from ['"]|console\.\w+\()/m],
  ['css', /^\s*(?:[.#:@]?[\w-][\w\s.#:>,()-]*)\{\s*(?:[\w-]+\s*:[^{};]+;?\s*)+\}/m],
];
function guessLanguage(body: string): string | null {
  const lines = body.split('\n').filter((line) => line.trim() && !/^\s*#/.test(line));
  if (lines.length && lines.every((line) => COMMAND.test(line))) return 'bash';
  if (/^[[{]/.test(body)) {
    try { JSON.parse(body); return 'json'; } catch { /* не JSON */ }
  }
  return SIGNS.find(([, sign]) => sign.test(body))?.[0] ?? null;
}
const COMMAND = /^\s*(?:[$>]\s+)?(?:sudo|cd|ls|npm|npx|pnpm|yarn|bun|node|pip3?|python3?|uv|git|gh|docker|brew|apt(?:-get)?|curl|wget|chmod|mkdir|rm|cp|mv|cat|echo|export|ssh|scp|make|cargo|go|swift|xcodebuild|winget|choco)\s+[\w./~"'-]/;

export interface CodeLanguage { name: string | null; label: string }

/** Язык блока по подписи модели; без подписи - по содержимому, если оно однозначно. */
export function codeLanguage(tag: string | null, code: string, guess = true): CodeLanguage {
  const raw = (tag ?? '').trim().toLowerCase().replace(/^\{?\.?|[,{}:].*$/g, '');
  if (raw) {
    const name = ALIASES[raw] ?? raw;
    const known = hljs.getLanguage(name);
    const label = OWN[raw] ?? NAMES[canonical(name)] ?? known?.name ?? (tag ?? '').trim().slice(0, 32);
    return { name: known && name !== 'plaintext' ? name : null, label };
  }
  const body = code.trim();
  if (!guess || !body || body.length > 8000) return { name: null, label: 'Код' };
  const found = guessLanguage(body);
  return found ? { name: found, label: NAMES[found] ?? hljs.getLanguage(found)?.name ?? found } : { name: null, label: 'Текст' };
}

/* «py» и «python» - один язык: имя берём по основному */
function canonical(name: string): string {
  const language = hljs.getLanguage(name);
  return hljs.listLanguages().find((item) => item === name || hljs.getLanguage(item) === language) ?? name;
}

export function highlightCode(code: string, name: string): string | null {
  if (code.length >= 50_000 || !hljs.getLanguage(name)) return null;
  try {
    return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}
