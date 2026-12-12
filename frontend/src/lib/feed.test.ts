import { describe, expect, it } from 'vitest';
import { buildFeed, projectVariants, type FeedInput } from './feed';
import type { Message } from './journal';

const base: FeedInput = {
  development: false, chatId: 'chat_1', messages: [], optimistic: null, live: [], alias: {}, sent: {}, selectedVariants: new Map(),
  plan: null, running: false, deltaSeen: false, runId: null, cloudWork: false, contextOperation: '',
};
const user = (id: string, content = 'q'): Message => ({ id, role: 'user', content });
const answer = (id: string, content = 'a', extra: Partial<Message> = {}): Message => ({ id, role: 'assistant', content, ...extra });

describe('feed', () => {
  it('сохраняет порядок и пропускает пустые сообщения', () => {
    const items = buildFeed({ ...base, messages: [user('1'), answer('2', ''), answer('3')] });
    expect(items.map((item) => item.key)).toEqual(['m:1', 'm:3']);
  });

  it('временное сообщение отправителя стоит в конце, а сообщение сервера занимает его ключ', () => {
    const optimistic = user('pending-user', 'привет');
    expect(buildFeed({ ...base, messages: [answer('2')], optimistic }).at(-1)?.key).toBe('m:pending-user');
    const items = buildFeed({ ...base, messages: [answer('2'), user('5', 'привет')], alias: { 5: 'm:pending-user' } });
    expect(items.map((item) => item.key)).toEqual(['m:2', 'm:pending-user']);
  });

  it('ключи в ленте не повторяются, даже если два сообщения заняли один временный ключ', () => {
    // старые сборки давали всем отправкам один номер pending-user: узлы оставались в ленте навсегда
    const items = buildFeed({
      ...base, development: true,
      messages: [user('5', 'Странно'), answer('6'), user('7', 'Странно'), answer('8')],
      alias: { 5: 'm:pending-user', 7: 'm:pending-user' },
      optimistic: user('pending-user', 'Странно'),
    });
    const keys = items.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(['m:pending-user', 'm:6', 'm:7', 'm:8']);
  });

  it('повтор id с сервера тоже получает свой ключ', () => {
    const keys = buildFeed({ ...base, development: true, messages: [user('5', 'а'), answer('6'), user('5', 'а'), answer('9')] }).map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('варианты ответа Докки сворачиваются в выбранный', () => {
    const messages = [user('u'), answer('a1', 'один'), answer('a2', 'два', { branch_of: 'a1' })];
    const chosen = projectVariants(messages, 'c', new Map());
    expect(chosen.map((item) => item.id)).toEqual(['u', 'a2']);
    expect(chosen[1]?.metadata?.cloud_variant).toMatchObject({ index: 1, ids: ['a1', 'a2'] });
    expect(chosen[1]?.content).toBe('два');
    expect(projectVariants(messages, 'c', new Map([['c:a1', 'a1']]))[1]?.content).toBe('один');
  });

  it('в разработке показывает ожидание, пока нет ни ответа, ни текста', () => {
    const messages = [user('1')];
    expect(buildFeed({ ...base, development: true, messages, running: true }).at(-1)?.kind).toBe('waiting');
    expect(buildFeed({ ...base, development: true, messages, running: true, deltaSeen: true }).some((item) => item.kind === 'waiting')).toBe(false);
  });

  it('вставляет план после журнала своего хода', () => {
    const turn = { id: 7, status: 'completed' };
    const messages: Message[] = [
      user('1'),
      { id: 2, role: 'assistant', content: '', metadata: { kind: 'activity', channel: 'commentary', status: 'completed', turn_id: 7, turn, events: [{ event: 'tool.call', data: { id: 'a', name: 'file.read' } }] } },
      answer('3', 'итог', { metadata: { channel: 'final', status: 'completed', turn_id: 7, turn } }),
    ];
    const items = buildFeed({
      ...base, development: true, messages, plan: { turn_id: 7, tracking_steps: [{ title: 'Шаг', status: 'running' }], document: '# План' },
    });
    expect(items.map((item) => item.kind)).toEqual(['message', 'journal', 'message', 'plan-approval', 'live-plan']);
  });

  it('вложения отправленного сообщения возвращаются в ленту', () => {
    const items = buildFeed({ ...base, messages: [user('5', 'файл')], sent: { 5: [{ id: 1, name: 'a.txt' }] } });
    expect(items[0]?.kind === 'message' && items[0].message.attachments).toHaveLength(1);
  });
});

it('сворачивает длинную цепочку вариантов и сохраняет циклические записи', () => {
  const chain = Array.from({ length: 10000 }, (_, i) => answer(String(i), 'ответ', i ? { branch_of: String(i - 1) } : {}));
  expect(projectVariants(chain, 'c', new Map()).map((item) => item.id)).toEqual(['9999']);
  const cycle = [answer('a', '1', { branch_of: 'b' }), answer('b', '2', { branch_of: 'a' })];
  expect(projectVariants(cycle, 'c', new Map())).toEqual(cycle);
});
