import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestPanel } from './ComposerParts';

const respond = vi.hoisted(() => vi.fn());
const current = vi.hoisted(() => ({ payload: null as Record<string, unknown> | null }));
vi.mock('../../state/chat', () => ({ changeChatModel: vi.fn() }));
vi.mock('../../state/chatCore', () => ({ useChat: (select: (state: unknown) => unknown) => select({ requests: [{ id: 7, kind: 'approval', payload: current.payload ?? { name: 'file.create', arguments: { path: 'src/main.ts', content: 'private file body' } } }] }) }));
vi.mock('../../state/chatAgent', () => ({ respondRequest: respond }));
vi.mock('../../state/overlay', () => ({ guarded: (callback: unknown) => callback }));
vi.mock('../../state/actions', () => ({ openFolder: vi.fn() }));
vi.mock('../../state/queue', () => ({ editQueueItem: vi.fn(), removeQueueItem: vi.fn(), resumeQueue: vi.fn(), runQueueItemNow: vi.fn() }));
vi.mock('../../state/skills', () => ({ attachSkill: vi.fn(), detachSkill: vi.fn(), groupSkills: vi.fn(), loadSkills: vi.fn(), useSkills: vi.fn() }));
afterEach(() => { current.payload = null; cleanup(); vi.clearAllMocks(); });

describe('подтверждение действия', () => {
  it('показывает каждый путь один раз и оставляет четвёртый в подробностях', () => {
    const files = ['src/a,b.ts', 'z.ts', 'a.ts', 'b.ts'];
    current.payload = {
      name: 'patch.apply', arguments: { patch: files.map(path => `*** Update File: ${path}`).join('\n') },
      action: { title: 'Изменить файлы', target: [...files].sort().join(', '), outside_project: ['z.ts'] },
    };
    const { container } = render(<RequestPanel />);
    const list = container.querySelectorAll('.approval-body > .approval-scope');
    expect(list).toHaveLength(1);
    expect(list[0]!.textContent).toBe('«src/a,b.ts», z.ts, a.ts и ещё 1');
    expect(list[0]!.querySelectorAll('bdi')).toHaveLength(3);
    expect(screen.getByText('b.ts').closest('details')).toBeTruthy();
    expect(screen.getByText(/Файл вне папки/)).toBeTruthy();
    expect(screen.queryByText([...files].sort().join(', '))).toBeNull();
  });

  it('убирает ID окна и имя инструмента, сохраняет предупреждение, координаты и аргументы запроса', async () => {
    const args = { app: 'TextEdit', window_id: 'f04ab873', command: 'native-click', x: 42, y: 80 };
    current.payload = {
      name: 'computer.use', arguments: args,
      action: { title: 'Нажать элемент окна', target: 'TextEdit', detail: 'действие: native-click\nTextEdit · f04ab873\nЕсли окно перекрыто\nx: 42\ny: 80' },
    };
    const { container } = render(<RequestPanel />);
    expect(screen.getByText('TextEdit')).toBeTruthy();
    expect(container.textContent).not.toMatch(/f04ab873|native-click/);
    expect(screen.getByText(/Если окно перекрыто/).textContent).toContain('x: 42, y: 80');
    fireEvent.click(screen.getByRole('button', { name: 'Нажать элемент' }));
    await waitFor(() => expect(respond).toHaveBeenCalledWith(expect.objectContaining({ payload: current.payload }), { approved: true }));
    expect(args.window_id).toBe('f04ab873');
  });

  it('показывает адрес страницы один раз без учётных данных и параметров', () => {
    const url = 'http://user:password@localhost:3000?key=private#token';
    current.payload = {
      name: 'ui.verify', arguments: { vision: true, url },
      action: { title: 'Передать снимки', target: url, detail: 'Снимки сохранятся в чате' },
    };
    const { container } = render(<RequestPanel />);
    expect(screen.getByText('http://localhost:3000/')).toBeTruthy();
    expect(container.textContent).not.toMatch(/password|private|token/);
    expect(screen.getByText('Снимки сохранятся в чате')).toBeTruthy();
  });

  it('показывает отклонение слева, разрешение справа и раскрывает детали Lucide стрелкой', async () => {
    const { container } = render(<RequestPanel />);
    const buttons = [...container.querySelectorAll('.approval-panel .actions button')];
    expect(buttons.map((button) => button.textContent)).toEqual(['Отклонить', 'Создать файл']);
    const details = container.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(container.querySelector('summary svg.lucide-chevron-right')).toBeTruthy();
    fireEvent.click(screen.getByText('Что будет сделано'));
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(container.querySelector('summary svg.lucide-chevron-down')).toBeTruthy();
    expect(screen.queryByText('private file body')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), { approved: false });
    const allow = screen.getByRole('button', { name: 'Создать файл' }) as HTMLButtonElement;
    expect(allow.disabled).toBe(true);
    fireEvent.click(allow);
    expect(respond).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(allow.disabled).toBe(false));
    fireEvent.click(allow);
    await waitFor(() => expect(allow.disabled).toBe(false));
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), { approved: true });
  });
});

it.each([
  ['native-view', 'Разрешить окно'],
  ['native-open', 'Открыть и разрешить'],
  ['native-screen', 'Разрешить весь экран'],
  ['screen-view', 'Передать снимки модели'],
  ['native-click', 'Нажать элемент'],
  ['native-fill', 'Заполнить поле'],
])('показывает область и точное действие %s до раскрытия', (command, label) => {
  current.payload = { name: 'computer.use', arguments: { command }, action: { title: 'Проверка', detail: 'Область действия' } };
  render(<RequestPanel />);
  expect(screen.getByRole('button', { name: label })).toBeTruthy();
  expect(screen.getAllByText('Область действия').some(el => !el.closest('details'))).toBe(true);
});
