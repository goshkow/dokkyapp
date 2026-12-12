import { ChevronRight, Copy, Ellipsis, Pin, Plus, Smartphone } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type RefObject } from 'react';
import { copyText } from '../../lib/clipboard';
import { relativeTime, serverTime } from '../../lib/format';
import { applyOrder, moveChat } from '../../lib/order';
import type { Chat, Project } from '../../lib/types';
import { useChatMark, useProjectMark } from '../../state/chatActivity';
import { useData } from '../../state/data';
import { guarded } from '../../state/overlay';
import { refreshRemote, setChatShared, sharedOnPhone, useRemote } from '../../state/remoteControl';
import { deleteChat, loadCloud, newChat, openChat, relocateProject, removeProject, renameChat, setProjectOpen, togglePin } from '../../state/remote';
import { useSidebarQuery } from '../../state/sidebarQuery';
import { useUi } from '../../state/ui';
import { useView } from '../../state/view';
import { FillChat, FillEdit, FillPin, FillTrash, FolderGlyph } from '../ui/DokkyIcons';
import { ChatTitle } from '../ui/ChatTitle';
import { Popover } from '../ui/Popover';
import { Sentinel } from '../ui/Sentinel';
import { ChatState } from './ChatState';

const stamp = (chat: Chat): number => serverTime(chat.updated_at ?? chat.created_at) || 0;
const byRecent = (a: Chat, b: Chat) => stamp(b) - stamp(a) || Number(b.id) - Number(a.id);

/** Метки времени обновляются раз в минуту. */
function useNow(period = 60_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), period);
    return () => window.clearInterval(timer);
  }, [period]);
  return now;
}

interface MenuState {
  chat: Chat;
  anchor: RefObject<HTMLElement | null> | { x: number; y: number };
}

interface ProjectMenuState {
  project: Project;
  anchor: RefObject<HTMLElement | null> | { x: number; y: number };
}

let dragged: string | null = null;

interface RowProps {
  chat: Chat;
  selected: boolean;
  now: number;
  group: string;
  siblings: Chat[];
  folded: boolean;
  onMenu: (state: MenuState) => void;
  onOrder: () => void;
}

/** Строка чата: слоты заголовка, времени и «…» фиксированы, при наведении меняется только прозрачность. */
const ChatRow = memo(function ChatRow({ chat, selected, now, group, siblings, folded, onMenu, onOrder }: RowProps) {
  const more = useRef<HTMLButtonElement>(null);
  const [drop, setDrop] = useState<'before' | 'after' | null>(null);
  const when = relativeTime(chat.updated_at ?? chat.created_at, now);
  const mark = useChatMark(chat.id);

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!dragged || dragged === String(chat.id)) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    setDrop(event.clientY > box.top + box.height / 2 ? 'after' : 'before');
  };
  return (
    <div className="chat-slot" data-folded={folded || undefined} inert={folded}>
      <div
        className="chat-row"
        data-chat-id={String(chat.id)}
        data-selected={selected || undefined}
        data-drop={drop ?? undefined}
        draggable
        onDragStart={(event) => {
          dragged = String(chat.id);
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', dragged);
        }}
        onDragEnd={() => { dragged = null; setDrop(null); }}
        onDragOver={onDragOver}
        onDragLeave={() => setDrop(null)}
        onDrop={(event) => {
          event.preventDefault();
          if (dragged && drop) {
            moveChat(siblings, group, dragged, String(chat.id), drop === 'after');
            onOrder();
          }
          dragged = null;
          setDrop(null);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onMenu({ chat, anchor: { x: event.clientX, y: event.clientY } });
        }}
      >
        <button type="button" className="chat-item" title={chat.title} onClick={() => openChat(chat)}>
          <ChatTitle id={String(chat.id)} title={chat.title} />
        </button>
        {chat.pinned && <Pin className="chat-pin" size={12} aria-label="Закреплён" />}
        <ChatState mark={mark} slot="time" />
        {when && !mark && <time className="chat-time" dateTime={chat.updated_at}>{when}</time>}
        <button ref={more} type="button" className="icon-btn chat-more" aria-label="Действия с чатом" onClick={() => onMenu({ chat, anchor: more })}>
          <Ellipsis aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});

interface ListProps {
  chats: Chat[];
  group: string;
  now: number;
  selectedId: Chat['id'] | undefined;
  /** Папка свёрнута: складываются все строки, кроме открытого чата. */
  folded?: boolean;
  onMenu: (state: MenuState) => void;
  empty: string;
}

function ChatList({ chats, group, now, selectedId, folded = false, onMenu, empty }: ListProps) {
  const [version, setVersion] = useState(0);
  const sorted = useMemo(() => {
    const ordered = applyOrder([...chats].sort(byRecent), group);
    return [...ordered.filter((chat) => chat.pinned), ...ordered.filter((chat) => !chat.pinned)];
  }, [chats, group, version]);
  if (!sorted.length) return <span className="list-empty">{empty}</span>;
  return (
    <div className="chat-list">
      {sorted.map((chat) => (
        <ChatRow
          key={chat.id}
          chat={chat}
          selected={chat.id === selectedId}
          now={now}
          group={group}
          siblings={sorted}
          folded={folded && chat.id !== selectedId}
          onMenu={onMenu}
          onOrder={() => setVersion((state) => state + 1)}
        />
      ))}
    </div>
  );
}

interface GroupProps {
  project: Project;
  chats: Chat[];
  selectedId: Chat['id'] | undefined;
  now: number;
  open: boolean;
  onToggle: (open: boolean) => void;
  onMenu: (state: ProjectMenuState) => void;
  onChatMenu: (state: MenuState) => void;
}

/** Папка проекта. Свёрнутая показывает открытый в ней чат и общую отметку остальных; раскрытая своей отметки не имеет. */
function ProjectGroup({ project, chats, selectedId, now, open, onToggle, onMenu, onChatMenu }: GroupProps) {
  const hidden = useMemo(() => (open ? [] : chats.filter((chat) => chat.id !== selectedId)), [open, chats, selectedId]);
  const mark = useProjectMark(hidden);
  const more = useRef<HTMLButtonElement>(null);
  const missing = project.exists === false;
  return (
    <div className="project-group" data-open={open || undefined}>
      <div className="project-head" onContextMenu={(event) => { event.preventDefault(); onMenu({ project, anchor: { x: event.clientX, y: event.clientY } }); }}>
        <button
          type="button"
          className="project-toggle"
          aria-expanded={open}
          title={`${project.name}: новый чат`}
          onClick={(event) => {
            // стрелка раскрывает и сворачивает список, остальная строка открывает пустой чат в проекте
            if ((event.target as Element).closest('.project-chevron')) { onToggle(!open); return; }
            if (!open) onToggle(true);
            if (!missing) newChat(project);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
            event.preventDefault();
            onToggle(event.key === 'ArrowRight');
          }}
        >
          <FolderGlyph open={open} />
          <span className="project-name">{project.name}</span>
          <span className="project-chevron" title={open ? 'Свернуть' : 'Развернуть'}><ChevronRight aria-hidden="true" /></span>
          {missing && <small className="project-missing">Папка не найдена</small>}
          <ChatState mark={mark} />
        </button>
        <button type="button" className="icon-btn" title="Новый чат в проекте" aria-label={`Новый чат в проекте ${project.name}`} onClick={() => newChat(project)}>
          <Plus aria-hidden="true" />
        </button>
        <button ref={more} type="button" className="icon-btn" aria-label={`Действия с проектом ${project.name}`} aria-haspopup="menu" onClick={() => onMenu({ project, anchor: more })}>
          <Ellipsis aria-hidden="true" />
        </button>
      </div>
      <div className="project-body">
        {(missing || !chats.length) && (
          <div className="chat-slot" data-folded={!open || undefined} inert={!open}>
            <div className="project-note">
              {missing ? (
                <div className="project-missing-actions">
                  <button type="button" onClick={guarded(() => relocateProject(project))}>Указать заново</button>
                  <button type="button" onClick={guarded(() => removeProject(project))}>Убрать из списка</button>
                </div>
              ) : <button type="button" className="project-start" onClick={() => newChat(project)}>Начать чат</button>}
            </div>
          </div>
        )}
        {chats.length > 0 && <ChatList chats={chats} group={`project:${project.id}`} now={now} selectedId={selectedId} folded={!open} onMenu={onChatMenu} empty="" />}
      </div>
    </div>
  );
}

export function ChatLists() {
  const scope = useUi((state) => state.scope);
  const development = scope === 'development';
  const localChats = useData((state) => state.localChats);
  const cloudChats = useData((state) => state.cloudChats);
  const projects = useData((state) => state.projects);
  const cloudNext = useData((state) => state.cloudNext);
  const openProjects = useData((state) => state.openProjects);
  const query = useSidebarQuery().trim().toLowerCase();
  const selectedId = useView((state) => state.chat?.id);

  const now = useNow();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null);
  const remoteStatus = useRemote((state) => state.status);
  const phone = development && remoteStatus?.enabled === true && remoteStatus.state !== 'revoked';
  const menuChatId = menu?.chat.id;
  // видимость могла смениться с телефона (новая сессия, удаление в вебе): перед показом пункта сверяемся
  useEffect(() => { if (development && menuChatId !== undefined) refreshRemote(); }, [development, menuChatId]);

  const matches = (chat: Chat) => !query || (chat.title ?? '').toLowerCase().includes(query);
  const visible = (development ? localChats : cloudChats).filter(matches);
  // чаты без проекта живут в скрытой папке «Докки»: её нет в списке проектов, поэтому они в «Недавнем»
  const known = useMemo(() => new Set(projects.map((project) => project.id)), [projects]);
  const free = development ? visible.filter((chat) => chat.project_id == null || !known.has(chat.project_id)) : visible;

  const groups = useMemo(() => {
    if (!development) return [];
    const latest = new Map<number, number>();
    for (const chat of localChats) {
      if (chat.project_id != null && stamp(chat) > (latest.get(chat.project_id) ?? 0)) latest.set(chat.project_id, stamp(chat));
    }
    return [...projects]
      .sort((a, b) => (latest.get(b.id) ?? 0) - (latest.get(a.id) ?? 0))
      .map((project) => ({ project, chats: visible.filter((chat) => chat.project_id === project.id) }))
      .filter(({ project, chats }) => !query || chats.length || project.name.toLowerCase().includes(query));
  }, [development, localChats, projects, visible, query]);

  return (
    <>
      {development && (
        <section className="sidebar-projects" aria-label="Рабочие проекты">
          <h2 className="section-title">Проекты</h2>
          <div id="projects">
            {!projects.length && <span className="list-empty">Проектов пока нет</span>}
            {groups.map(({ project, chats }) => (
              <ProjectGroup
                key={project.id}
                project={project}
                chats={chats}
                selectedId={selectedId}
                now={now}
                // при поиске найденное видно сразу, даже в свёрнутой папке
                open={Boolean(query) || openProjects.includes(String(project.id))}
                onToggle={(open) => setProjectOpen(project.id, open)}
                onMenu={setProjectMenu}
                onChatMenu={setMenu}
              />
            ))}
          </div>
        </section>
      )}
      <section className="recent-chats" aria-label="Недавние чаты">
        <div className="section-head">
          <h2 className="section-title">Недавнее</h2>
          {development && (
            <button type="button" className="icon-btn" title="Новый чат без проекта" aria-label="Новый чат без проекта" onClick={() => newChat(null)}>
              <Plus aria-hidden="true" />
            </button>
          )}
        </div>
        <div id="chats">
          <ChatList
            chats={free}
            group={development ? 'free:development' : `free:${scope === 'search' ? 'chat' : scope}`}
            now={now}
            selectedId={selectedId}
            onMenu={setMenu}
            empty={query ? 'Ничего не найдено' : 'Чатов пока нет'}
          />
          {!development && cloudNext && <Sentinel scroller=".sidebar-scroll" onReach={() => { void loadCloud(cloudNext).catch(() => undefined); }} />}
        </div>
      </section>
      <Popover open={Boolean(projectMenu)} anchor={projectMenu?.anchor ?? null} onClose={() => setProjectMenu(null)} label="Действия с проектом" align="end">
        <button type="button" role="menuitem" className="menu-item" onClick={() => { const project = projectMenu?.project; setProjectMenu(null); if (project) newChat(project); }}><FillChat aria-hidden="true" /><span>Новый чат в проекте</span></button>
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={(event) => { const project = projectMenu?.project; setProjectMenu(null); if (project) guarded(() => copyText(project.path, event, 'Путь к проекту скопирован'))(); }}
        >
          <Copy aria-hidden="true" />
          <span>Копировать путь</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="menu-item danger"
          onClick={() => {
            const project = projectMenu?.project;
            setProjectMenu(null);
            if (!project) return;
            guarded(removeProject)(project);
          }}
        >
          <FillTrash aria-hidden="true" />
          <span>Убрать из списка</span>
        </button>
      </Popover>
      <Popover open={Boolean(menu)} anchor={menu?.anchor ?? null} onClose={() => setMenu(null)} label="Действия с чатом" align="end">
        {!development && (
          <button type="button" role="menuitem" className="menu-item" onClick={() => { const chat = menu?.chat; setMenu(null); if (chat) guarded(togglePin)(chat); }}><FillPin aria-hidden="true" /><span>{menu?.chat.pinned ? 'Открепить' : 'Закрепить'}</span></button>
        )}
        <button type="button" role="menuitem" className="menu-item" onClick={() => { const chat = menu?.chat; setMenu(null); if (chat) guarded(renameChat)(chat); }}><FillEdit aria-hidden="true" /><span>Переименовать</span></button>
        {phone && menu && (
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => { const chat = menu.chat; const shown = sharedOnPhone(remoteStatus, chat.id); setMenu(null); guarded(setChatShared)(chat.id, !shown); }}
          ><Smartphone aria-hidden="true" /><span>{sharedOnPhone(remoteStatus, menu.chat.id) ? 'Не показывать на телефоне' : 'Показывать на телефоне'}</span></button>
        )}
        <button type="button" role="menuitem" className="menu-item danger" onClick={() => { const chat = menu?.chat; setMenu(null); if (chat) guarded(deleteChat)(chat); }}><FillTrash aria-hidden="true" /><span>Удалить</span></button>
      </Popover>
    </>
  );
}

