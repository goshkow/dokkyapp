import { expect, it } from 'vitest';

it('сначала показывает ожидающие ответа задачи и сохраняет порядок остальных', async () => {
  const { activityOrder } = await import('./TasksPage');
  const tasks = [{ status: 'completed' }, { status: 'queued' }, { status: 'running' }, { status: 'running', asking: true }];
  expect(activityOrder(tasks as Parameters<typeof activityOrder>[0]).map((run) => run.status))
    .toEqual(['waiting', 'running', 'queued', 'completed']);
  expect(tasks[3]?.status).toBe('running');
});
