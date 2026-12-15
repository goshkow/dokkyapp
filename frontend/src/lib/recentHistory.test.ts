import { expect, it, vi } from 'vitest';
import { RecentHistory } from './recentHistory';

it('изолирует аккаунты, проекты и редакции чата, ограничивает время и объём', () => {
  const cache = new RecentHistory();
  const chat = { id: 1, title: 'А', project_id: 2, updated_at: '1' };
  const page = [{ id: 5, role: 'user' as const, content: 'текст' }];
  cache.put('one', chat, page);
  expect(cache.get('one', chat)).toEqual(page);
  expect(cache.get('two', chat)).toEqual([]);
  expect(cache.get('one', { ...chat, project_id: 3 })).toEqual([]);
  expect(cache.get('one', { ...chat, updated_at: '2' })).toEqual([]);
  cache.put('one', chat, [{ id: 6, role: 'user', content: 'x'.repeat(520000) }]);
  expect(cache.get('one', chat)).toEqual([]);
  cache.put('one', chat, page);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121000);
  expect(cache.get('one', chat)).toEqual([]);
  clock.mockRestore();
});
