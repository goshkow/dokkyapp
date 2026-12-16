import { ChevronRight, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

type Agent = {
  id: number; title: string; status: string; summary: string; error: string;
  pending_messages: number; undelivered_messages: number;
};
const labels: Record<string, string> = {
  running: 'Работает', completed: 'Готово', failed: 'Ошибка', interrupted: 'Прервано', cancelled: 'Остановлен',
};

export function BackgroundAgents({ chatId }: { chatId: number }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current: AbortController | undefined;
    const refresh = async (event?: Event) => {
      if (event instanceof CustomEvent && event.detail !== chatId) return;
      current?.abort();
      const request = new AbortController();
      current = request;
      try {
        const result = await api<{ agents: Agent[] }>(`/api/chats/${chatId}/subagents`, { signal: request.signal });
        if (request.signal.aborted) return;
        if (!Array.isArray(result?.agents)) throw new Error("Нет списка агентов");
        setAgents(result.agents);
        setFailed(false);
      } catch {
        if (!request.signal.aborted) setFailed(true);
      }
    };
    void refresh();
    window.addEventListener('dokky-subagents', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      current?.abort();
      window.removeEventListener('dokky-subagents', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [chatId]);
  if (!agents.length && !failed) return null;
  return <section className="plan-timeline background-agents" aria-label="Фоновые агенты">
    <h4><Users aria-hidden="true" />Фоновые агенты</h4>
    {failed && <p role="status" className="danger">Не удалось обновить результаты</p>}
    {agents.map((agent) => <details key={agent.id}>
      <summary>
        <ChevronRight aria-hidden="true" />
        <span>{agent.title}</span>
        <small className={agent.status === 'failed' ? 'danger' : agent.status === 'completed' ? 'positive' : undefined}>
          {labels[agent.status] ?? agent.status}
        </small>
      </summary>
      {agent.pending_messages > 0 && <p>В очереди сообщений: {agent.pending_messages}</p>}
      {agent.undelivered_messages > 0 && <p className="danger">Не доставлено сообщений: {agent.undelivered_messages}</p>}
      {agent.summary && <p>{agent.summary}</p>}
      {agent.error && <p className="danger">{agent.error}</p>}
      {!agent.summary && !agent.error && !agent.pending_messages && !agent.undelivered_messages && <p>Подробностей пока нет</p>}
    </details>)}
  </section>;
}
