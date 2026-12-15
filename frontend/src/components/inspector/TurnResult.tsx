import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useChat } from '../../state/chatCore';
import { selectInspector } from '../../state/workspace';
import { guarded } from '../../state/overlay';

type Check = { name: string; status: string; stale?: boolean; freshness?: string };
interface Result {
  checks: Check[];
  screens: Check[];
  files: number;
  freshness: 'current' | 'stale' | 'unknown';
}

const labels: Record<string, string> = { passed: 'прошла', failed: 'ошибка', skipped: 'пропущена', unavailable: 'недоступна', cancelled: 'отменена', error: 'сбой' };

export function TurnResult({ chatId }: { chatId: number }) {
  const turn = useChat((s) => s.messages.findLast((m) => m.metadata?.turn)?.metadata?.turn);
  const running = useChat((s) => s.running);
  const [result, setResult] = useState<Result>();
  const [refresh, setRefresh] = useState(0);
  const id = turn?.id;
  useEffect(() => {
    setResult(undefined);
    if (!id || running || turn?.status === 'running') return;
    const controller = new AbortController();
    const update = () => setRefresh((n) => n + 1);
    const timer = window.setTimeout(() => {
      void api<Result>(`/api/chats/${chatId}/turns/${id}/result`, { signal: controller.signal }).then((value) => {
        if (!controller.signal.aborted && Array.isArray(value.checks) && Array.isArray(value.screens)) setResult(value);
      }).catch(() => undefined);
    }, 200);
    window.addEventListener('focus', update);
    window.addEventListener('dokky-map-updated', update);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      window.removeEventListener('focus', update);
      window.removeEventListener('dokky-map-updated', update);
    };
  }, [chatId, id, running, turn?.status, refresh]);
  if (!result || running || !(result.files || result.checks.length || result.screens.length)) return null;
  return <section className="plan-timeline" aria-label="Итог последней задачи">
    <h4>Последняя задача</h4>
    {result.files > 0 && <button className="secondary" type="button" onClick={guarded(() => selectInspector('diff'))}>Изменённые файлы · {result.files}</button>}
    {result.checks.length === 0 ? <p>Нет результатов проверок кода</p>
      : result.freshness !== 'current' && <p>{result.freshness === 'stale' ? 'Код изменился после проверки' : 'Актуальность проверок неизвестна'}</p>}
    {result.checks.map((check) => <p key={check.name}>{check.name} · {check.stale ? 'нужен повтор' : labels[check.status] ?? 'не проверено'}</p>)}
    {result.screens.map((item) => <p key={item.name}>Проверка экрана · {item.name} · {item.freshness === 'stale' ? 'нужен повтор' : labels[item.status] ?? 'нет данных'}{item.freshness === 'unknown' && ' · актуальность неизвестна'}</p>)}
    <button className="secondary" type="button" onClick={guarded(() => selectInspector('quality'))}>Качество и проверки</button>
  </section>;
}
