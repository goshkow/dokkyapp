/* Блоки ответа как на сайте (OpenUI и компоненты DokiUI) в ответах режима кода. Файлы - копия с сайта
   (scripts/sync_dokky_ui.py, public/dokky-ui), здесь только то, что они ждут от страницы: отправка в чат,
   уведомления, картинки и карта. Окно само на чужие сайты не ходит: картинки через /api/dokky/media,
   плитки карты через /api/dokky/tile, остальное режет политика безопасности страницы. */
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { VIEW_PENDING } from './dokkyView';
import { openExternal } from './external';

export interface DokkyUiHooks {
  /** Кнопка или продолжение в блоке пишет сообщение в этот чат. */
  send?: (text: string) => void;
  notify?: (text: string, error?: boolean) => void;
  /** Ссылка из блока: во вкладке рабочей области, иначе в системном браузере. */
  openLink?: (href: string) => boolean;
}

export const dokkyUiHooks: DokkyUiHooks = {};

interface OpenUiApi {
  prepareMarkdown(target: HTMLElement, source: string, options: Record<string, unknown>): string;
  placeHosts(draft: ParentNode): void;
  attach(target: HTMLElement): void;
}
interface MapEngine {
  addPin(spec: { geo: [number, number]; element: HTMLElement; size: number | [number, number]; anchor?: string; onClick?: () => void }): {
    setFace(face: HTMLElement, size: number | [number, number]): void; setFront(on: boolean): void; remove(): void;
  };
  fit(points: [number, number][], options?: { padding?: number; maxZoom?: number }): void;
  pan(geo: [number, number]): void;
  setTheme(): void;
  resize(): void;
  remove(): void;
}
declare global {
  interface Window {
    DokkyOpenUI?: OpenUiApi;
    DokiUI?: { mount(block: unknown, options?: unknown): { root: HTMLElement } };
    DokiUIHost?: Record<string, unknown>;
    DokiMap?: { create(node: HTMLElement, options?: { center?: [number, number] }): Promise<MapEngine> };
  }
}

export const DOKKY_UI_FENCE = /```openui(?:-lang)?[^\n]*\n/i;
const BASE = `${import.meta.env.BASE_URL}dokky-ui/`;
const OPENUI_VERSION = '0.2.2';
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Ответ модели с разметкой внутри блока: тот же безопасный разбор, что у текста ответа, без картинок и форм. */
function inlineMarkdown(text: string): string {
  const html = marked.parse(String(text ?? ''), { gfm: true, breaks: false, async: false }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'img'], FORBID_ATTR: ['style'] });
}

/** Внешняя картинка блока - только https и только через защищённую загрузку приложения. */
async function proxiedImage(url: string): Promise<string> {
  if (!/^https:\/\//i.test(url)) return '';
  const response = await fetch(`/api/dokky/media?url=${encodeURIComponent(url)}`);
  if (!response.ok) return '';
  return URL.createObjectURL(await response.blob());
}

function openLink(url: string): void {
  if (dokkyUiHooks.openLink?.(url)) return;
  openExternal(url);
}

/** Карта для DokiUI: тот же движок, что у растровой карты сайта, плитки через прокси приложения. */
async function createMap(node: HTMLElement, { center }: { center?: [number, number] } = {}): Promise<MapEngine> {
  const [module] = await Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]);
  const L = module.default;
  const map = L.map(node, { scrollWheelZoom: false, zoomControl: true, attributionControl: true });
  map.attributionControl.setPrefix(false);
  L.tileLayer('/api/dokky/tile/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  if (center) map.setView(center, 12);
  const icon = (face: HTMLElement, size: number | [number, number], anchor: string) => {
    const [width, height] = Array.isArray(size) ? size : [size, size];
    return L.divIcon({ className: 'doki-pin', html: face, iconSize: [width, height], iconAnchor: [width / 2, anchor === 'bottom' ? height : height / 2] });
  };
  const resize = new ResizeObserver(() => { if (node.isConnected) map.invalidateSize(); });
  resize.observe(node);
  return {
    addPin({ geo, element, size, anchor = 'center', onClick }) {
      const marker = L.marker(geo, { icon: icon(element, size, anchor) }).addTo(map);
      marker.on('click', () => onClick?.());
      return {
        setFace(face, nextSize) { marker.setIcon(icon(face, nextSize, anchor)); },
        setFront(on) { marker.setZIndexOffset(on ? 1000 : 0); },
        remove() { marker.remove(); },
      };
    },
    fit(points, { padding = 56, maxZoom = 14 } = {}) { if (points.length) map.fitBounds(points, { padding: [padding, padding], maxZoom }); },
    pan(geo) { map.panTo(geo, { animate: !reduced() }); },
    setTheme() { /* растровые плитки перекрашивает adaptive-ui.css */ },
    resize() { map.invalidateSize(); },
    remove() { resize.disconnect(); map.remove(); },
  };
}

const options = {
  bundle: `${BASE}openui/`,
  version: OPENUI_VERSION,
  motion: !reduced(),
  // поиск фото по словам есть только у сервера сайта: в режиме кода блок без такой картинки
  images: { find: async () => '', proxy: (url: string) => proxiedImage(url).catch(() => '') },
  ask: (text: string) => dokkyUiHooks.send?.(text),
  openUrl: (url: string) => openLink(url),
  map: (pins: { name: string; geo: [number, number] }[]) => window.DokiUI!.mount({
    type: 'ui', v: 1, key: `ou-map-${Math.random().toString(36).slice(2)}`, state: {}, lets: [],
    nodes: [{ id: 1, c: 'map', p: {}, k: pins.map((pin, index) => ({ id: index + 2, c: 'place', p: { name: pin.name, geo: pin.geo } })) }],
  }).root,
};

let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function stylesheet(href: string): void {
  if (document.querySelector(`link[data-dokky-ui="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = BASE + href;
  link.dataset.dokkyUi = href;
  document.head.append(link);
}

function script(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const node = document.createElement('script');
    node.src = BASE + src;
    node.onload = () => resolve();
    node.onerror = () => { node.remove(); reject(new Error(`не загрузился ${src}`)); };
    document.head.append(node);
  });
}

/** Хост блоков грузится при первом блоке в ответе; потом разметка, ждавшая его, собирается заново. */
export function loadDokkyUi(): Promise<void> {
  if (window.DokkyOpenUI) return Promise.resolve();
  loading ??= (async () => {
    window.DokiUIHost ??= {
      markdown: inlineMarkdown,
      notify: (text: string) => dokkyUiHooks.notify?.(text, true),
      send: (text: string) => dokkyUiHooks.send?.(text),
      isPrivate: () => false,
    };
    window.DokiMap ??= { create: createMap };
    for (const name of ['icon-pack.css', 'adaptive-ui.css', 'openui-theme.css']) stylesheet(name);
    // DokiUI рисует заготовки внутри карточек OpenUI, поэтому идёт первым
    await script('adaptive-ui.js');
    await script('openui-host.js');
    for (const listener of [...listeners]) listener();
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

/** Подписка на готовность хоста: разметка с блоком, нарисованная до загрузки, перерисовывается. */
export function onDokkyUiReady(listener: () => void): () => void {
  if (window.DokkyOpenUI) return () => undefined;
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Фрагменты ```openui-lang заменяются метками; живой блок хранится у owner и переживает пересборку текста. */
export function dokkyUiPrepare(owner: HTMLElement, source: string, streaming: boolean): string {
  if (!DOKKY_UI_FENCE.test(source)) return source;
  const host = window.DokkyOpenUI;
  if (!host) {
    void loadDokkyUi().catch(() => undefined);
    // пока хост грузится, код блока не мелькает текстом
    return source.replace(/```openui(?:-lang)?[^\n]*\n[\s\S]*?(?:```|$)/gi, `\n\n\`\`\`${VIEW_PENDING}\n\`\`\`\n\n`);
  }
  return host.prepareMarkdown(owner, source, { ...options, streaming });
}

export function dokkyUiPlace(draft: ParentNode): void {
  window.DokkyOpenUI?.placeHosts(draft);
}

export function dokkyUiAttach(owner: HTMLElement): void {
  window.DokkyOpenUI?.attach(owner);
}
