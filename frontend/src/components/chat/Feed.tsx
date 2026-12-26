import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { buildFeed, type FeedItem } from '../../lib/feed';
import { conciseStatus } from '../../lib/journal';
import { reducedMotion } from '../../lib/motion';
import { revealFeed } from '../../lib/feedReveal';
import { createFollower, type Follower } from '../../lib/streamFollow';
import { reloadChat, loadOlder } from '../../state/chat';
import { chat, followFeed, isFollowing, pinFeed, registerFeed, useChat } from '../../state/chatCore';
import { useProgress } from '../../state/cloudProgress';
import { feedUi } from '../../state/feedUi';
import { leftShown, ui, useUi } from '../../state/ui';
import { useView } from '../../state/view';
import { Sentinel } from '../ui/Sentinel';
import { PageHost } from '../pages/PageHost';
import { CloudWork } from './CloudExtras';
import { Journal } from './Journal';
import { UserMeasurements } from './MessageBody';
import { MessageItem } from './MessageItem';
import { LivePlan, PlanApproval } from './Plan';
import { useHomeOn } from './Home';
import { Welcome } from './Welcome';

/** Узел начавшегося ответа: пока идёт одна работа, его нет и лента следует за концом. */
const answerTarget = (feed: HTMLElement): HTMLElement | null =>
  feed.querySelector<HTMLElement>(':scope > .turn-message.assistant:not(.local-work):not(.cloud-work):has(> article.streaming)');

/** Прокрутка ленты: следование как на сайте Докки (`lib/streamFollow.ts`), кнопка «вниз», чтение не прыгает при движении панелей. */
function useFeedScroll(node: React.RefObject<HTMLElement | null>) {
  const follower = useRef<Follower | null>(null);
  useEffect(() => {
    const feed = node.current;
    if (!feed) return undefined;
    // кнопка появляется, когда до конца больше трёх экранов, как на сайте
    const jump = () => {
      const has = Boolean(feed.querySelector('[data-message-id], .cloud-work'));
      const distance = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
      const hidden = document.getElementById('main')?.classList.contains('chat-page') === false || !has || distance < feed.clientHeight * 3;
      if (feedUi.get().jump === hidden) feedUi.set({ jump: !hidden });
    };
    const main = document.getElementById('main');
    const instance = createFollower({
      scroller: feed,
      isRunning: () => chat.get().running,
      target: () => answerTarget(feed),
      topInset: () => Math.max(0, (parseFloat(getComputedStyle(main ?? feed).getPropertyValue('--feed-top')) || 58) - 20),
      onMove: jump,
    });
    follower.current = instance;
    registerFeed({
      follow: () => instance.update(),
      pin: () => instance.bottom(),
      release: () => instance.release(),
      following: () => instance.enabled(),
    });
    // колесо над шапкой, полем ввода и полосой перетаскивания листает чат, как под прозрачным краем
    const edge = (event: WheelEvent) => {
      const target = event.target as Element;
      if (!target.closest?.('.chat-header, #composer, .desktop-drag-strip')) return;
      if (target.closest('textarea, select, .composer-actions, .popover, .select-menu, dialog, #request-panel, #local-queue, .approval-panel, .suggest-menu')) return;
      instance.gesture(event);
      feed.scrollTop += event.deltaY;
    };
    document.addEventListener('wheel', edge, { passive: true, capture: true });
    // пока панель едет, колонка меняет ширину: выбранный абзац удерживается на месте
    let frame = 0;
    const BLOCK = 'p,li,h1,h2,h3,h4,pre,table,blockquote,.code-block,.activity,.journal-commentary,.message-actions';
    const blockAt = (x: number, y: number) => {
      // в ленте достаточно первого попадания. под перекрывающей панелью нужен поиск по слоям
      const top = document.elementFromPoint(x, y);
      if (top && feed.contains(top)) return top.closest(BLOCK);
      return document.elementsFromPoint(x, y).find((item) => feed.contains(item) && item.matches(BLOCK));
    };
    const hold = (duration = 520) => {
      if (!feed.isConnected) return;
      const box = feed.getBoundingClientRect();
      const target = instance.enabled() ? null : blockAt(box.left + box.width / 2, box.top + box.height / 2);
      const offset = target ? target.getBoundingClientRect().top - box.top : 0;
      const end = performance.now() + duration;
      cancelAnimationFrame(frame);
      const tick = () => {
        if (target?.isConnected) {
          const delta = target.getBoundingClientRect().top - feed.getBoundingClientRect().top - offset;
          if (Math.abs(delta) > 0.5) feed.scrollTop += delta;
        } else if (instance.enabled()) instance.update();
        if (performance.now() < end) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };
    // окно меняет ширину колонки: удерживаем блок у верхнего края ленты, чтобы чат не уезжал вверх и вниз
    let held: { node: Element; offset: number; scroll: number } | null = null;
    let width = feed.clientWidth;
    const remember = () => {
      if (instance.enabled() || feed.scrollTop <= 2) {
        held = null;
        return;
      }
      const box = feed.getBoundingClientRect();
      const inset = Math.max(0, (parseFloat(getComputedStyle(main ?? feed).getPropertyValue('--feed-top')) || 58) - 20);
      const node = blockAt(box.left + box.width / 2, box.top + inset + 6);
      held = node ? { node, offset: node.getBoundingClientRect().top - box.top, scroll: feed.scrollTop } : null;
    };
    // Поиск абзаца через elementFromPoint нужен при смене ширины. Делаем его после прокрутки.
    let rememberTimer = 0;
    const later = () => {
      clearTimeout(rememberTimer);
      rememberTimer = window.setTimeout(remember, 80);
    };
    const widthWatch = new ResizeObserver(() => {
      const next = feed.clientWidth;
      if (next === width) return later();
      width = next;
      if (instance.enabled()) return instance.update();
      // Во время прокрутки не возвращаем читателя к предыдущему абзацу.
      if (!held?.node.isConnected || Math.abs(held.scroll - feed.scrollTop) > 1) return later();
      const delta = held.node.getBoundingClientRect().top - feed.getBoundingClientRect().top - held.offset;
      if (Math.abs(delta) > 0.5) {
        feed.scrollTop += delta;
        held.scroll = feed.scrollTop;
      }
    });
    widthWatch.observe(feed);
    feed.addEventListener('scroll', later, { passive: true });
    remember();
    let left = leftShown();
    let right = ui.get().rightOpen;
    const off = ui.subscribe(() => {
      const state = ui.get();
      if (leftShown(state) !== left || state.rightOpen !== right) {
        left = leftShown(state);
        right = state.rightOpen;
        hold();
      }
    });
    return () => {
      registerFeed(null);
      instance.destroy();
      follower.current = null;
      document.removeEventListener('wheel', edge, true);
      cancelAnimationFrame(frame);
      clearTimeout(rememberTimer);
      widthWatch.disconnect();
      feed.removeEventListener('scroll', later);
      off();
    };
  }, [node]);
  return follower;
}

function useItems(): FeedItem[] {
  const messages = useChat((s) => s.messages);
  const optimistic = useChat((s) => s.optimistic);
  const live = useChat((s) => s.live);
  const alias = useChat((s) => s.alias);
  const sent = useChat((s) => s.sent);
  const plan = useChat((s) => s.plan);
  const running = useChat((s) => s.running);
  const deltaSeen = useChat((s) => s.deltaSeen);
  const runId = useChat((s) => s.runId);
  const contextOperation = useChat((s) => s.contextOperation);
  const variants = useChat((s) => s.variants);
  const development = useUi((s) => s.scope === 'development');
  const chatId = useView((s) => s.chat?.id ?? null);
  const cloudWork = useProgress((s) => Boolean(s.live));
  return useMemo(() => buildFeed({
    development, chatId, messages, optimistic, live, alias, sent, selectedVariants: new Map(Object.entries(variants)), plan, running, deltaSeen, runId, cloudWork, contextOperation,
  }), [development, chatId, messages, optimistic, live, alias, sent, variants, plan, running, deltaSeen, runId, cloudWork, contextOperation]);
}

function Waiting() {
  const status = useChat((s) => s.liveStatus);
  return (
    <section id="local-waiting" className="work-progress">
      <div className="status-line" role="status" aria-live="polite">
        <i className="journal-dots" aria-hidden="true"><b /><b /><b /><b /></i>
        <span key={status} className="local-status swap">{conciseStatus(status || 'Думаю…')}</span>
      </div>
    </section>
  );
}

/** Через сколько миллисекунд проявляется заглушка загрузки (.chat-skeleton в ui.css): быстрые загрузки её не показывают. */
const SKELETON_DELAY = 400;

function ChatItems(): ReactNode {
  const load = useChat((s) => s.load);
  const loadError = useChat((s) => s.loadError);
  const epoch = useChat((s) => s.epoch);
  const olderAvailable = useChat((s) => s.olderAvailable);
  const olderCursor = useChat((s) => s.olderCursor);
  const olderBusy = useChat((s) => s.olderBusy);
  const open = useView((s) => s.chat !== null);
  const home = useHomeOn();
  const development = useUi((s) => s.scope === 'development');
  const items = useItems();
  const preview = development && load === 'loading' && items.length > 0;
  const seen = useRef({ epoch: -1, keys: new Set<string>(), armed: false });
  if (seen.current.epoch !== epoch) seen.current = { epoch, keys: new Set(), armed: false };
  const known = seen.current;
  const first = items[0]?.key;
  const height = useRef({ first, height: 0 });
  const [measurements] = useState(() => new Set<() => boolean>());
  const [, remeasure] = useReducer((version: number) => version + 1, 0);

  // догрузка старой истории не сдвигает читаемое место
  useLayoutEffect(() => {
    const feed = document.getElementById('feed');
    if (!feed) return;
    // ответы уже вставлены. измеряем все вопросы за одну раскладку, сдвигаем ленту после их сворачивания
    if (measurements.size) {
      let changed = false;
      for (const measure of measurements) if (measure()) changed = true;
      measurements.clear();
      if (changed) return remeasure();
    }
    // временная строка «Загружаю» исчезает вместе с отметкой подгрузки
    if (olderBusy) return;
    const before = height.current;
    const next = feed.scrollHeight;
    if (before.first && first !== before.first && !chat.get().running && items.some((item) => item.key === before.first)) {
      feed.scrollTop += next - before.height;
    } else if (before.first && next !== before.height && load === 'ready' && !chat.get().running && isFollowing()) {
      // Свежая история может заменить уже показанный кэш. В applyMessages DOM
      // ещё старый, а после отрисовки нужно сохранить следование без сброса ручной прокрутки.
      followFeed();
    }
    height.current = { first, height: next };
  });

  // с какого момента виден экран загрузки: показанная заглушка уже была появлением чата
  const loadingSince = useRef(0);
  useLayoutEffect(() => {
    if (load === 'loading') loadingSince.current ||= performance.now();
  }, [load]);

  // открытый чат сразу показывает конец переписки, а не начало, и весь появляется одинаково плавно
  const pinned = useRef(-1);
  useLayoutEffect(() => {
    if ((!preview && load !== 'ready') || pinned.current === epoch) return;
    pinned.current = epoch;
    pinFeed();
    const skeleton = loadingSince.current > 0 && performance.now() - loadingSince.current > SKELETON_DELAY;
    loadingSince.current = 0;
    const feed = document.getElementById('feed');
    // пустой новый чат проявляет приветствие сам, ленту с сообщениями проявляем целиком и один раз
    if (!feed || reducedMotion() || items.length === 0) return;
    feed.dataset.opening = '';
    // после заглушки лента встаёт на её место сразу: второе проявление выглядело как повторная анимация текста
    if (!skeleton) revealFeed();
    window.setTimeout(() => { delete feed.dataset.opening; }, 320);
  }, [load, epoch, preview]);

  useEffect(() => {
    for (const item of items) known.keys.add(item.key);
    if (load === 'ready' && (items.length || !open)) known.armed = true;
  });

  if (load === 'loading' && !preview) {
    return (
      <div className="chat-skeleton" role="status" aria-label="Загрузка чата">
        <span className="sk sk-user" />
        <span className="sk-block"><span className="sk sk-line" /><span className="sk sk-line" /><span className="sk sk-line short" /></span>
        <span className="sk sk-user small" />
        <span className="sk-block"><span className="sk sk-line" /><span className="sk sk-line medium" /></span>
      </div>
    );
  }
  if (load === 'failed') {
    return (
      <section className="chat-load-error">
        <h2>Не удалось открыть чат</h2>
        <p>{loadError}</p>
        <button type="button" className="secondary" onClick={() => reloadChat()}>Повторить загрузку</button>
      </section>
    );
  }
  const older = development ? olderAvailable : Boolean(olderCursor);
  return (
    <UserMeasurements.Provider value={measurements}>
      {older && (
        <>
          <Sentinel scroller="#feed" edge="top" margin={600} onReach={() => { if (!chat.get().olderBusy) void loadOlder(); }} />
          {olderBusy && <div className="older-busy" role="status">Загружаю предыдущие сообщения…</div>}
        </>
      )}
      {!open && !home && items.length === 0 && <Welcome epoch={epoch} />}
      {items.map((item) => {
        const isNew = known.armed && !known.keys.has(item.key);
        switch (item.kind) {
          case 'message': return <MessageItem key={item.key} message={item.message} isNew={isNew} />;
          case 'journal': return <Journal key={item.key} message={item.message} turnId={item.turnId} />;
          case 'plan-approval': return <PlanApproval key={item.key} snapshot={item.snapshot} />;
          case 'live-plan': return <LivePlan key={item.key} steps={item.steps} snapshot={item.snapshot} />;
          case 'cloud-work': return <CloudWork key={item.key} />;
          case 'waiting': return <Waiting key={item.key} />;
          case 'context': return <ContextRow key={item.key} text={item.text} />;
          default: return null;
        }
      })}
    </UserMeasurements.Provider>
  );
}

function ContextRow({ text }: { text: string }) {
  return <div id="context-operation" className="journal-stage" role="status">{text}</div>;
}

export function Feed() {
  const node = useRef<HTMLElement>(null);
  const page = useView((s) => s.page);
  const scope = useUi((s) => s.scope);
  const busy = useChat((s) => s.load === 'loading');
  const follower = useFeedScroll(node);
  // при смене экрана чтение начинается с конца
  const version = useView((s) => s.version);
  useLayoutEffect(() => {
    follower.current?.reset();
    if (node.current) node.current.scrollTop = page === 'chat' ? node.current.scrollHeight : 0;
  }, [version, page, follower]);
  return (
    <section id="feed" className="feed" aria-label="Диалог" aria-busy={busy} tabIndex={0} ref={node} data-overlay-scroll="feed" inert={scope === 'search' || (busy && scope === 'development' && page === 'chat')}>
      {page === 'chat' ? <ChatItems /> : <PageHost />}
    </section>
  );
}
