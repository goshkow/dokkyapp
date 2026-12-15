/* Запросы агента, план и изменения проекта. */
import { api, post } from '../lib/api';
import { notify, confirmDialog } from './overlay';
import { onAnswered } from './chatActivity';
import { view } from './view';
import { chat, currentChatId, followFeed, isDevelopment, stale, setStatus } from './chatCore';
import type { AgentRequest, Change, PlanSnapshot, PlanStep } from './chatTypes';

/* подтверждения и вопросы агента */
let requestSerial = 0;
const responding = new Set<string>();
const requestKey = (item: AgentRequest) => `${item.turn_id}:${item.id}`;

export async function showRequests(): Promise<void> {
  const id = currentChatId();
  if (id == null || !isDevelopment()) return;
  const version = view.get().version;
  const serial = ++requestSerial;
  const requests = await api<AgentRequest[]>('/api/agent/requests');
  if (serial !== requestSerial || stale(version, id) || !isDevelopment()) return;
  chat.set({ requests: requests.filter((request) => request.chat_id === undefined || String(request.chat_id) === String(id)) });
}

export async function respondRequest(
  request: AgentRequest,
  payload: { approved?: boolean; scope?: 'project_edits'; answer?: string; answers?: { selected: string[]; text: string }[] },
): Promise<void> {
  const id = currentChatId();
  const version = view.get().version;
  const key = requestKey(request);
  if (id == null || !isDevelopment() || responding.has(key)
    || (request.chat_id != null && String(request.chat_id) !== String(id))
    || !chat.get().requests.some((item) => requestKey(item) === key)) return;
  responding.add(key);
  try {
    await post(`/api/agent/requests/${request.id}/respond`, request.turn_id == null ? payload : { ...payload, turn_id: request.turn_id });
    if (stale(version, id) || !isDevelopment()) return;
    requestSerial += 1;
    const requests = chat.get().requests.filter((item) => requestKey(item) !== key);
    chat.set({ requests });
    onAnswered(id, requests.length);
    if (!requests.length && chat.get().running) setStatus('Продолжаю выполнение…');
  } finally {
    responding.delete(key);
    // ответ мог сохраниться даже при разрыве связи, а за ним уже появился следующий вопрос
    if (!stale(version, id)) void showRequests().catch(() => undefined);
  }
}

/* план */
export interface PlanTurnState { active: boolean; turn?: { id?: number | string; status?: string } }

const sameTurn = (left: unknown, right: unknown): boolean => left != null && right != null && String(left) === String(right);
const trackingTurn = (plan: PlanSnapshot) => plan.tracking_turn_id ?? plan.turn_id;

/** сохранённый running остаётся исходным: повтор хода сможет снова показать выполнение */
export function planDisplaySteps(steps: PlanStep[], status?: string): PlanStep[] {
  const stopped = status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : ['interrupted', 'completed'].includes(status ?? '') ? 'interrupted' : null;
  return stopped ? steps.map((step) => step.status === 'running' ? { ...step, status: stopped } : step) : steps;
}

export function setPlanTurnState(state: PlanTurnState): void {
  const plan = chat.get().plan;
  if (!plan || !sameTurn(trackingTurn(plan), state.turn?.id)) return;
  const status = state.active ? 'running' : state.turn?.status === 'running' ? 'interrupted' : state.turn?.status;
  if (status) chat.set({ plan: { ...plan, tracking_status: status } });
}

export function setPlan(raw: PlanSnapshot): void {
  const previous = chat.get().plan;
  let snapshot: PlanSnapshot = { ...raw };
  // документ и статус приходят не с каждым событием, сохраняем их только для своего хода
  if (previous && sameTurn(previous.turn_id, raw.turn_id)) snapshot = { ...previous, ...raw, document: raw.document ?? previous.document };
  const turn = trackingTurn(snapshot);
  if (raw.tracking_status == null && !sameTurn(trackingTurn(previous ?? {}), turn)) delete snapshot.tracking_status;
  if (snapshot.tracking_status == null && turn != null) {
    const message = chat.get().messages.findLast((item) => sameTurn(item.metadata?.turn?.id ?? item.metadata?.turn_id, turn));
    snapshot.tracking_status = message?.metadata?.turn?.status;
  }
  const steps = raw.tracking_steps ?? raw.steps ?? [];
  chat.set({ plan: { ...snapshot, tracking_steps: Array.isArray(steps) ? steps : [] } });
  followFeed();
}

export const clearPlan = (): void => chat.set({ plan: null });

/* изменения */
export function setChanges(changes: Change[] | Change | null | undefined): void {
  const list = Array.isArray(changes) ? changes : changes ? [changes] : [];
  const selection = chat.get().changeSelection;
  chat.set({ changes: list, changeSelection: list.length ? selection : null });
}

export const selectChange = (key: string): void => chat.set({ changeSelection: key });

interface CheckpointFile { path: string; action: 'restore' | 'delete' | 'create'; conflict: boolean }

/** Откат всех правок хода агента; файлы, изменённые после агента, не трогаются. */
export async function restoreTurn(turnId: number, afterSync: () => Promise<void>): Promise<void> {
  const preview = await api<{ files: CheckpointFile[] }>(`/api/turns/${turnId}/checkpoint`);
  if (!preview.files.length) {
    notify('В этом ходе нет правок, которые можно откатить');
    return;
  }
  const free = preview.files.filter((file) => !file.conflict);
  const busy = preview.files.filter((file) => file.conflict).map((file) => file.path);
  if (!free.length) throw new Error('Все файлы хода изменились после агента: откат остановлен, чтобы не затереть эти правки');
  const verbs = { restore: 'вернуть', delete: 'удалить созданный агентом', create: 'восстановить удалённый' } as const;
  const lines = free.slice(0, 12).map((file) => `${file.path} - ${verbs[file.action]}`);
  if (free.length > 12) lines.push(`и ещё ${free.length - 12}`);
  if (busy.length) lines.push(`Не трогаем (изменены после агента): ${busy.join(', ')}`);
  if (!(await confirmDialog('Откатить весь ход агента?', lines.join('\n'), 'Откатить'))) return;
  const result = await post<{ restored: boolean; reason?: string; conflicts?: string[] }>(
    `/api/turns/${turnId}/checkpoint/restore`, { paths: free.map((file) => file.path) },
  );
  if (!result.restored) {
    throw new Error(result.conflicts?.length ? `Файлы изменились во время отката: ${result.conflicts.join(', ')}` : result.reason || 'Откат не выполнен');
  }
  await afterSync();
  notify('Правки хода отменены, откат можно отменить в изменениях');
}

interface RollbackResult { rolled_back: boolean; reason?: string; error?: string; conflicts?: string[] }

export const rollbackError = (result: RollbackResult): string => {
  if (result.conflicts?.length) return `Файл изменился после агента, откат остановлен, чтобы не затереть правки: ${result.conflicts.join(', ')}. Можно откатить отдельные куски.`;
  if (result.reason === 'change set already rolled back') return 'Эти изменения уже откатаны';
  return result.error || result.reason || 'Откат не выполнен';
};

export async function rollbackChange(id: Change['id'], fileCount: number, afterSync: () => Promise<void>): Promise<void> {
  const text = fileCount > 1
    ? `Будет отменён весь набор изменений. Файлов: ${fileCount}. Это затронет не только открытый файл.`
    : 'Изменение выбранного файла будет отменено';
  if (!(await confirmDialog('Откатить изменения?', text, 'Откатить'))) return;
  const result = await post<RollbackResult>(`/api/changes/${id}/rollback`);
  if (!result.rolled_back) throw new Error(rollbackError(result));
  await afterSync();
  notify('Изменения отменены');
}

/** Откат одного куска diff: файл сверяется на сервере, отказ объясняет почему и ничего не пишет. */
export async function rollbackHunk(id: Change['id'], path: string, hunk: string, afterSync: () => Promise<void>): Promise<void> {
  const result = await post<RollbackResult>(`/api/changes/${id}/rollback-hunk`, { path, hunk });
  if (!result.rolled_back) throw new Error(result.error || 'Кусок не откатился');
  await afterSync();
  notify('Кусок откатан, вернуть его можно в списке изменений');
}
