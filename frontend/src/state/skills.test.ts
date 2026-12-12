import { beforeEach, describe, expect, it, vi } from 'vitest';

const network = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../lib/api', () => ({ api: network.api }));

import { composer } from './composer';
import { loadSkills, resetSkills, skillsStore } from './skills';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const skill = { id: 1, name: 'Вопросы', description: 'Писать вопросы', builtin: false, category: 'Мои навыки', workflow: {} };

describe('каталог навыков', () => {
  beforeEach(() => { network.api.mockReset(); resetSkills(); });

  it('обновляет каталог после создания, если прежний запрос ещё выполняется', async () => {
    const first = deferred<unknown>();
    network.api.mockReturnValueOnce(first.promise).mockResolvedValueOnce([skill]);
    const loading = loadSkills();
    void loadSkills(true);
    first.resolve([]);
    await loading;
    await vi.waitFor(() => expect(skillsStore.get().items).toEqual([skill]));
    expect(network.api).toHaveBeenCalledTimes(2);
  });

  it('при выходе очищает выбранные навыки и не применяет старый ответ', async () => {
    const first = deferred<unknown>();
    network.api.mockReturnValueOnce(first.promise);
    const loading = loadSkills();
    composer.set({ skills: [{ id: 1, name: 'Вопросы' }] });
    resetSkills();
    first.resolve([skill]);
    await loading;
    expect(skillsStore.get().items).toEqual([]);
    expect(skillsStore.get().loaded).toBe(false);
    expect(composer.get().skills).toEqual([]);
  });
});
