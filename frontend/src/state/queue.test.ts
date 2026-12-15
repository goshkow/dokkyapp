import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  draft: { text: 'Задача', attachments: [{ id: 1 }], skills: [{ id: 10 }], agentMode: 'development', focus: 0 } as Record<string, any>,
  screen: { version: 1, chat: { id: 1 } },
  state: { queue: null as unknown, running: false },
  post: vi.fn(), api: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api: env.api, post: env.post }));
vi.mock('./chatCore', () => ({
  chat: { get: () => env.state, set: (change: object) => Object.assign(env.state, change) },
  currentChatId: () => env.screen.chat.id, stale: (version: number, id: number) => env.screen.version !== version || env.screen.chat.id !== id,
  ctl: { view: { signal: new AbortController().signal } }, hooks: {}, isDevelopment: () => true, pinFeed: vi.fn(), selectedLocalModel: () => 'dokky-code',
}));
vi.mock('./access', () => ({ requireDeveloper: () => true }));
vi.mock('./composer', () => ({
  draftFits: () => true,
  draftContent: () => env.draft.text.trim() || (env.draft.attachments.length ? 'Вложения' : ''),
  attachmentsReady: () => true, PLACEHOLDER_TEXTS: ['Вложения'],
  composer: { get: () => env.draft, set: (change: object) => { env.draft = { ...env.draft, ...change }; } },
}));
vi.mock('./data', () => ({ data: { get: () => ({ settings: {} }), set: vi.fn() } }));
vi.mock('./overlay', () => ({ inputDialog: vi.fn() }));
vi.mock('./skills', () => ({ skillsStore: { get: () => ({ items: [{ id: 5, name: 'Ревью' }] }) } }));
vi.mock('./view', () => ({ view: { get: () => env.screen } }));
import { editQueueItem, enqueueDraft, interruptAndSend, resetQueue } from './queue';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  resetQueue(); vi.clearAllMocks();
  env.draft = { text: 'Задача', attachments: [{ id: 1 }], skills: [{ id: 10 }], agentMode: 'development', focus: 0 };
  env.screen = { version: 1, chat: { id: 1 } };
  env.api.mockResolvedValue({ items: [], paused: false });
});

describe('однократная отправка очереди', () => {
  it('добавляет один запрос и сохраняет введённое и новые вложения за время POST', async () => {
    const request = deferred<unknown>(); env.post.mockReturnValue(request.promise);
    const first = enqueueDraft();
    expect(env.draft.text).toBe('');
    expect(env.draft.attachments).toEqual([]);
    expect(await enqueueDraft()).toBeNull();
    env.draft = { ...env.draft, text: 'Следующая задача', attachments: [...env.draft.attachments, { id: 2 }], skills: [...env.draft.skills, { id: 20 }] };
    request.resolve({ items: [], paused: false }); await first;
    expect(env.post).toHaveBeenCalledTimes(1);
    expect(env.draft.text).toBe('Следующая задача');
    expect(env.draft.attachments).toEqual([{ id: 2 }]);
    expect(env.draft.skills).toEqual([{ id: 20 }]);
  });
  it('после сетевого отказа повторяет тот же ключ без дублирования', async () => {
    env.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ items: [], paused: false });
    await expect(enqueueDraft()).rejects.toThrow('offline');
    expect(env.draft.text).toBe('Задача');
    expect(env.draft.attachments).toEqual([{ id: 1 }]);
    expect(env.draft.skills).toEqual([{ id: 10 }]);
    await enqueueDraft();
    expect(env.post.mock.calls[0]?.[1].request_id).toBe(env.post.mock.calls[1]?.[1].request_id);
  });
  it('старый запрос не блокирует другой чат и не снимает его блокировку', async () => {
    const old = deferred<unknown>(), next = deferred<unknown>();
    env.post.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const first = enqueueDraft();
    env.screen = { version: 2, chat: { id: 2 } }; resetQueue();
    env.draft.text = 'В другом чате';
    const second = enqueueDraft();
    old.resolve({ items: [], paused: false }); await first;
    expect(await enqueueDraft()).toBeNull();
    expect(env.post).toHaveBeenCalledTimes(2);
    next.resolve({ items: [], paused: false }); await second;
    expect(env.draft.text).toBe('');
  });
});

describe('запрос из очереди обратно в поле', () => {
  const item = { id: 'q1', version: 2, status: 'queued', content: 'Из очереди', mode: 'plan', attachment_ids: [7], skill_ids: [5],
    attachments: [{ id: 7, original_name: 'скрин.png', media_type: 'image/png' }] };

  it('возвращает текст, вложения и навыки, а набранный черновик оставляет ниже', async () => {
    await editQueueItem(item);
    expect(env.api.mock.calls[0]).toEqual(['/api/chats/1/queue/q1?version=2', { method: 'DELETE' }]);
    expect(env.draft.text).toBe('Из очереди\n\nЗадача');
    expect(env.draft.attachments.map((file: { id: number }) => file.id)).toEqual([7, 1]);
    expect(env.draft.attachments[0].preview).toBe('/api/attachments/7/content');
    expect(env.draft.skills).toEqual([{ id: 5, name: 'Ревью' }, { id: 10 }]);
    expect(env.draft.agentMode).toBe('plan');
    expect(env.draft.focus).toBe(1);
  });

  it('запрос, который уже ушёл в работу, в поле не возвращает', async () => {
    env.api.mockRejectedValueOnce(new Error('Запрос изменился или уже выполняется'));
    await expect(editQueueItem(item)).rejects.toThrow('уже выполняется');
    expect(env.draft.text).toBe('Задача');
  });
});

it('«отправить сейчас» не останавливает работу, а продвигает запрос', async () => {
  env.post.mockImplementation((path: string, body?: { request_id?: string }) => Promise.resolve(
    path.includes('/queue') ? { paused: false, items: [{ id: body?.request_id, version: 1, status: 'queued', content: 'Задача' }] } : {}));
  await interruptAndSend();
  const paths = env.post.mock.calls.map((call) => String(call[0]));
  expect(paths).toEqual(['/api/chats/1/queue?immediate=true']);
  expect(paths.some((path) => path.includes('stop') || path.includes('cancel'))).toBe(false);
});
