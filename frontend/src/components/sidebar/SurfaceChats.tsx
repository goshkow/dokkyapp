import { ChevronRight, Ellipsis, Plus } from 'lucide-react';
import { memo, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { applyOrder, useOrder } from '../../lib/order';
import { inOrder, useReorder } from '../../lib/reorder';
import { readJson, readText, writeJson, writeText } from '../../lib/storage';
import {
  chatModeChats, cloudAvailable, cloudOpen, cloudProjects, openCloud, openSurfaceChat, otherComputerChats, surfaceChatAction, surfaceEnableMultiChat, surfaceLoadMore, useSurface,
  type SurfaceChat,
} from '../../state/surface';
import { useSidebarQuery } from '../../state/sidebarQuery';
import { actionIcon, FolderGlyph } from '../ui/DokkyIcons';
import { Popover } from '../ui/Popover';
import { Sentinel } from '../ui/Sentinel';
import { ChatState } from './ChatState';
import { SurfaceIcon } from './SurfaceIcon';

interface MenuState {
  chat: SurfaceChat;
  anchor: RefObject<HTMLElement | null> | { x: number; y: number };
}

/** Строка чата сайта: значок типа чата (облако, компьютер и новые типы) и состояние берутся со страницы сайта. */
const SurfaceRow = memo(function SurfaceRow({ chat, selected, host, plain, onMenu }: { chat: SurfaceChat; selected: boolean; host?: boolean; plain?: boolean; onMenu: (state: MenuState) => void }) {
  const more = useRef<HTMLButtonElement>(null);
  const kinds = chat.kinds.join(' ');
  return (
    <div
      className="chat-row"
      data-chat-id={String(chat.id)}
      data-kinds={kinds || undefined}
      data-selected={selected || undefined}
      onContextMenu={(event) => {
        if (!chat.actions.length) return;
        event.preventDefault();
        onMenu({ chat, anchor: { x: event.clientX, y: event.clientY } });
      }}
    >
      <button type="button" className="chat-item" data-offline={(chat.remote && !chat.remote.online) || undefined} title={chat.title} onClick={() => { void openSurfaceChat(chat.id); }}>
        <span>
          {chat.icon && !plain && <SurfaceIcon icon={chat.icon} fallback={null} />}
          {chat.title}
        </span>
      </button>
      {host && chat.remote && (
        <span className="chat-host" data-offline={!chat.remote.online || undefined} title={`${chat.remote.host_name}: ${chat.remote.online ? 'в сети' : 'не в сети'}`}>
          <span>{chat.remote.host_name}</span>
        </span>
      )}
      <ChatState mark={chat.asking ? 'question' : chat.working ? 'working' : chat.unread ? 'done' : null} />
      {chat.actions.length > 0 && (
        <button ref={more} type="button" className="icon-btn chat-more" aria-label="Действия с чатом" onClick={() => onMenu({ chat, anchor: more })}>
          <Ellipsis aria-hidden="true" />
        </button>
      )}
    </div>
  );
});

function ActionsMenu({ menu, onClose }: { menu: MenuState | null; onClose: () => void }) {
  return (
    <Popover open={Boolean(menu)} anchor={menu?.anchor ?? null} onClose={onClose} label="Действия с чатом" align="end">
      {menu?.chat.actions.map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          className={`menu-item${item.danger ? ' danger' : ''}`}
          onClick={() => { const id = menu.chat.id; onClose(); void surfaceChatAction(id, item.action); }}
        >
          {actionIcon(item.action)}
          <span>{item.label}</span>
        </button>
      ))}
    </Popover>
  );
}

const matches = (query: string) => (chat: SurfaceChat) => !query || chat.title.toLowerCase().includes(query);

/** Чаты режима чата - это чаты сайта: порядок, закрепление, значки и действия те же, что в меню сайта. */
export function SurfaceChatLists() {
  const all = useSurface((state) => state.chats);
  const hasMore = useSurface((state) => state.hasMore);
  const multiChat = useSurface((state) => state.multiChat);
  const ready = useSurface((state) => state.status === 'ready');
  const failed = useSurface((state) => state.status === 'failed');
  const query = useSidebarQuery().trim().toLowerCase();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const chats = chatModeChats(all).filter(matches(query));
  const pinned = chats.filter((chat) => chat.group === 'pinned');
  const recent = chats.filter((chat) => chat.group === 'recent');
  const selected = chats.find((chat) => chat.active)?.id;
  return (
    <>
      {pinned.length > 0 && (
        <section className="pinned-chats" aria-label="Закреплённые чаты">
          <div className="chat-list">
            {pinned.map((chat) => <SurfaceRow key={chat.id} chat={chat} selected={chat.id === selected} onMenu={setMenu} />)}
          </div>
        </section>
      )}
      <section className="recent-chats" aria-label="Недавние чаты">
        <h2 className="section-title">Недавнее</h2>
        <div id="chats">
          {!multiChat ? (
            <div className="surface-multi-off">
              <b>Несколько чатов выключены</b>
              <span>Включите режим, чтобы создавать отдельные чаты с Докки.</span>
              <button type="button" className="btn" onClick={() => { void surfaceEnableMultiChat(); }}>Включить</button>
            </div>
          ) : recent.length ? (
            <div className="chat-list">
              {recent.map((chat) => <SurfaceRow key={chat.id} chat={chat} selected={chat.id === selected} onMenu={setMenu} />)}
            </div>
          ) : (
            <span className="list-empty">{failed ? 'Чаты появятся вместе со связью' : !ready ? 'Загрузка…' : query ? 'Ничего не найдено' : 'Чатов пока нет'}</span>
          )}
          {multiChat && hasMore && !query && <Sentinel scroller=".sidebar-scroll" onReach={() => { void surfaceLoadMore(); }} />}
        </div>
      </section>
      <ActionsMenu menu={menu} onClose={() => setMenu(null)} />
    </>
  );
}

/** Раздел меню, который сворачивается. Раскрытие помнится между запусками. */
function FoldSection({ id, title, label, action, children }: { id: string; title: string; label: string; action?: ReactNode; children: ReactNode }) {
  const key = `koddi-${id}-open`;
  const [open, setOpen] = useState(() => readText(key) === '1');
  const searching = useSidebarQuery().trim() !== '';
  const shown = open || searching;
  const toggle = () => {
    setOpen(!open);
    writeText(key, open ? '0' : '1');
  };
  return (
    <section className="fold-section" data-open={shown || undefined} aria-label={label}>
      <div className="section-head">
        <h2 className="section-title">
          <button type="button" className="section-toggle" aria-expanded={shown} onClick={toggle}>
            <span>{title}</span>
            <ChevronRight aria-hidden="true" />
          </button>
        </h2>
        {action}
      </div>
      <div className="fold-body" inert={!shown}><div>{children}</div></div>
    </section>
  );
}

/** Чаты удалённого доступа с других компьютеров, этот компьютер не показывается. */
export function useOtherComputers(): SurfaceChat[] {
  const all = useSurface((state) => state.chats);
  const hostId = useSurface((state) => state.hostId);
  const hostName = useSurface((state) => state.hostName);
  const query = useSidebarQuery().trim().toLowerCase();
  return useMemo(() => otherComputerChats(all, hostId, hostName).filter(matches(query)), [all, hostId, hostName, query]);
}

/** Режим кода: чаты других компьютеров открываются страницей сайта поверх своего чата. */
export function OtherComputerChats({ chats }: { chats: SurfaceChat[] }) {
  const remoteChat = useSurface((state) => state.remoteChat);
  const [menu, setMenu] = useState<MenuState | null>(null);
  return (
    <FoldSection id="other-computers" title="Другие компьютеры" label="Чаты других компьютеров">
      <div className="chat-list">
        {chats.map((chat) => <SurfaceRow key={chat.id} chat={chat} selected={chat.id === remoteChat} host onMenu={setMenu} />)}
      </div>
      <ActionsMenu menu={menu} onClose={() => setMenu(null)} />
    </FoldSection>
  );
}

/** Облако в режиме кода: есть у аккаунта и что в нём лежит. */
export function useCloud() {
  const all = useSurface((state) => state.chats);
  const available = useSurface(cloudAvailable);
  const query = useSidebarQuery().trim().toLowerCase();
  const projects = useMemo(() => cloudProjects(all)
    .map(({ id, chats }) => ({ id, chats: id.toLowerCase().includes(query) ? chats : chats.filter(matches(query)) }))
    .filter(({ chats }) => chats.length), [all, query]);
  return { projects, shown: query ? projects.length > 0 : available || projects.length > 0 };
}

const CLOSED_KEY = 'koddi-cloud-closed';

/**
 * Облачные проекты сайта: в их чатах Докки пишет и запускает код на сервере. Чат и раздел с файлами, просмотром сайта
 * и скачиванием открывает страница сайта поверх своего чата, поэтому здесь доступно всё то же, что на сайте.
 */
export function CloudChats({ projects }: { projects: ReturnType<typeof useCloud>['projects'] }) {
  const over = useSurface((state) => state.cloud || state.remoteChat !== null);
  const section = useSurface(cloudOpen);
  const hasMore = useSurface((state) => state.hasMore);
  const searching = useSidebarQuery().trim() !== '';
  const [closed, setClosed] = useState(() => readJson<string[]>(CLOSED_KEY, []));
  const [menu, setMenu] = useState<MenuState | null>(null);
  const order = useOrder('cloud')[1];
  const sorted = applyOrder(projects, 'cloud');
  const reorder = useReorder<string>({ stored: sorted.map(({ id }) => id), item: '.project-group', attr: 'reorder', handle: '.project-head', save: order, disabled: searching });
  const toggle = (id: string) => {
    const next = closed.includes(id) ? closed.filter((item) => item !== id) : [...closed, id];
    setClosed(next);
    writeJson(CLOSED_KEY, next);
  };
  return (
    <FoldSection
      id="cloud"
      title="Облако"
      label="Облачные проекты"
      action={(
        <button type="button" className="icon-btn" title="Новый проект или чат в облаке" aria-label="Новый проект или чат в облаке" onClick={() => void openCloud()}>
          <Plus aria-hidden="true" />
        </button>
      )}
    >
      {!projects.length && <span className="list-empty">Проектов пока нет</span>}
      <div ref={reorder.box} className="reorder-box" {...reorder.handlers}>
        {inOrder(sorted, reorder.order).map(({ id, chats }) => {
          const open = searching || !closed.includes(id);
          return (
            <div key={id} className={`project-group${reorder.dragging === id ? ' dragging' : ''}`} data-open={open || undefined} data-reorder={id}>
              <div className="project-head">
                <button type="button" className="project-toggle" aria-expanded={open} title={id} onClick={() => toggle(id)}>
                  <FolderGlyph open={open} />
                  <span className="project-name">{id}</span>
                  <span className="project-chevron"><ChevronRight aria-hidden="true" /></span>
                </button>
              </div>
              <div className="project-body">
                {chats.map((chat) => (
                  <div key={chat.id} className="chat-slot" data-folded={!open || undefined} inert={!open}>
                    <SurfaceRow chat={chat} selected={over && !section && chat.active} plain onMenu={setMenu} />
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {hasMore && !searching && projects.length > 0 && (
        <button type="button" className="project-start" onClick={() => void surfaceLoadMore()}>Показать более ранние</button>
      )}
      <ActionsMenu menu={menu} onClose={() => setMenu(null)} />
    </FoldSection>
  );
}
