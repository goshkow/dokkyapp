import { ArrowUpRight, Check, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { actionText, type Message } from '../../lib/journal';
import type { Chat, Executor } from '../../lib/types';
import { useData } from '../../state/data';
import { openExecutor } from '../../state/remote';
import { showExecutor, useExecutorId } from '../../state/subagents';
import { Dialog } from '../ui/Dialog';
import { Markdown } from './Markdown';

const labels: Record<string, string> = {
  queued: 'В очереди', running: 'Работает', completed: 'Готово', failed: 'Ошибка', interrupted: 'Прервано',
  cancelled: 'Остановлен', timeout: 'Время вышло',
};

function Status({ item }: { item: Executor }) {
  const active = ['queued', 'running'].includes(item.status);
  const Icon = active ? LoaderCircle : item.status === 'completed' ? Check : CircleAlert;
  return <Icon size={14} className={active ? 'executor-spin' : ''} aria-label={labels[item.status] ?? 'Прервано'} />;
}

export function ExecutorRows({ items, compact = false }: { items: Executor[]; compact?: boolean }) {
  return <div className={compact ? 'executor-tree' : 'executor-list'}>
    {items.map((item) => <button key={item.id} type="button" className="executor-link" onClick={() => openExecutor(item.id)}
      title={item.title} aria-label={`Исполнитель · ${item.title} · ${labels[item.status] ?? 'Прервано'}`}>
      <Status item={item} /><span>{item.title}</span>
      {!compact && <><small>{labels[item.status] ?? 'Прервано'}</small><ArrowUpRight size={13} aria-hidden /></>}
    </button>)}
  </div>;
}

export function ExecutorToggle({ chat, expanded, toggle }: { chat: Chat; expanded: boolean; toggle: () => void }) {
  if (!chat.executors?.length) return null;
  const Icon = expanded ? ChevronDown : ChevronRight;
  return <button type="button" className="executor-toggle" onClick={toggle} aria-expanded={expanded}
    aria-label={`Исполнители · ${chat.title}`}><Icon size={14} aria-hidden /></button>;
}

function Transcript({ item }: { item: Executor }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [failed, setFailed] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    const refresh = async () => {
      try {
        const next = await api<Message[]>(`/api/chats/${item.id}/messages?compact=true`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setMessages(next);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
      if (!controller.signal.aborted && ['running', 'queued'].includes(item.status)) timer = window.setTimeout(refresh, 1800);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [item.id, item.status]);
  useEffect(() => {
    if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [messages]);
  return <div className="executor-transcript" ref={feed} onScroll={(e) => {
    const node = e.currentTarget;
    follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 50;
  }}>
    {failed && <p role="status">Не удалось загрузить сообщения</p>}
    {!failed && !messages.length && <p role="status">Здесь появится ход работы исполнителя</p>}
    {messages.map((message) => {
      if (message.role !== 'assistant' && message.role !== 'user') return null;
      const log = message.metadata?.events ?? [];
      const finished = new Set(log.filter((e) => e.event === 'tool.result').map((e) => e.data?.id));
      const events = log.flatMap(({ event, data }) => event === 'tool.result' || (event === 'tool.call' && !finished.has(data?.id))
        ? [actionText({ event, data })] : []);
      if (message.metadata?.kind === 'activity' && !message.content) {
        return events.length ? <div key={message.id} className="executor-tools">{events.join(' · ')}</div> : null;
      }
      return message.content ? <section key={message.id}>
        <strong>{message.role === 'user' ? 'Задание' : 'Исполнитель'}</strong>
        <Markdown text={message.content} className="message-body" highlight={false} />
      </section> : null;
    })}
  </div>;
}

export function ExecutorChat() {
  const id = useExecutorId();
  const item = useData((s) => id == null ? undefined : s.localChats.find((c) => c.executors?.some((agent) => agent.id === id))?.executors?.find((a) => a.id === id));
  const close = () => showExecutor(null);
  useEffect(() => { if (id != null && !item) showExecutor(null); }, [id, item]);
  if (!item) return null;
  return <Dialog open label={item.title} onClose={close} className="executor-chat">
    <header><Status item={item} /><h3>{item.title}</h3><button type="button" className="icon-btn" onClick={close} aria-label="Закрыть чат исполнителя"><X size={17} /></button></header>
    <Transcript key={item.id} item={item} />
  </Dialog>;
}
