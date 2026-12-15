/* Состояние чатов режима кода для меню, как на сайте Докки: агент работает (крутилка), ждёт ответа человека
   (оранжевая точка) или закончил, пока чат не открыт (синяя точка до открытия чата). */
import { post } from '../lib/api';
import { announceAgentNotice, setNoticeGate, type AgentNoticeKind } from '../lib/bridge';
import { readJson, writeJson } from '../lib/storage';
import { createStore, useStore } from '../lib/store';
import type { Chat } from '../lib/types';
import { data } from './data';
import { ui } from './ui';
import { view } from './view';

export type Activity = 'working' | 'question';
export type ChatMark = Activity | 'done' | null;

interface ActivityState {
  activity: Record<string, Activity>;
  done: Record<string, true>;
}

const DONE_KEY = 'dokky.code.done-chats';
const DONE_LIMIT = 200;

const restored = (): Record<string, true> => {
  const list = readJson<unknown>(DONE_KEY, []);
  return Array.isArray(list) ? Object.fromEntries(list.filter((id) => typeof id === 'string').slice(-DONE_LIMIT).map((id) => [id, true as const])) : {};
};

declare global {
  interface Window {
    /** Хост окна сообщает, на переднем ли оно плане: от этого зависит, прочитан ли открытый чат. */
    koddiWindowActive?: (active: boolean) => void;
  }
}

setNoticeGate(() => data.get().settings.agent_notifications !== false);

export const chatActivity = createStore<ActivityState>({ activity: {}, done: restored() });

export const useProjectMark = (chats: Chat[]): ChatMark => useStore(chatActivity, (state) => {
  for (const mark of ['question', 'working'] as const) {
    if (chats.some(chat => state.activity[String(chat.id)] === mark)) return mark;
  }
  return chats.some(chat => state.done[String(chat.id)]) ? 'done' : null;
});
export const useChatMark = (id: Chat['id']): ChatMark => useStore(chatActivity, (state) => state.activity[String(id)] ?? (state.done[String(id)] ? 'done' : null));

/** Открытый в режиме кода чат человек и так видит: отметка «готово» ему не нужна. */
// окно сообщает, на переднем ли оно плане (koddiWindowActive); в браузере без окна хватает видимости вкладки
let windowActive = true;
const onScreen = (): boolean => windowActive && document.visibilityState === 'visible';

const viewing = (id: string): boolean =>
  ui.get().scope === 'development' && String(view.get().chat?.id ?? '') === id && onScreen();

/** Чат прочитан в окне: сервер передаёт это сайту, и там чат компьютера тоже прочитан. Сервер сам отбрасывает повторы. */
function reportSeen(id: string): void {
  if (/^[0-9]+$/.test(id)) void post(`/api/chats/${id}/seen`).catch(() => undefined);
}

/** Агент закончил или спрашивает: хост покажет системное уведомление, если окно не на переднем плане. */
function notice(id: string, kind: AgentNoticeKind): void {
  if (!/^[0-9]+$/.test(id)) return;
  const title = data.get().localChats.find((chat) => String(chat.id) === id)?.title ?? '';
  announceAgentNotice(Number(id), kind, title);
}

function saveDone(done: Record<string, true>): void {
  writeJson(DONE_KEY, Object.keys(done).slice(-DONE_LIMIT));
}

/** live - переход пришёл событием хода; сверка со списком сервера (перезапуск окна) уведомлений не шлёт. */
function update(id: string, next: Activity | null, live = false, ask: 'question' | 'approval' = 'question'): void {
  const { activity, done } = chatActivity.get();
  const previous = activity[id];
  if (previous === next) return;
  if (live && next === 'question') notice(id, ask);
  if (live && !next && previous) notice(id, 'done');
  const patch: Partial<ActivityState> = {};
  const activityNext = { ...activity };
  if (next) activityNext[id] = next;
  else delete activityNext[id];
  patch.activity = activityNext;
  if (next && done[id]) {
    const doneNext = { ...done };
    delete doneNext[id];
    patch.done = doneNext;
  } else if (!next && previous) {
    if (viewing(id)) reportSeen(id);
    else patch.done = { ...done, [id]: true };
  }
  chatActivity.set(patch);
  if (patch.done) saveDone(patch.done);
}

// когда в чате последний раз спросили и ответили: список, запрошенный до ответа, не должен вернуть точку
// порядок событий считается счётчиком: вопрос и ответ бывают в одну миллисекунду
let order = 0;
const askedAt: Record<string, number> = {};
const answeredAt: Record<string, { order: number; at: number }> = {};
const STALE_LIST_MS = 10_000;

const answeredRecently = (id: string): boolean => {
  const answered = answeredAt[id];
  return answered !== undefined && answered.order > (askedAt[id] ?? 0) && Date.now() - answered.at < STALE_LIST_MS;
};

/** Список чатов с сервера - источник правды: ходы, закончившиеся без события (перезапуск окна), тоже снимаются. */
export function applyChatActivity(chats: Chat[]): void {
  const known = new Set(chats.map((chat) => String(chat.id)));
  for (const chat of chats) {
    const id = String(chat.id);
    const next = chat.activity ?? null;
    update(id, next === 'question' && answeredRecently(id) ? 'working' : next);
  }
  for (const id of Object.keys(chatActivity.get().activity)) if (!known.has(id)) update(id, null);
  const { done } = chatActivity.get();
  const kept = Object.fromEntries(Object.keys(done).filter((id) => known.has(id)).map((id) => [id, true as const]));
  if (Object.keys(kept).length !== Object.keys(done).length) {
    chatActivity.set({ done: kept });
    saveDone(kept);
  }
}

export function onRunState(chatId: number, active: boolean): void {
  const id = String(chatId);
  if (!active) update(id, null, true);
  else if (chatActivity.get().activity[id] !== 'question') update(id, 'working', true);
}

/** kind - вид запроса агента: подтверждение действия или вопрос; в меню оба ждут человека, а уведомление у них разное. */
export function onQuestion(chatId: number, asking: boolean, kind: string = 'question'): void {
  const id = String(chatId);
  order += 1;
  if (asking) askedAt[id] = order;
  else answeredAt[id] = { order, at: Date.now() };
  if (asking) update(id, 'question', true, kind === 'approval' ? 'approval' : 'question');
  else if (chatActivity.get().activity[id] === 'question') update(id, 'working', true);
}

/** Человек ответил в этом окне: точка снимается сразу, не дожидаясь события шины (оно может потеряться). */
export function onAnswered(chatId: Chat['id'] | null | undefined, pending: number): void {
  if (pending > 0 || chatId == null || !/^[0-9]+$/.test(String(chatId))) return;
  onQuestion(Number(chatId), false);
}

export function markSeen(chatId: Chat['id'] | null | undefined): void {
  const id = String(chatId ?? '');
  const { done } = chatActivity.get();
  if (!id || !done[id]) return;
  const next = { ...done };
  delete next[id];
  chatActivity.set({ done: next });
  saveDone(next);
}

// открытый чат снимает свою синюю точку; так же при возврате в окно
let lastSeen = '';
const seeOpen = (returned = false) => {
  const id = String(view.get().chat?.id ?? '');
  if (ui.get().scope !== 'development' || !onScreen()) return;
  if (id && (id !== lastSeen || chatActivity.get().done[id])) markSeen(id);
  if (id && (id !== lastSeen || returned)) reportSeen(id);
  lastSeen = id;
};
view.subscribe(() => seeOpen());
// список чатов приходит с сервера при загрузке и по событиям: состояние меню сверяется с ним
let lastChats: Chat[] | null = null;
data.subscribe(() => {
  const chats = data.get().localChats;
  if (chats === lastChats) return;
  lastChats = chats;
  applyChatActivity(chats);
});
ui.subscribe(() => seeOpen());
export const WINDOW_ACTIVE = 'koddi:window-active';

document.addEventListener('visibilitychange', () => seeOpen(true));
window.koddiWindowActive = (active: boolean) => {
  windowActive = active;
  if (active) seeOpen(true);
  window.dispatchEvent(new CustomEvent(WINDOW_ACTIVE, { detail: active }));
};
