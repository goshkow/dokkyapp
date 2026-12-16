/**
 * Режим чата - страница сайта Докки во фрейме (правила сайта: dokky/docs/APP_SURFACE.md). Разделы, чаты и их вид
 * задаёт сайт, поэтому его изменения приходят без обновления приложения. Главный вид держит фрейм и его токен,
 * меню (и его плитка на macOS) рисует разделы и чаты по состоянию, которое сайт сообщает о себе.
 */
import { api, post } from '../lib/api';
import { cacheGet, cacheSet } from '../lib/cache';
import { connection } from './connection';
import { kickGlass, setGlassSource, type GlassBlock, type GlassFade } from '../lib/glass';
import { exposeStore, isMirror, mirrorStore, remote } from '../lib/mirror';
import { createStore, useStore } from '../lib/store';
import { data, isReady, setCloudBlocksStart } from './data';
import { openBilling } from './settingsUi';
import { setWideCloser } from './panels';
import { ui } from './ui';
import type { Project } from '../lib/types';
import { newChat, onReopen, view } from './view';

const PROTOCOL = 1;
/** Событие окна: Esc со страницы сайта, которому там нечего закрывать. */
export const SITE_ESCAPE = 'koddi:site-escape';
// сайт сам перезапрашивает токен при 401, а приложение меняет его заранее
const RENEW_BEFORE_MS = 120_000;
const HELLO_TIMEOUT_MS = 25_000;
const OVERLAY_ANSWER_MS = 400;
const CACHE_NAME = 'surface';
const CACHE_DELAY_MS = 1500;

export interface SurfaceSection { key: string; label: string; icon: string; active: boolean; badge: boolean }
export interface SurfaceAction { action: string; label: string; danger: boolean }
export interface SurfaceRemote { host_id: string; host_name: string; online: boolean; revoked: boolean }
export interface SurfaceChat {
  id: number;
  group: 'pinned' | 'recent';
  title: string;
  active: boolean;
  working: boolean;
  /** Агент ждёт ответа человека (вопрос или подтверждение), сайт помечает это классом `.chat-asking`. */
  asking: boolean;
  unread: boolean;
  draft: boolean;
  kinds: string[];
  icon: string;
  remote: SurfaceRemote | null;
  workspace: string;
  actions: SurfaceAction[];
}

/** Рамка блока страницы сайта в координатах фрейма; o - видимость с учётом предков. */
export interface SurfaceBox { x: number; y: number; w: number; h: number; r: number; o: number }
/** Поле ввода и «Чат / Поиск» страницы, которые на macOS со стеклом рисует приложение (state/siteField.ts). */
export interface SiteWorkspace { kind: 'remote' | 'cloud'; name: string; online: boolean }
/** Режим на новом экране чата: положение внутри плитки меряет страница сайта, кадр за кадром. */
export interface SiteTab {
  id: string;
  label: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  o: number;
  font: number;
  gap: number;
  selected: boolean;
  open: boolean;
  icon: string;
  iconW: number;
  iconO: number;
}
export interface SiteTabs {
  items: SiteTab[];
  indicator: { x: number; y: number; w: number; h: number } | null;
  /** Вкладки перетекают из шапки к полю: капсула идёт за страницей кадр за кадром, без пружины. */
  morph: boolean;
}

export interface SiteField {
  composer: SurfaceBox | null;
  product: SurfaceBox | null;
  choice: 'chat' | 'search';
  /** Идёт ответ: кнопка отправки останавливает его. */
  busy: boolean;
  /** Есть что отправить: текст или вложения страницы. */
  ready: boolean;
  /** Страница закрыла отправку: компьютер чата не в сети, идёт передача чата. */
  disabled: boolean;
  placeholder: string;
  /** Рамка пилюли компьютера или облачного проекта; нет - пилюлю показывать не надо (нет её или она закрыта слоем). */
  pill: SurfaceBox | null;
  workspace: SiteWorkspace | null;
  /** Новый экран чата: «Чат / Поиск» с режимами. Нет - обычный переключатель из двух вкладок. */
  tabs: SiteTabs | null;
  /** Поле сейчас ищет: вложений нет, слева значок поиска. */
  search: boolean;
  /** Растёт при смене режима: поле приложения вспыхивает, как поле на сайте. */
  flash: number;
  /** Какое поле страницы сейчас рисует приложение: у чата и у каждого раздела оно своё. Пусто - страница этого не сообщает. */
  form: string;
  /** Поле принимает вложения. */
  files: boolean;
  /** Над полем открыт слой страницы (окно, меню, шторка): стекло поля уходит ниже страницы, слой ложится поверх. */
  under: boolean;
}

export interface SurfaceState {
  /** off - сервер не умеет или нет входа: работает свой чат приложения. */
  status: 'off' | 'loading' | 'ready' | 'failed';
  /** Сервер ещё не ответил, есть ли страница: заставка держится и на это время. */
  checking: boolean;
  url: string;
  origin: string;
  /** Этот компьютер в удалённом доступе: его чаты у нас и так свои. */
  hostId: string;
  hostName: string;
  sections: SurfaceSection[];
  chats: SurfaceChat[];
  hasMore: boolean;
  multiChat: boolean;
  product: 'chat' | 'search';
  /** Растёт, когда фрейм нужно открыть заново: другой аккаунт, сбой, «Повторить». */
  epoch: number;
  /** Чат другого компьютера, открытый из режима кода: фрейм показывается поверх. */
  remoteChat: number | null;
  /** Из режима кода открыт раздел «Облако» сайта: фрейм показывается поверх. */
  cloud: boolean;
  /** На странице сайта открыта новость: остальное окно затемняет приложение. */
  overlay: boolean;
  /** На странице открыт редактор, которому нужна вся ширина окна (студия, сайт): левое меню на это время уезжает. */
  wide: boolean;
  /** Что страница умеет сверх первой версии протокола (из hello). */
  features: string[];
  /** Поле ввода и «Чат / Поиск» рисует приложение: нативные, в стекле над лентой. */
  field: boolean;
  siteField: SiteField | null;
}

export const surface = createStore<SurfaceState>({
  status: 'off', checking: false, url: '', origin: '', hostId: '', hostName: '', sections: [], chats: [], hasMore: false, multiChat: true,
  product: 'chat', epoch: 0, remoteChat: null, cloud: false, overlay: false, wide: false, features: [], field: false, siteField: null,
});
export const useSurface = <S,>(selector: (state: SurfaceState) => S): S => useStore(surface, selector);
if (isMirror) mirrorStore('surface', surface);
else exposeStore('surface', surface);
setCloudBlocksStart(() => surface.get().status === 'off');

/** Фрейм сайта виден: режим чата, а в режиме кода - открытый чат другого компьютера или облако. */
export const surfaceShown = (state: SurfaceState = surface.get(), scope = ui.get().scope): boolean =>
  state.status !== 'off' && (scope !== 'development' || state.remoteChat !== null || state.cloud);
/** В режиме чата разделы, чаты и новый чат принадлежат сайту. */
export const surfaceOwnsChat = (scope = ui.get().scope): boolean => scope !== 'development' && surface.get().status !== 'off';

/* разбор состояния от сайта: всё, что пришло из фрейма, проверяется и обрезается */
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
const flag = (value: unknown): boolean => value === true;
// иконки - только SVG в data: URL от самого сайта, они идут в mask-image
const icon = (value: unknown): string => {
  const raw = text(value, 40_000);
  return /^data:image\/svg\+xml;charset=utf-8,[A-Za-z0-9%._~!*'()-]+$/.test(raw) ? raw : '';
};
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const list = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);

function parseRemote(value: unknown): SurfaceRemote | null {
  const item = record(value);
  const host = text(item.host_id, 80);
  if (!host) return null;
  return { host_id: host, host_name: text(item.host_name, 120), online: flag(item.online), revoked: flag(item.revoked) };
}

export function parseState(value: unknown): Pick<SurfaceState, 'sections' | 'chats' | 'hasMore' | 'multiChat' | 'product'> {
  const raw = record(value);
  const sections = list(raw.sections, 24).map((entry) => {
    const item = record(entry);
    return { key: text(item.key, 40), label: text(item.label, 80), icon: icon(item.icon), active: flag(item.active), badge: flag(item.badge) };
  }).filter((item) => /^[a-z][a-z0-9-]*$/.test(item.key) && item.label);
  const chats = list(raw.chats, 500).map((entry) => {
    const item = record(entry);
    return {
      id: Number(item.id),
      group: item.group === 'pinned' ? 'pinned' as const : 'recent' as const,
      title: text(item.title, 300) || 'Новый чат',
      active: flag(item.active), working: flag(item.working), asking: flag(item.asking), unread: flag(item.unread), draft: flag(item.draft),
      kinds: list(item.kinds, 8).map((kind) => text(kind, 30)).filter((kind) => /^[a-z][a-z0-9-]*$/.test(kind)),
      icon: icon(item.icon),
      remote: parseRemote(item.remote),
      workspace: text(item.workspace, 120),
      actions: list(item.actions, 12).map((action) => {
        const fields = record(action);
        return { action: text(fields.action, 40), label: text(fields.label, 80), danger: flag(fields.danger) };
      }).filter((action) => /^[a-z][a-z0-9-]*$/.test(action.action) && action.label),
    };
  }).filter((item) => Number.isSafeInteger(item.id));
  return { sections, chats, hasMore: flag(raw.hasMore), multiChat: raw.multiChat !== false, product: raw.product === 'search' ? 'search' : 'chat' };
}

// сравниваем только разобранные строки фиксированной формы, включая вложенные действия и данные компьютера
function sameRow(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, i) => sameRow(value, b[i]));
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return Object.keys(left).every((key) => sameRow(left[key], right[key]));
}

function reuseRows<T>(previous: T[], next: T[], key: (row: T) => string | number): T[] {
  if (!previous.length) return next.length ? next : previous;
  const byKey = new Map(previous.map((row) => [key(row), row]));
  const rows = next.map((row) => {
    const old = byKey.get(key(row));
    return old && sameRow(old, row) ? old : row;
  });
  return rows.length === previous.length && rows.every((row, i) => row === previous[i]) ? previous : rows;
}

/* связь с фреймом: только главный вид */
let frame: HTMLIFrameElement | null = null;
let renewTimer = 0;
let helloTimer = 0;
let session = 0;
// до первого токена страница команды не принимает: им не за чем уходить раньше
let delivered = false;

function send(type: string, payload: Record<string, unknown> = {}): void {
  const target = frame?.contentWindow;
  const { origin } = surface.get();
  if (target && origin) target.postMessage({ dokkySurface: PROTOCOL, type, ...payload }, origin);
}

export function command(name: string, args: Record<string, unknown> = {}): void {
  if (delivered) send('command', { name, args });
}

const askToken = () => post<{ token: string; expires_in: number }>('/api/dokky/surface/session');
// токен запрашивается вместе с открытием фрейма: страница получит его сразу, как только поздоровается
let tokenAhead: ReturnType<typeof askToken> | null = null;

/** Токен странице; после первого токена - тема, отступы и открытый чат: команды до токена страница не принимает. */
async function sendSession(first = false): Promise<void> {
  const ticket = ++session;
  window.clearTimeout(renewTimer);
  try {
    const ahead = tokenAhead;
    tokenAhead = null;
    const value = await (ahead ?? askToken());
    if (ticket !== session) return;
    send('session', { token: value.token });
    delivered = true;
    if (first) {
      sendTheme();
      layoutProvider();
      if (siteLayer?.open) command('field-layer', siteLayer);
      const { remoteChat, cloud } = surface.get();
      if (remoteChat !== null) command('open-chat', { id: remoteChat });
      else if (cloud) command('open-section', { key: CLOUD });
    }
    renewTimer = window.setTimeout(() => void sendSession(), Math.max(60_000, value.expires_in * 1000 - RENEW_BEFORE_MS));
  } catch {
    if (ticket !== session || !isReady(data.get().account)) return;
    // сеть пропала: повторяем, пока фрейм жив; без токена страница сама покажет ошибку запроса
    renewTimer = window.setTimeout(() => void sendSession(first), 15_000);
  }
}

export function sendTheme(): void {
  command('theme', { theme: ui.get().theme });
}

export function sendLayout(insetLeft: number, insetRight: number, background: string, glass: boolean, field = false, pill = false, under = false, side: number | null = null): void {
  command('layout', { insetLeft, insetRight, background, glass, field, pill, under, ...(side === null ? {} : { side }) });
}

let siteLayer: { open: boolean; menu: SurfaceBox | null } | null = null;
/**
 * Плитки приложения ушли ниже страницы сайта: её лента гаснет под полем, а в сцене и фоне раздела появляются вырезы,
 * иначе непрозрачный фон закрыл бы их целиком. menu - рамка плитки левого меню, когда вниз ушло и оно.
 */
export function setSiteLayer(open: boolean, menu: SurfaceBox | null = null): void {
  const next = { open, menu };
  if (JSON.stringify(next) === JSON.stringify(siteLayer ?? { open: false, menu: null })) return;
  siteLayer = next;
  if (surface.get().features.includes('under')) command('field-layer', next);
}

/** Будит замер поля на странице сайта после возврата в окно: шлёт свежий layout и подтверждает состояние слоя. */
export function wakeSiteField(): void {
  layoutProvider();
  if (surface.get().features.includes('under')) command('field-layer', siteLayer ?? { open: false, menu: null });
}

function parseBox(value: unknown): SurfaceBox | null {
  const box = record(value);
  const [x, y, w, h, r, o] = [box.x, box.y, box.w, box.h, box.r, box.o ?? 1].map(Number) as [number, number, number, number, number, number];
  if (![x, y, w, h, r, o].every(Number.isFinite) || w < 2 || h < 2 || w > 8000 || h > 8000 || Math.abs(x) > 8000 || Math.abs(y) > 8000) return null;
  return { x, y, w, h, r: Math.max(0, Math.min(r, w / 2, h / 2)), o: Math.max(0, Math.min(1, o)) };
}

/** Поле страницы сайта: рамки и состояние кнопки отправки; всё обрезается и проверяется. */
function parseWorkspace(value: unknown): SiteWorkspace | null {
  const item = record(value);
  const name = text(item.name, 120);
  return name ? { kind: item.kind === 'remote' ? 'remote' : 'cloud', name, online: flag(item.online) } : null;
}

const size = (value: unknown, max = 2000): number => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(-max, Math.min(max, number)) : 0;
};

export function parseTabs(value: unknown): SiteTabs | null {
  if (!value || typeof value !== 'object') return null;
  const raw = record(value);
  const items = list(raw.items, 12).map((entry) => {
    const item = record(entry);
    return {
      id: text(item.id, 48), label: text(item.label, 80), text: text(item.text, 80),
      x: size(item.x), y: size(item.y), w: Math.max(0, size(item.w)), h: Math.max(0, size(item.h)),
      o: Math.max(0, Math.min(1, size(item.o, 1))), font: Math.max(8, Math.min(24, size(item.font, 24))), gap: Math.max(0, size(item.gap, 24)),
      selected: flag(item.selected), open: flag(item.open), icon: icon(item.icon),
      iconW: Math.max(0, size(item.iconW, 32)), iconO: Math.max(0, Math.min(1, size(item.iconO, 1))),
    };
  }).filter((item, index, all) => /^(product:(chat|search)|task:[a-z][a-z0-9-]*|more)$/.test(item.id) && (item.label || item.text)
    && all.findIndex((other) => other.id === item.id) === index);
  if (!items.length) return null;
  const mark = raw.indicator ? record(raw.indicator) : null;
  return {
    items,
    indicator: mark ? { x: size(mark.x), y: size(mark.y), w: Math.max(0, size(mark.w)), h: Math.max(0, size(mark.h)) } : null,
    morph: flag(raw.morph),
  };
}

export function parseField(value: unknown): SiteField | null {
  if (!value || typeof value !== 'object') return null;
  const field = record(value);
  return {
    composer: parseBox(field.composer),
    product: parseBox(field.product),
    choice: field.choice === 'search' ? 'search' : 'chat',
    busy: flag(field.busy),
    ready: flag(field.ready),
    disabled: flag(field.disabled),
    placeholder: text(field.placeholder, 200),
    pill: parseBox(field.pill),
    workspace: parseWorkspace(field.workspace),
    tabs: parseTabs(field.tabs),
    search: flag(field.search),
    flash: Math.max(0, Math.floor(size(field.flash, 1_000_000))),
    form: /^[A-Za-z][\w-]{0,63}$/.test(text(field.form, 80)) ? text(field.form, 80) : '',
    files: field.files !== false,
    under: flag(field.under),
  };
}

/* текст и фокус поля страницы принимает state/siteField.ts: так нет круга импортов через composer */
let fieldText: (value: string) => void = () => undefined;
let fieldFocus: () => void = () => undefined;
export function onSiteField(handlers: { text: (value: string) => void; focus: () => void }): void {
  fieldText = handlers.text;
  fieldFocus = handlers.focus;
}

/** Блоки страницы сайта под стеклом (поле ввода, «Чат / Поиск») в координатах фрейма. */
let frameGlass: GlassBlock[] = [];

const unit = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 1 ? number : null;
};

/** Угасание слоя страницы, которое хост проигрывает сам: прозрачность 0..1, до 2 с, кривая из 4 чисел. */
function parseFade(value: unknown): GlassFade | null {
  if (!value || typeof value !== 'object') return null;
  const fade = record(value);
  const [from, to] = [unit(fade.from), unit(fade.to)];
  const [ms, at] = [Number(fade.ms), Number(fade.at)];
  const c = Array.isArray(fade.c) ? fade.c.map(Number) : [];
  if (from === null || to === null || !(ms > 0 && ms <= 2000) || !(Number.isFinite(at) && at > 0)) return null;
  if (c.length !== 4 || !c.every((part) => Number.isFinite(part) && part >= -2 && part <= 3)) return null;
  return { from, to, ms, c, at };
}

/** Только числа в разумных пределах: координаты приходят со страницы и уходят хосту окна. */
export function parseGlass(value: unknown): GlassBlock[] {
  if (!Array.isArray(value)) return [];
  const blocks: GlassBlock[] = [];
  for (const item of value.slice(0, 6)) {
    const block = record(item);
    const [x, y, w, h, r] = [block.x, block.y, block.w, block.h, block.r].map(Number) as [number, number, number, number, number];
    const id = typeof block.id === 'string' && /^[a-z]{1,16}$/.test(block.id) ? block.id : '';
    if (!id || ![x, y, w, h, r].every(Number.isFinite) || w < 2 || h < 2 || w > 8000 || h > 8000 || Math.abs(x) > 8000 || Math.abs(y) > 8000) continue;
    // прозрачность блока во время перехода страницы: без неё стекло исчезало бы рывком в конце анимации
    const o = Number(block.o ?? 1);
    const fade = parseFade(block.fade);
    blocks.push({ id: `site-${id}`, x, y, w, h, r: Math.max(0, Math.min(r, w / 2, h / 2)), o: Number.isFinite(o) ? Math.max(0, Math.min(1, o)) : 1, ...(fade && { fade }) });
  }
  return blocks;
}

function frameBlocks(): GlassBlock[] {
  if (!frame || !frameGlass.length || !frame.checkVisibility()) return [];
  const box = frame.getBoundingClientRect();
  return frameGlass.map((block) => ({ ...block, x: block.x + box.left, y: block.y + box.top }));
}

let layoutProvider: () => void = () => undefined;
/** Компонент фрейма знает размеры окна и цвет фона: он и отдаёт их странице. */
export const setLayoutProvider = (fn: () => void) => { layoutProvider = fn; };

function onMessage(event: MessageEvent): void {
  const { origin } = surface.get();
  if (!frame || event.source !== frame.contentWindow || !origin || event.origin !== origin) return;
  const message = record(event.data);
  if (message.dokkySurface !== PROTOCOL) return;
  switch (message.type) {
    case 'hello':
      // страница перезагрузилась сама (новый выпуск сайта): заново токен, тема и отступы.
      // открытая новость пропала вместе со старой страницей, а новая об этом не сообщит: затемнение осталось бы навсегда
      delivered = false;
      surface.set({
        features: list(message.features, 8).map((item) => text(item, 32)).filter((item) => /^[a-z][a-z-]*$/.test(item)),
        siteField: null,
        overlay: false,
        wide: false,
      });
      window.clearTimeout(helloTimer);
      void sendSession(true);
      return;
    case 'need-session':
      void sendSession();
      return;
    case 'ready':
      surface.set({ status: 'ready' });
      return;
    case 'state': {
      // сайт присылает весь список даже при смене одного индикатора. сохраняем ссылки для memo и подписок
      const previous = surface.get();
      const next = parseState(message.state);
      next.chats = reuseRows(previous.chats, next.chats, (row) => row.id);
      next.sections = reuseRows(previous.sections, next.sections, (row) => row.key);
      surface.set(next);
      if (surface.get() !== previous) rememberSurface();
      return;
    }
    case 'billing':
      openBilling();
      return;
    case 'glass':
      frameGlass = parseGlass(message.regions);
      kickGlass();
      return;
    case 'overlay':
      surface.set({ overlay: message.open === true });
      return;
    case 'wide':
      surface.set({ wide: message.open === true });
      return;
    case 'field':
      surface.set({ siteField: parseField(message.field) });
      kickGlass();
      // текст приходит, только когда его поменяла сама страница: отправка, другой чат, правка сообщения
      if (typeof message.text === 'string' && surface.get().field) fieldText(message.text.slice(0, 100_000));
      return;
    case 'field-focus':
      if (surface.get().field) fieldFocus();
      return;
    case 'key':
      // Esc, которому на странице сайта нечего закрывать: навигация с клавиатуры уводит в левое меню (state/keyNav.ts)
      if (message.key === 'Escape') window.dispatchEvent(new Event(SITE_ESCAPE));
      return;
    case 'window': {
      // окно тянется за верхнюю полосу страницы сайта так же, как за свою
      const action = message.action === 'maximize' ? 'maximize' : message.action === 'move' ? 'move' : '';
      if (action) window.koddiWindowBridge?.command(action);
      return;
    }
    default:
  }
}
if (!isMirror) {
  setWideCloser(() => command('close-wide'));
  window.addEventListener('message', onMessage);
  setGlassSource(frameBlocks);
}

/** Нажатие на затемнение вне фрейма. Страница могла не ответить: окно не должно остаться закрытым. */
export function closeSurfaceOverlay(): void {
  command('close-overlay');
  window.setTimeout(() => { if (surface.get().overlay) surface.set({ overlay: false }); }, OVERLAY_ANSWER_MS);
}

/** Компонент фрейма сообщает о своём элементе; новый элемент - новая загрузка страницы. */
export function bindFrame(element: HTMLIFrameElement | null): void {
  frame = element;
  frameGlass = [];
  if (surface.get().siteField) surface.set({ siteField: null });
  if (surface.get().overlay || surface.get().wide) surface.set({ overlay: false, wide: false });
  kickGlass();
  delivered = false;
  session += 1;
  window.clearTimeout(helloTimer);
  if (!element) {
    tokenAhead = null;
    window.clearTimeout(renewTimer);
    return;
  }
  tokenAhead = askToken();
  // ошибку разберёт sendSession, если до него дойдёт: страница могла и не поздороваться
  tokenAhead.catch(() => undefined);
  helloTimer = window.setTimeout(() => {
    if (frame === element && surface.get().status === 'loading') surface.set({ status: 'failed' });
  }, HELLO_TIMEOUT_MS);
}

/** Адрес страницы и список чатов с прошлого запуска: меню и фрейм появляются сразу, пока сервер отвечает в фоне. */
interface SurfaceCache {
  url: string;
  origin: string;
  hostId: string;
  hostName: string;
  sections: SurfaceSection[];
  chats: SurfaceChat[];
  hasMore: boolean;
  multiChat: boolean;
}

let cacheTimer = 0;
/** Список меняется часто: пишем не чаще раза в полторы секунды. Что шло и что открыто, в следующий запуск не переносим. */
function rememberSurface(): void {
  window.clearTimeout(cacheTimer);
  cacheTimer = window.setTimeout(() => {
    const { status, baseUrl, origin, hostId, hostName, sections, chats, hasMore, multiChat } = { ...surface.get(), baseUrl: frameBase };
    // страница ещё не прислала список: на следующий запуск лучше прошлый, чем пустой
    if (status === 'off' || !baseUrl || (!sections.length && !chats.length)) return;
    cacheSet(CACHE_NAME, {
      url: baseUrl, origin, hostId, hostName, sections: sections.map((item) => ({ ...item, active: false })),
      chats: chats.map((chat) => ({ ...chat, active: false, working: false, asking: false })), hasMore, multiChat,
    } satisfies SurfaceCache);
  }, CACHE_DELAY_MS);
}

// адрес от сервера, как он есть: тема и новый экран дописываются при каждом открытии
let frameBase = '';
function frameUrl(base: string): string {
  const url = new URL(base);
  url.searchParams.set('theme', ui.get().theme);
  // новый экран чата сайт отдаёт только тому приложению, которое умеет рисовать его режимы в своей плитке
  url.searchParams.set('home', '1');
  return url.toString();
}

/** Сохранённое доверия не добавляет: адрес проверяется так же, как ответ сервера, и фрейм не откроется на чужом. */
function usableCache(value: SurfaceCache | undefined): SurfaceCache | null {
  if (!value || typeof value.url !== 'string' || typeof value.origin !== 'string') return null;
  try {
    const url = new URL(value.url);
    if (url.origin !== value.origin) return null;
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return null;
  } catch {
    return null;
  }
  const parsed = parseState({ sections: value.sections, chats: value.chats, hasMore: value.hasMore, multiChat: value.multiChat });
  return { ...value, sections: parsed.sections, chats: parsed.chats, hasMore: parsed.hasMore, multiChat: parsed.multiChat };
}

let checking = 0;
let checkedFor = '';
let frameOwner = '';
function closeFrame(): void {
  frameBase = '';
  frameOwner = '';
  window.clearTimeout(cacheTimer);
  surface.set({ status: 'off', checking: false, url: '', origin: '', hostId: '', hostName: '', sections: [], chats: [], remoteChat: null, cloud: false });
}

/** Есть ли на сервере страница для режима чата; вызывается после входа и при смене аккаунта. */
export async function checkSurface(force = false): Promise<void> {
  if (isMirror) return;
  const account = data.get().account;
  const owner = account?.authenticated ? String(account.user?.id ?? '') : '';
  if (!owner) {
    checking += 1;
    checkedFor = '';
    closeFrame();
    return;
  }
  // страница живёт с сессией прошлого аккаунта: ни её чатов, ни нового токена ей не положено
  if (frameOwner && frameOwner !== owner) closeFrame();
  if (!force && owner === checkedFor && surface.get().status !== 'failed') return;
  const ticket = ++checking;
  // без сети страница сайта не откроется: незачем ждать её полминуты
  if (!connection.get().online) {
    checkedFor = '';
    surface.set({ status: 'failed', checking: false });
    return;
  }
  surface.set({ checking: true });
  // при запуске фрейм начинает грузиться сразу с прошлым адресом: ждать сервер ради него незачем
  let started = false;
  const remembered = surface.get().status === 'off' ? cacheGet<SurfaceCache>(CACHE_NAME).then((value) => {
    const cached = usableCache(value);
    if (!cached || ticket !== checking || surface.get().status !== 'off') return;
    started = true;
    frameBase = cached.url;
    frameOwner = owner;
    surface.set((state) => ({
      status: 'loading', url: frameUrl(cached.url), origin: cached.origin, hostId: cached.hostId, hostName: cached.hostName,
      sections: cached.sections, chats: cached.chats, hasMore: cached.hasMore, multiChat: cached.multiChat, epoch: state.epoch + 1,
    }));
  }).catch(() => undefined) : Promise.resolve();
  try {
    const value = await api<{ available: boolean; url?: string; origin?: string; host_id?: string; host_name?: string }>('/api/dokky/surface');
    await remembered;
    if (ticket !== checking) return;
    checkedFor = owner;
    if (!value.available || !value.url || !value.origin) {
      closeFrame();
      cacheSet(CACHE_NAME, null);
      return;
    }
    // адрес тот же: страница уже грузится с него, перезагружать её незачем
    if (started && value.url === frameBase && value.origin === surface.get().origin) {
      surface.set({ checking: false, hostId: value.host_id ?? '', hostName: value.host_name ?? '' });
      rememberSurface();
      return;
    }
    frameBase = value.url;
    frameOwner = owner;
    surface.set((state) => ({
      // другой аккаунт - другие чаты: прежний список не показываем ни секунды
      status: 'loading', checking: false, url: frameUrl(value.url!), origin: value.origin!, hostId: value.host_id ?? '', hostName: value.host_name ?? '',
      sections: [], chats: [], epoch: state.epoch + 1,
    }));
    rememberSurface();
  } catch {
    await remembered;
    if (ticket !== checking) return;
    checkedFor = '';
    // страница уже грузится с прошлого адреса: откроется она или нет, решит таймер ответа страницы
    if (started) {
      surface.set({ checking: false });
      return;
    }
    surface.set({ status: 'failed', checking: false });
  }
}

// связь вернулась: страница открывается сама, «Повторить» нажимать не нужно
if (!isMirror) connection.subscribe(() => {
  if (connection.get().online && surface.get().status === 'failed') void checkSurface(true);
});

/** «Повторить» после сбоя загрузки страницы. */
export function reloadSurface(): void {
  void checkSurface(true);
}

/** «Новый чат» в режиме чата создаёт сайт, в режиме кода - приложение. */
export function startChat(project: Project | null = null): void {
  if (!project && surfaceOwnsChat()) command('new-chat');
  else newChat(project);
}

const CLOUD = 'cloud';
/** На странице сайта открыт раздел облака. */
export const cloudOpen = (state: SurfaceState = surface.get()): boolean => state.sections.some((section) => section.key === CLOUD && section.active);
/** Облако доступно этому аккаунту: сайт показывает раздел в своём меню. */
export const cloudAvailable = (state: SurfaceState): boolean => state.sections.some((section) => section.key === CLOUD);

/* действия меню: в плитке macOS вызываются у главного вида */
function realOpenSurfaceChat(id: number): void {
  if (ui.get().scope === 'development') surface.set({ remoteChat: id, cloud: false });
  const { chats, sections, product } = surface.get();
  // чат уже открыт: страница загрузила бы его заново, а лента мигнула бы. Из раздела сайта и из поиска в него всё же возвращаемся
  if (product === 'chat' && chats.some((chat) => chat.id === id && chat.active) && !sections.some((section) => section.active)) return;
  command('open-chat', { id });
}
/** Раздел «Облако» сайта из режима кода: проекты, файлы, сайты и новая задача. */
function realOpenCloud(): void {
  if (ui.get().scope === 'development') surface.set({ cloud: true, remoteChat: null });
  if (!cloudOpen()) command('open-section', { key: CLOUD });
}
function realSurfaceNewChat(): void { command('new-chat'); }
function realOpenSection(key: string): void { command('open-section', { key }); }
function realChatAction(id: number, action: string): void { command('chat-action', { id, action }); }
function realLoadMore(): void { command('load-more'); }
function realEnableMultiChat(): void { command('enable-multi-chat'); }
function realSetProduct(product: 'chat' | 'search'): void { command('product', { product }); }
function realOpenWorkspace(): void { command('open-workspace', {}); }
function realPressTab(id: string): void { command('product-tab', { id }); }
function realPressOutside(): void { command('outside-press', {}); }

export const openSurfaceChat = remote('openSurfaceChat', realOpenSurfaceChat);
export const openCloud = remote('openCloud', realOpenCloud);
export const surfaceNewChat = remote('surfaceNewChat', realSurfaceNewChat);
export const openSection = remote('openSection', realOpenSection);
export const surfaceChatAction = remote('surfaceChatAction', realChatAction);
export const surfaceLoadMore = remote('surfaceLoadMore', realLoadMore);
export const surfaceEnableMultiChat = remote('surfaceEnableMultiChat', realEnableMultiChat);
export const setSurfaceProduct = remote('setSurfaceProduct', realSetProduct);
export const pressSurfaceTab = remote('pressSurfaceTab', realPressTab);
export const pressOutsideSurface = remote('pressOutsideSurface', realPressOutside);
export const openSurfaceWorkspace = remote('openSurfaceWorkspace', realOpenWorkspace);
export const surfaceActions = {
  openSurfaceChat: realOpenSurfaceChat,
  openCloud: realOpenCloud,
  surfaceNewChat: realSurfaceNewChat,
  openSection: realOpenSection,
  surfaceChatAction: realChatAction,
  surfaceLoadMore: realLoadMore,
  surfaceEnableMultiChat: realEnableMultiChat,
  setSurfaceProduct: realSetProduct,
  pressSurfaceTab: realPressTab,
  pressOutsideSurface: realPressOutside,
  openSurfaceWorkspace: realOpenWorkspace,
};

/** Чаты сайта для меню: свои удалённые чаты этого компьютера не показываются нигде, чужие - только в режиме кода. */
export const chatModeChats = (chats: SurfaceChat[]): SurfaceChat[] => chats.filter((chat) => !chat.remote);
/** Чаты других компьютеров. После переустановки сервер держит прежнюю запись этого же компьютера: то же имя, не в сети. */
export const otherComputerChats = (chats: SurfaceChat[], hostId: string, hostName = ''): SurfaceChat[] =>
  chats.filter((chat) => chat.remote && chat.remote.host_id !== hostId
    && !(hostName && !chat.remote.online && chat.remote.host_name === hostName));

/** Облачные чаты по проектам: проекты и чаты в том же порядке, что на сайте. */
export function cloudProjects(chats: SurfaceChat[]): { id: string; chats: SurfaceChat[] }[] {
  const groups = new Map<string, SurfaceChat[]>();
  for (const chat of chats) {
    if (chat.remote || !chat.kinds.includes(CLOUD)) continue;
    const name = chat.workspace || 'Без проекта';
    groups.set(name, [...(groups.get(name) ?? []), chat]);
  }
  return [...groups].map(([id, items]) => ({ id, chats: items }));
}

if (!isMirror) {
  const closeOver = () => { const { remoteChat, cloud } = surface.get(); if (remoteChat !== null || cloud) surface.set({ remoteChat: null, cloud: false }); };
  // переход в приложении (свой чат, страница, другой режим) закрывает чат другого компьютера и облако
  onReopen(closeOver);
  let version = view.get().version;
  view.subscribe(() => {
    const next = view.get().version;
    if (next !== version) closeOver();
    version = next;
  });
  let theme = ui.get().theme;
  let scope = ui.get().scope;
  ui.subscribe(() => {
    const state = ui.get();
    if (state.theme !== theme) { theme = state.theme; sendTheme(); }
    if (state.scope !== scope) {
      scope = state.scope;
      if (scope !== 'development') closeOver();
    }
  });
  // вход, выход и смена аккаунта
  let owner = '';
  data.subscribe(() => {
    const account = data.get().account;
    const next = account?.authenticated ? String(account.user?.id ?? '') : '';
    if (next === owner) return;
    owner = next;
    void checkSurface(true);
  });
}
