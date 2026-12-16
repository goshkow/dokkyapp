import { Cloud, Monitor } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { atRest, LEAD, stepEdge, TRAIL, type SpringEdge } from '../../lib/spring';
import { reducedMotion } from '../../lib/motion';
import { createPortal } from 'react-dom';
import { appColor, flushSiteGlass, glassActive, nextFade, resendGlass, useNativeTiles, type GlassFade } from '../../lib/glass';
import { useFieldHost } from '../../state/field';
import { SurfaceIcon } from '../sidebar/SurfaceIcon';
import { siteFieldHeight } from '../../state/siteField';
import { setWide } from '../../state/panels';
import { leftShown, useUi } from '../../state/ui';
import { useConnection } from '../../state/connection';
import { bindFrame, closeSurfaceOverlay, command, openSurfaceWorkspace, pressSurfaceTab, reloadSurface, sendLayout, setLayoutProvider, setSurfaceProduct, surface, useSurface, wakeSiteField, type SiteTabs, type SurfaceBox } from '../../state/surface';

/** Загрузка затянулась: заставка держится 12 с, поэтому подпись появляется чуть раньше, чем станет видна. */
function useSlow(loading: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!loading) return;
    const timer = window.setTimeout(() => setSlow(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [loading]);
  return slow;
}

const HIDDEN_GLASS_MS = 2000;

/** Цвет фона приложения для страницы сайта: у чата приложения свой фон, а не фон сайта.
 * Под стеклом страница прозрачная, а цвет нужен её затуханиям у краёв: это тот же тон, что даёт стекло под окном. */
function background(glass: boolean): string {
  const color = appColor(glass ? '--glass-base' : '--bg');
  if (!color) return '';
  return `#${color.map((part) => Math.round(part * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** Сколько места сверху слева и справа занимают кнопки окна поверх области чата. */
function insets(main: HTMLElement): [number, number] {
  const box = main.getBoundingClientRect();
  let left = 0;
  let right = 0;
  for (const node of document.querySelectorAll<HTMLElement>('.shell-controls-left, .shell-controls-right, .desktop-window-controls')) {
    if (!node.checkVisibility()) continue;
    for (const child of node.children) {
      const rect = child.getBoundingClientRect();
      if (rect.width < 1 || rect.bottom <= box.top || rect.top >= box.top + 46 || (child as HTMLElement).hidden) continue;
      if (rect.right > box.left && rect.left < box.left + box.width / 2) left = Math.max(left, rect.right - box.left);
      if (rect.left < box.right && rect.right > box.left + box.width / 2) right = Math.max(right, box.right - rect.left);
    }
  }
  return [Math.ceil(left && left + 6), Math.ceil(right && right + 6)];
}

/** Затемнение окна вокруг фрейма, пока на странице сайта открыта новость: фрейм затемняет себя сам тем же тоном,
 * а здесь в затемнении дыра по рамке фрейма. Нажатие или Escape закрывают новость, как на сайте. */
function OverlayScrim({ host, closing }: { host: HTMLElement; closing: boolean }) {
  const [hole, setHole] = useState(() => host.getBoundingClientRect());
  useEffect(() => {
    const update = () => setHole(host.getBoundingClientRect());
    const resize = new ResizeObserver(update);
    resize.observe(host);
    window.addEventListener('resize', update);
    const keys = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); closeSurfaceOverlay(); } };
    document.addEventListener('keydown', keys, true);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', update);
      document.removeEventListener('keydown', keys, true);
    };
  }, [host]);
  const { left, top, right, bottom } = hole;
  const clip = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px)`;
  return createPortal(
    <div className={`surface-scrim${closing ? ' is-closing' : ''}`} aria-hidden="true" style={{ clipPath: clip }} onClick={closeSurfaceOverlay} />,
    document.body,
  );
}

/** Страница во всё окно затемняет себя сама, вместе с тем, что под меню. Остаётся само меню: оно лежит выше страницы.
 * Под Liquid Glass меню - плитка, она уходит ниже страницы, и затемнение страницы ложится на неё. Здесь остаётся поймать
 * нажатие: пустая колонка меню лежит выше фрейма, и до его затемнения оно не доходит. */
function MenuScrim({ closing }: { closing: boolean }) {
  const tiles = useNativeTiles();
  const open = useUi(leftShown);
  const [clip, setClip] = useState('');
  useLayoutEffect(() => {
    const panel = document.querySelector<HTMLElement>('.sidebar-panel') ?? document.getElementById('left');
    if (!panel) return undefined;
    const update = () => {
      const box = panel.getBoundingClientRect();
      setClip(`inset(${box.top}px ${window.innerWidth - box.right}px ${window.innerHeight - box.bottom}px ${box.left}px round ${getComputedStyle(panel).borderRadius})`);
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(panel);
    window.addEventListener('resize', update);
    return () => { resize.disconnect(); window.removeEventListener('resize', update); };
  }, [open]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); closeSurfaceOverlay(); } };
    document.addEventListener('keydown', keys, true);
    return () => document.removeEventListener('keydown', keys, true);
  }, []);
  return createPortal(
    <div className={`surface-scrim${closing ? ' is-closing' : ''}`} aria-hidden="true" style={open ? { clipPath: clip, ...(tiles && { background: 'none' }) } : { display: 'none' }} onClick={closeSurfaceOverlay} />,
    document.body,
  );
}

/** Столько же длится угасание переключателя на самой странице сайта. */
const SLOT_FADE_MS = 240;
const SLOT_FADE_CURVE = [0.25, 0.1, 0.25, 1];
/** Запас, пока рамка с угасанием доходит до хоста: снять блок раньше конца значит оборвать угасание. */
const SLOT_FADE_SETTLE_MS = 60;

/**
 * Подложка плитки, которая появляется и пропадает плавно. Свой блок страницы под плиткой невидим, и её
 * переход нативное стекло не видит, поэтому угасание задаёт приложение, а проигрывает хост. Рамка держится
 * на последнем месте, пока плитка не погасла.
 */
export function FadingSlot({ id, box }: { id: string; box: SurfaceBox | null }) {
  const [held, setHeld] = useState(box);
  if (box && box !== held) setHeld(box);
  const shown = box !== null;
  const [fade, setFade] = useState<GlassFade | null>(null);
  const [gone, setGone] = useState(!shown);
  const running = useRef<GlassFade | null>(null);
  const before = useRef(shown);
  useLayoutEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      running.current = null;
      setFade(null);
      setGone(!shown);
      return;
    }
    const next = nextFade(running.current, shown, Date.now(), SLOT_FADE_MS, SLOT_FADE_CURVE);
    running.current = next;
    setFade(next);
    setGone(false);
    const timer = window.setTimeout(() => {
      running.current = null;
      setFade(null);
      setGone(!shown);
    }, next.ms + SLOT_FADE_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  const place = box ?? held;
  if (!place || (gone && !shown)) return null;
  return (
    <div
      className="site-field-slot"
      data-glass={id}
      data-glass-fade={fade ? JSON.stringify(fade) : undefined}
      aria-hidden="true"
      style={{ left: place.x, top: place.y, width: place.w, height: place.h, borderRadius: place.r }}
    />
  );
}

/** Подложки поля ввода и «Чат / Поиск» на месте невидимых блоков страницы сайта: по их рамкам хост ставит нативное
 * стекло над лентой, а в стекло - вид поля и вид переключателя приложения (как поле режима кода). Высоту поля задаёт
 * приложение, страница подстраивает под неё отступы ленты. */
function SiteFieldSlots() {
  const site = useSurface((state) => state.siteField);
  const height = useFieldHost((state) => state.height);
  const expanded = useFieldHost((state) => state.expanded);
  useEffect(() => siteFieldHeight(height), [height]);
  const field = site?.composer && site.composer.o > 0.5 ? site.composer : null;
  const product = site?.product && site.product.o > 0.5 ? site.product : null;
  const pill = site?.pill && site.pill.o > 0.5 && site.workspace ? site.pill : null;
  const fieldHeight = height || field?.h || 0;
  const missing = !field;
  useEffect(() => {
    // повторяем замер на стороне сайта. Старая рамка могла принадлежать другому чату или окну
    if (!missing) return;
    const timers = [120, 480, 1500].map((ms) => window.setTimeout(() => {
      if (!document.hidden && surface.get().field && !surface.get().overlay) wakeSiteField();
    }, ms));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [missing]);
  useLayoutEffect(flushSiteGlass, [field?.x, field?.y, field?.w, field?.h, field?.r, fieldHeight, expanded, pill, product]);
  return (
    <>
      {field && (
        <div
          className="site-field-slot"
          data-glass="composer"
          aria-hidden="true"
          // низ поля держится за низ блока страницы: пока страница не подхватила новую высоту, поле растёт вверх
          style={{ left: field.x, top: field.y + field.h - fieldHeight, width: field.w, height: fieldHeight, borderRadius: expanded ? 23 : field.r }}
        />
      )}
      <FadingSlot id="pill" box={pill} />
      <FadingSlot id="product" box={product} />
    </>
  );
}

const PRESS_ANSWER_MS = 500;

/**
 * Новый экран чата: плитка повторяет невидимый переключатель страницы. Положение каждой вкладки и индикатора приходит
 * кадр за кадром, поэтому морф из шапки к полю и обрастание режимами считает один код на сайте. Своё движение есть только
 * у капсулы: страница называет цель, а едет капсула пружиной здесь, чтобы не зависеть от задержки моста.
 */
export function HomeTabs({ tabs }: { tabs: SiteTabs }) {
  const capsule = useRef<HTMLSpanElement>(null);
  const edges = useRef<{ left: SpringEdge; right: SpringEdge } | null>(null);
  const frame = useRef(0);
  // до страницы и обратно идти два кадра мостом: капсула едет сразу, ответ страницы приходит уже к той же цели
  const [pressed, setPressed] = useState<string | null>(null);
  const selectedId = tabs.items.find((tab) => tab.selected)?.id;
  useEffect(() => {
    if (pressed == null) return undefined;
    if (pressed === selectedId) { setPressed(null); return undefined; }
    const timer = window.setTimeout(() => setPressed(null), PRESS_ANSWER_MS);
    return () => window.clearTimeout(timer);
  }, [pressed, selectedId]);
  const ahead = pressed == null ? undefined : tabs.items.find((tab) => tab.id === pressed);
  const target = ahead ?? tabs.indicator;
  const goalLeft = target?.x ?? 0;
  const goalRight = goalLeft + (target?.w ?? 0);
  useLayoutEffect(() => {
    const node = capsule.current;
    if (!node) return undefined;
    const paint = (left: number, right: number) => {
      node.style.transform = `translate3d(${left}px, 0, 0)`;
      node.style.width = `${Math.max(0, right - left)}px`;
    };
    const known = edges.current;
    // первый показ и перетекание из шапки: капсула стоит там, где её ставит страница
    if (!known || tabs.morph || reducedMotion()) {
      cancelAnimationFrame(frame.current);
      edges.current = { left: { x: goalLeft, v: 0 }, right: { x: goalRight, v: 0 } };
      paint(goalLeft, goalRight);
      return undefined;
    }
    if (known.left.x === goalLeft && known.right.x === goalRight) return undefined;
    const forward = goalRight + goalLeft > known.left.x + known.right.x;
    let last = performance.now();
    cancelAnimationFrame(frame.current);
    const tick = (now: number) => {
      const seconds = (now - last) / 1000;
      last = now;
      const state = edges.current;
      if (!state) return;
      state.left = stepEdge(state.left, goalLeft, forward ? TRAIL : LEAD, seconds);
      state.right = stepEdge(state.right, goalRight, forward ? LEAD : TRAIL, seconds);
      if (atRest(state.left, goalLeft) && atRest(state.right, goalRight)) {
        edges.current = { left: { x: goalLeft, v: 0 }, right: { x: goalRight, v: 0 } };
        paint(goalLeft, goalRight);
        return;
      }
      paint(state.left.x, state.right.x);
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [goalLeft, goalRight, tabs.morph]);
  return (
    <div className="ai-product-switch tile-product tile-home-tabs" role="tablist" aria-label="Режимы">
      {tabs.indicator && (
        <span ref={capsule} className="ai-product-indicator tile-capsule" aria-hidden="true" style={{ top: tabs.indicator.y, height: tabs.indicator.h }} />
      )}
      {tabs.items.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role={tab.id === 'more' ? undefined : 'tab'}
          className="tile-home-tab"
          aria-label={tab.label || tab.text}
          aria-selected={tab.id === 'more' ? undefined : tab.selected}
          aria-haspopup={tab.id === 'more' ? 'menu' : undefined}
          aria-expanded={tab.id === 'more' ? tab.open : undefined}
          tabIndex={tab.selected || tab.id === 'more' ? 0 : -1}
          style={{ left: tab.x, top: tab.y, width: tab.w, height: tab.h, opacity: tab.o, fontSize: tab.font, gap: tab.gap, pointerEvents: tab.o < 0.05 ? 'none' : undefined }}
          onClick={() => {
            // выбранная задача по нажатию снимается, а куда уйдёт «ещё», знает только страница
            if (tab.id !== 'more' && !tab.selected) setPressed(tab.id);
            void pressSurfaceTab(tab.id);
          }}
        >
          {tab.icon && tab.iconW > 0 && (
            <SurfaceIcon icon={tab.icon} fallback={null} style={{ width: tab.iconW, height: tab.iconW, opacity: tab.iconO }} />
          )}
          {tab.text}
        </button>
      ))}
    </div>
  );
}

/** Вид плитки «Чат / Поиск» (роль product): переключатель страницы сайта внутри нативного стекла. */
export function TileProduct() {
  const tabs = useSurface((state) => state.siteField?.tabs ?? null);
  if (tabs) return <HomeTabs tabs={tabs} />;
  return <PlainProduct />;
}

function PlainProduct() {
  const choice = useSurface((state) => state.siteField?.choice ?? state.product);
  const items = [['chat', 'Чат'], ['search', 'Поиск']] as const;
  return (
    <div className="ai-product-switch tile-product" data-product={choice} role="tablist" aria-label="Чат или поиск">
      <span className="ai-product-indicator" aria-hidden="true" />
      {items.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={choice === id} tabIndex={choice === id ? 0 : -1} onClick={() => void setSurfaceProduct(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** Вид плитки пилюли: компьютер или облачный проект чата внутри нативного стекла, как «Чат / Поиск». */
export function TilePill() {
  const current = useSurface((state) => state.siteField?.workspace ?? null);
  // пока плитка гаснет, в ней остаётся то, что было
  const [workspace, setWorkspace] = useState(current);
  if (current && current !== workspace) setWorkspace(current);
  if (!workspace) return null;
  const remote = workspace.kind === 'remote';
  const Icon = remote ? Monitor : Cloud;
  const label = remote ? `Компьютер «${workspace.name}»${workspace.online ? '' : ', не в сети'}` : `Открыть проект «${workspace.name}» в облаке`;
  return (
    <button type="button" className="tile-pill" data-offline={(remote && !workspace.online) || undefined} aria-label={label} onClick={() => void openSurfaceWorkspace()}>
      <Icon aria-hidden="true" />
      <span className="tile-pill-name">{workspace.name}</span>
      {remote && <i className="tile-pill-dot" aria-hidden="true" />}
    </button>
  );
}

/**
 * Режим чата: страница сайта Докки во фрейме. Фрейм живёт всё время входа (и в режиме кода, скрытым):
 * так работают ответы в фоне, список чатов в меню и чаты других компьютеров.
 */
export function SiteSurface({ shown }: { shown: boolean }) {
  const status = useSurface((state) => state.status);
  const online = useConnection();
  const slow = useSlow(status === 'loading');
  const url = useSurface((state) => state.url);
  const epoch = useSurface((state) => state.epoch);
  const overlay = useSurface((state) => state.overlay);
  const capable = useSurface((state) => state.features.includes('field'));
  const pillCapable = useSurface((state) => state.features.includes('pill'));
  const underCapable = useSurface((state) => state.features.includes('under'));
  const whole = useSurface((state) => state.features.includes('side'));
  const tiles = useNativeTiles();
  // поле и переключатель - нативные, когда есть плитки стекла и страница умеет отдавать своё поле
  const field = tiles && capable && shown && status === 'ready';
  const frame = useRef<HTMLIFrameElement>(null);
  const relayout = useRef<() => void>(() => undefined);
  const relayoutNow = useRef<() => void>(() => undefined);
  const host = useRef<HTMLDivElement>(null);
  // после закрытия затемнение гаснет вместе со слоем новости на сайте (0.18 с), а не пропадает рывком
  const [scrim, setScrim] = useState(false);
  const dimmed = overlay && shown;
  useEffect(() => {
    if (dimmed) { setScrim(true); return undefined; }
    const timer = window.setTimeout(() => setScrim(false), 180);
    return () => window.clearTimeout(timer);
  }, [dimmed]);

  // меню уезжает, пока на странице открыт редактор; в режиме кода и в настройках оно обычное. До первого кадра, чтобы не мелькнуть
  const wide = useSurface((state) => state.wide) && shown && status === 'ready';
  useLayoutEffect(() => {
    setWide(wide);
    return () => setWide(false);
  }, [wide]);

  // кнопки окна лежат поверх страницы: своей подложки у них там нет
  useLayoutEffect(() => {
    if (!shown || !whole || status !== 'ready') return undefined;
    document.documentElement.dataset.siteWhole = '';
    return () => { delete document.documentElement.dataset.siteWhole; };
  }, [shown, whole, status]);

  // фрейм живёт и в режиме кода, скрытым: страница не знает, что её снова показали, и не зажигает подсветку нового экрана
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current && status === 'ready') command('home-shown');
    wasShown.current = shown;
  }, [shown, status]);

  useEffect(() => {
    bindFrame(frame.current);
    return () => bindFrame(null);
  }, [epoch, url]);

  const wholeWindow = useRef(false);
  wholeWindow.current = whole;
  const ownPill = useRef(false);
  ownPill.current = field && pillCapable;
  const ownUnder = useRef(false);
  ownUnder.current = field && underCapable;

  // скрытой странице стекло не нужно: иначе её покадровый замер блоков стекла не засыпает и грузит процессор
  // в режиме кода. Гасим не сразу, чтобы быстрое переключение режимов не мигало, а включаем до первого кадра
  const live = useRef(shown);
  useLayoutEffect(() => {
    if (shown) {
      if (!live.current) { live.current = true; relayoutNow.current(); }
      return undefined;
    }
    const timer = window.setTimeout(() => { live.current = false; relayout.current(); }, HIDDEN_GLASS_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  useLayoutEffect(() => {
    surface.set({ field });
    if (field) wakeSiteField();
    else relayout.current();
  }, [field, pillCapable, underCapable, whole]);

  useEffect(() => {
    const main = document.getElementById('main');
    const shell = document.getElementById('shell');
    if (!main) return undefined;
    let frameId = 0;
    let last = '';
    const measure = (force = false) => {
      frameId = 0;
      const [left, right] = insets(main);
      const glass = glassActive() && live.current;
      const color = background(glass);
      const { field: own } = surface.get();
      // страница умеет стоять во всё окно: сколько её левого края закрыто меню
      const side = wholeWindow.current ? Math.round(main.getBoundingClientRect().left) : null;
      const key = `${left}:${right}:${color}:${glass}:${own}:${ownPill.current}:${ownUnder.current}:${side}`;
      if (!force && key === last) return;
      last = key;
      sendLayout(left, right, color, glass, own, ownPill.current, ownUnder.current, side);
    };
    const schedule = () => { if (!frameId) frameId = requestAnimationFrame(() => measure()); };
    relayout.current = schedule;
    relayoutNow.current = () => measure();
    setLayoutProvider(() => measure(true));
    const resize = new ResizeObserver(schedule);
    resize.observe(main);
    const classes = new MutationObserver(schedule);
    if (shell) classes.observe(shell, { attributes: true, attributeFilter: ['class'] });
    classes.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-surface', 'data-caption-mode'] });
    // панели едут анимацией: после неё кнопки окна стоят на новом месте
    const settle = window.setInterval(() => {
      if (live.current && !document.hidden) schedule();
    }, 1000);
    // возврат в окно после Alt-Tab или из фона: будим замер поля сайта и заново отправляем рамки стекла
    let settled = 0;
    const resume = () => {
      window.clearTimeout(settled);
      if (frameId) cancelAnimationFrame(frameId);
      frameId = 0;
      if (document.hidden || !live.current) return;
      wakeSiteField();
      // после возврата WebKit пересчитывает высоту фрейма позже главного вида
      settled = window.setTimeout(() => {
        if (document.hidden || !live.current || !surface.get().field) return;
        wakeSiteField();
        resendGlass();
      }, 180);
    };
    const onActive = (event: Event) => { if ((event as CustomEvent<boolean>).detail) resume(); };
    window.addEventListener('resize', schedule);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('koddi:glass-wake', resume);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('koddi:window-active', onActive);
    return () => {
      setLayoutProvider(() => undefined);
      relayout.current = () => undefined;
      relayoutNow.current = () => undefined;
      resize.disconnect();
      classes.disconnect();
      window.clearInterval(settle);
      window.clearTimeout(settled);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('koddi:glass-wake', resume);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('koddi:window-active', onActive);
      cancelAnimationFrame(frameId);
    };
  }, []);

  return (
    <div ref={host} className={`site-surface${whole ? ' whole-window' : ''}`} hidden={!shown} data-status={status}>
      {scrim && host.current && (whole ? <MenuScrim closing={!dimmed} /> : <OverlayScrim host={host.current} closing={!dimmed} />)}
      {field && <SiteFieldSlots />}
      {url && (
        <iframe
          key={epoch}
          ref={frame}
          src={url}
          title="Докки"
          // страница сайта не может увести окно приложения: без allow-top-navigation
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
          allow="microphone; camera; clipboard-write; fullscreen"
          referrerPolicy="strict-origin"
        />
      )}
      {status === 'loading' && (
        <div className="site-surface-state" role="status">
          <span className="spinner" aria-label="Загрузка" />
          {slow && <p>Докки отвечает дольше обычного…</p>}
        </div>
      )}
      {status === 'failed' && (
        <div className="site-surface-state" role="alert">
          <b>{online ? 'Докки сейчас недоступен' : 'Нет подключения к интернету'}</b>
          <p>{online ? 'Проверьте подключение к интернету или попробуйте чуть позже.' : 'Докки откроется сам, когда связь вернётся.'}</p>
          <button type="button" className="btn" onClick={reloadSurface}>Повторить</button>
        </div>
      )}
    </div>
  );
}
