import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { remote } from '../../lib/mirror';
import { jumpToChatMessage as jump } from '../../state/chatSearch';
import { guarded } from '../../state/overlay';

const jumpToChatMessage = remote('jumpToChatMessage', jump);

interface Entry { id: number; content: string; created_at: string }
interface Page { items: Entry[]; before: number | null }

/** История вопросов помогает вернуться к договорённостям, на которых основан план. */
export function PlanTimeline({ chatId, latestUser }: { chatId: number | null; latestUser: number | string | null }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Entry[]>([]);
  const [before, setBefore] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const serial = useRef(0);

  useEffect(() => {
    setOpen(false);
    setItems([]);
    setBefore(null);
    setError('');
    serial.current += 1;
  }, [chatId]);

  useEffect(() => {
    if (!open || chatId == null) return;
    const controller = new AbortController();
    const request = ++serial.current;
    setBusy(true);
    setError('');
    api<Page>(`/api/chats/${chatId}/messages/timeline`, { signal: controller.signal }).then((page) => {
      if (request !== serial.current) return;
      setItems(page.items);
      setBefore(page.before);
    }).catch((failure: Error) => {
      if (request === serial.current && failure.name !== 'AbortError') setError(failure.message);
    }).finally(() => { if (request === serial.current) setBusy(false); });
    return () => { controller.abort(); serial.current += 1; };
  }, [chatId, latestUser, open]);

  const older = async () => {
    if (chatId == null || before == null || busy) return;
    const request = ++serial.current;
    setBusy(true);
    setError('');
    try {
      const page = await api<Page>(`/api/chats/${chatId}/messages/timeline?before=${before}`);
      if (request !== serial.current) return;
      setItems((current) => [...current, ...page.items.filter((item) => !current.some((entry) => entry.id === item.id))]);
      setBefore(page.before);
    } catch (failure) {
      if (request === serial.current) setError((failure as Error).message);
    } finally {
      if (request === serial.current) setBusy(false);
    }
  };

  if (chatId == null) return null;
  return (
    <details className="plan-timeline" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary><ChevronRight aria-hidden="true" />История запросов</summary>
      {open && <div className="plan-timeline-content">
        {items.length > 0 && <ol aria-label="Запросы в чате">
          {items.map((item) => <li key={item.id}>
            <button type="button" title={item.content} onClick={guarded(() => jumpToChatMessage(item.id))}>
              {item.content.replace(/\s+/g, ' ').trim() || 'Вложение'}
            </button>
          </li>)}
        </ol>}
        {!busy && !error && !items.length && <p>В этом чате пока нет запросов.</p>}
        {error && <p role="alert">Не удалось загрузить историю: {error}</p>}
        {busy && <p role="status">Загружаю…</p>}
        {before != null && <button type="button" className="secondary" disabled={busy} onClick={guarded(older)}>Ранние запросы</button>}
      </div>}
    </details>
  );
}
