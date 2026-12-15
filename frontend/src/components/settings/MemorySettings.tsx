import { Bookmark, Pencil, Trash2, WandSparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, del, patch, post, put } from '../../lib/api';
import { loadSkills } from '../../state/skills';
import { data } from '../../state/data';
import { confirmDialog, guarded, inputDialog } from '../../state/overlay';
import { Row, Section, Toggle, type Say } from './parts';

type Scope = 'user' | 'project';
interface Item { id: number; content: string; source: 'auto' | 'manual'; created_at: string }
interface Memory { enabled: boolean; user: Item[]; project: Item[] }

const MAX = 300;

/** Память о пользователе и проекте: что агент запомнил сам и что добавили вручную (agents/profile_memory.py). */
export function MemorySettings({ project, say }: { project: { id: number; name: string } | null; say: Say }) {
  const [memory, setMemory] = useState<Memory | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const query = project ? `?project_id=${project.id}` : '';
  useEffect(() => {
    let alive = true;
    setError('');
    setMemory(null);
    api<Memory>(`/api/memory${query}`).then((value) => { if (alive) setMemory(value); }).catch((reason: Error) => { if (alive) setError(reason.message); });
    return () => { alive = false; };
  }, [query, attempt]);
  const run = async (action: () => Promise<Memory>, done = 'Сохранено') => {
    try {
      setMemory(await action());
      say(done);
    } catch (reason) {
      say((reason as Error).message);
      throw reason;
    }
  };
  if (error) return <Section title="Память">
    <Row title="Не удалось загрузить память" detail={error}>
      <button type="button" className="pref-button" onClick={() => setAttempt((n) => n + 1)}>Повторить</button>
    </Row>
  </Section>;
  if (!memory) return <Section title="Память"><div className="settings-loading skeleton" aria-label="Загрузка памяти" /></Section>;
  const scopes: Array<[Scope, string, string]> = [
    ['user', 'О вас', 'Ваши предпочтения для всех проектов.'],
    ...(project ? [['project', `О проекте «${project.name}»`, 'Эти правила действуют только в чатах проекта.'] as [Scope, string, string]] : []),
  ];
  return (
    <Section
      title="Память"
      hint="Записи хранятся на этом компьютере. Чтобы запомнить важное, Докки периодически отправляет ваши сообщения модели отдельным запросом."
    >
      <Toggle
        title="Запоминать сведения о вас и проектах"
        detail="Если выключить, Докки перестанет добавлять и использовать записи. Они останутся на компьютере."
        checked={memory.enabled}
        save={(enabled) => run(() => put<Memory>(`/api/memory/settings${query}`, { enabled }))}
        say={say}
      />
      {memory.enabled && <Suggestions key={query} projectId={project?.id ?? null} say={say} changed={setMemory} />}
      {scopes.map(([scope, title, detail]) => (
        <MemoryScope
          key={scope}
          title={title}
          detail={detail}
          items={memory[scope] ?? []}
          add={(content) => run(() => post<Memory>('/api/memory', { scope, project_id: project?.id ?? null, content }), 'Добавлено')}
          edit={(item, content) => run(() => patch<Memory>(`/api/memory/${item.id}${query}`, { content }))}
          remove={(item) => run(() => del<Memory>(`/api/memory/${item.id}${query}`), 'Удалено')}
          clear={async () => {
            if (!(await confirmDialog(`Очистить память «${title}»?`, 'Все пункты этого раздела удалятся без возможности восстановления.', 'Очистить'))) return;
            await run(() => post<Memory>('/api/memory/clear', { scope, project_id: project?.id ?? null }), 'Очищено');
          }}
        />
      ))}
    </Section>
  );
}

function MemoryScope({ title, detail, items, add, edit, remove, clear }: {
  title: string; detail: string; items: Item[];
  add: (content: string) => Promise<void>; edit: (item: Item, content: string) => Promise<void>;
  remove: (item: Item) => Promise<void>; clear: () => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const act = (action: () => Promise<void>) => {
    setBusy(true);
    action().catch(() => undefined).finally(() => setBusy(false));
  };
  const submit = () => {
    const text = draft.trim();
    if (text) act(async () => { await add(text); setDraft(''); });
  };
  const save = (item: Item) => {
    const text = editing?.text.trim() ?? '';
    if (!text || text === item.content) { setEditing(null); return; }
    act(async () => { await edit(item, text); setEditing(null); });
  };
  return (
    <Row title={title} detail={detail} stack>
      {items.length === 0 ? (
        <p className="memory-empty">Пока пусто. Добавьте запись здесь или напишите в чате «Запомни…».</p>
      ) : (
        <ul className="memory-list" aria-label={title}>
          {items.map((item) => (
            <li key={item.id}>
              {editing?.id === item.id ? (
                <input
                  className="pref-input"
                  value={editing.text}
                  maxLength={MAX}
                  aria-label="Изменить пункт памяти"
                  autoFocus
                  disabled={busy}
                  onChange={(event) => setEditing({ id: item.id, text: event.target.value })}
                  onBlur={() => save(item)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); save(item); }
                    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditing(null); }
                  }}
                />
              ) : (
                <span className="memory-text">{item.content}{item.source === 'manual' && <em className="memory-tag">вручную</em>}</span>
              )}
              <span className="memory-actions">
                <button type="button" className="icon-button" title="Изменить" aria-label={`Изменить: ${item.content}`} disabled={busy} onClick={() => setEditing({ id: item.id, text: item.content })}><Pencil aria-hidden="true" /></button>
                <button type="button" className="icon-button" title="Удалить" aria-label={`Удалить: ${item.content}`} disabled={busy} onClick={() => act(() => remove(item))}><Trash2 aria-hidden="true" /></button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="memory-add">
        <input
          className="pref-input"
          value={draft}
          maxLength={MAX}
          placeholder="Добавить запись"
          aria-label={`Добавить в память: ${title}`}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); submit(); } }}
        />
        <button type="button" className="pref-button" disabled={busy || !draft.trim()} onClick={submit}>Добавить</button>
        {items.length > 0 && <button type="button" className="pref-button quiet danger" disabled={busy} onClick={() => act(clear)}>Очистить</button>}
      </div>
    </Row>
  );
}

interface Suggestion { id: number; kind: 'correction' | 'skill'; content: string }

function Suggestions({ projectId, say, changed }: { projectId: number | null; say: Say; changed: (memory: Memory) => void }) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const query = projectId ? `?project_id=${projectId}` : '';
    void api<Suggestion[]>('/api/memory/suggestions' + query, { signal: controller.signal }).then((rows) => {
      if (!controller.signal.aborted && Array.isArray(rows)) setItems(rows);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [projectId]);
  const decide = (item: Suggestion, save: boolean) => guarded(async () => {
    if (busy) return;
    const owner = data.get().account?.user?.id;
    const current = () => owner === data.get().account?.user?.id;
    setBusy(true);
    try {
      if (save) {
        const skill = item.kind === 'skill';
        const form = await inputDialog(skill ? 'Сохранить навык' : 'Запомнить исправление', [
          ...(skill ? [{ name: 'name', label: 'Название навыка', required: true }] : []),
          { name: 'text', label: skill ? 'Инструкция' : 'Правило', type: 'textarea', value: item.content, required: true },
          ...(!skill && projectId ? [{ name: 'scope', label: 'Где применять', type: 'select' as const, value: 'project',
            options: [{ value: 'project', label: 'В этом проекте' }, { value: 'user', label: 'Во всех проектах' }] }] : []),
        ], 'Сохранить', 'Проверьте текст и уберите частные данные. Разрешения не изменятся.');
        if (!form?.text?.trim() || !current()) return;
        if (skill) {
          await post('/api/skills?create_only=true', { name: form.name, workflow: { instructions: form.text } });
          await loadSkills(true);
        } else {
          const memory = await post<Memory>('/api/memory', { scope: form.scope ?? 'user', project_id: projectId, content: form.text });
          if (current()) changed(memory);
        }
        if (!current()) return;
        say('Сохранено');
      }
      await del(`/api/memory/suggestions/${item.id}`);
      setItems((rows) => rows.filter((row) => row.id !== item.id));
    } finally { setBusy(false); }
  });
  if (!items.length) return null;
  return <Row title="Предложения" stack>
    <ul className="memory-suggestions" aria-label="Предложения">
      {items.map((item) => {
        const skill = item.kind === 'skill';
        const Icon = skill ? WandSparkles : Bookmark;
        return (
          <li key={item.id}>
            <div className="memory-suggestion-copy">
              <Icon aria-hidden="true" />
              <span><small>{skill ? 'Навык' : 'Исправление'}</small>{item.content}</span>
            </div>
            <div className="memory-suggestion-actions">
              <button type="button" className="pref-button" disabled={busy} onClick={decide(item, true)}>{skill ? 'Создать навык' : 'Запомнить'}</button>
              <button type="button" className="pref-button quiet" disabled={busy} onClick={decide(item, false)}>Пропустить</button>
            </div>
          </li>
        );
      })}
    </ul>
  </Row>;
}
