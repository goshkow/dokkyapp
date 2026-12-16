import { Check, ChevronRight, ClipboardList, FileDiff, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useChat } from '../../state/chatCore';
import { selectInspector } from '../../state/workspace';
import { guarded } from '../../state/overlay';
import { CardFrame } from './CardFrame';

type Check = { name: string; status: string; stale?: boolean; freshness?: string };
interface Result {
  checks: Check[];
  screens: Check[];
  files: number;
  freshness: 'current' | 'stale' | 'unknown';
}

const labels = new Map(Object.entries({ passed: 'Пройдена', failed: 'Ошибка', skipped: 'Пропущена', unavailable: 'Недоступна', cancelled: 'Отменена', error: 'Сбой' }));

function CheckRow({ item, freshness, screen = false }: { item: Check; freshness?: string; screen?: boolean }) {
  const stale = item.stale || freshness === 'stale';
  const passed = !stale && freshness === 'current' && item.status === 'passed';
  const failed = !stale && (item.status === 'failed' || item.status === 'error');
  return (
    <li className="turn-check">
      <span>{screen && 'Проверка экрана · '}{item.name}</span>
      <span className={passed ? 'positive' : failed ? 'danger' : undefined}>
        {passed && <Check aria-hidden="true" />}
        {stale ? 'Нужен повтор' : labels.get(item.status) ?? 'Нет данных'}
        {screen && freshness === 'unknown' && ' · актуальность неизвестна'}
      </span>
    </li>
  );
}

export function TurnResult({ chatId }: { chatId: number }) {
  const turn = useChat((s) => s.messages.findLast((m) => m.metadata?.turn)?.metadata?.turn);
  const running = useChat((s) => s.running);
  const [open, setOpen] = useState(true);
  const [loaded, setLoaded] = useState<{ id: string | number; result: Result }>();
  const [refresh, setRefresh] = useState(0);
  const id = turn?.id;
  useEffect(() => {
    if (!id || running || turn?.status === 'running') {
      setLoaded(undefined);
      return;
    }
    const controller = new AbortController();
    const update = () => setRefresh((n) => n + 1);
    const timer = window.setTimeout(() => {
      void api<Result>(`/api/chats/${chatId}/turns/${encodeURIComponent(id)}/result`, { signal: controller.signal }).then((value) => {
        if (!controller.signal.aborted) setLoaded(Array.isArray(value.checks) && Array.isArray(value.screens) ? { id, result: value } : undefined);
      }).catch(() => { if (!controller.signal.aborted) setLoaded(undefined); });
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
  if (!loaded || loaded.id !== id || running || turn?.status === 'running') return null;
  const { result } = loaded;
  if (!(result.files || result.checks.length || result.screens.length)) return null;
  return (
    <CardFrame id="card-result" title="Последняя задача" icon={ClipboardList} open={open} onToggle={() => setOpen(!open)}>
      {result.files > 0 && (
        <button className="turn-action" type="button" onClick={guarded(() => selectInspector('diff'))}>
          <FileDiff aria-hidden="true" /><span>Изменённые файлы</span><small className="card-meta">{result.files}</small><ChevronRight aria-hidden="true" />
        </button>
      )}
      <button className="turn-action" type="button" onClick={guarded(() => selectInspector('quality'))}>
        <ShieldCheck aria-hidden="true" /><span>Качество и проверки</span><ChevronRight aria-hidden="true" />
      </button>
      {result.checks.length === 0 ? <p className="turn-note">Нет результатов проверок кода</p>
        : result.freshness !== 'current' && <p className="turn-note">{result.freshness === 'stale' ? 'Код изменился после проверки' : 'Актуальность проверок неизвестна'}</p>}
      {(result.checks.length > 0 || result.screens.length > 0) && (
        <ul className="turn-checks" aria-label="Результаты проверок">
          {result.checks.map((item) => <CheckRow key={item.name} item={item} freshness={result.freshness} />)}
          {result.screens.map((item) => <CheckRow key={item.name} item={item} freshness={item.freshness} screen />)}
        </ul>
      )}
    </CardFrame>
  );
}
