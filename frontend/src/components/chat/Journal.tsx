import { ChevronDown, ChevronRight, Check, Clock, MousePointer2, X } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { playX, snapshotX } from '../../lib/flip';
import {
  actionText, conciseStatus, duration, journalDuration, journalLiveLabel, journalSegments, journalSummary, journalTime, orderedJournalEntries,
  type ActionEvent, type JournalBlock, type JournalEntry, type Message, type MessageMeta,
} from '../../lib/journal';
import { markEdges } from '../../lib/scrollFade';
import { ApiError, post } from '../../lib/api';
import { currentChatId, useChat } from '../../state/chatCore';
import { terminalTail, useCommandOutput } from '../../state/commandOutput';
import { useSubagentRun } from '../../state/subagents';
import { Markdown } from './Markdown';
import { Disclosure } from '../ui/Disclosure';
import { openFile } from '../../state/workspaceRemote';
import { useView } from '../../state/view';
import { guarded, notify } from '../../state/overlay';
import { AssistantBody } from './MessageBody';
import { changeDiffModel } from '../../lib/diff';
import { DiffView } from './DiffView';

// столько этапов рисуется сразу, остальные - по мере прокрутки: в долгих ходах их сотни, и у каждого своя разметка
const CHUNK = 60;

const Dots = () => <i className="journal-dots" aria-hidden="true"><b /><b /><b /><b /></i>;

/** Секундомер идущего этапа: обновляется раз в секунду, пока этап активен. */
function useElapsed(startedAt: number, active: boolean): string {
  const [, tick] = useState(0);
  const peak = useRef(0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  if (!active || !Number.isFinite(startedAt)) return '';
  peak.current = Math.max(peak.current, Date.now() - startedAt);
  return peak.current >= 0 ? duration(peak.current) : '';
}

// команды, вывод которых идёт в ленту вживую (все они исполняются через shell.run)
const COMMAND_TOOLS = new Set(['shell.run', 'test.run', 'build.run', 'lint.run', 'format.run']);

/** Идущая команда: хвост вывода, как в терминале, и остановка только её - ход агента продолжается. */
export function CommandLive({ id }: { id: string }) {
  const output = useCommandOutput(id);
  const live = useChat((state) => state.running && !state.turnEnded);
  const [stopping, setStopping] = useState(false);
  const screen = useRef<HTMLPreElement>(null);
  const tail = useMemo(() => terminalTail(output), [output]);
  useLayoutEffect(() => {
    const node = screen.current;
    // прокрутка вниз только если человек не листает вывод выше
    if (node && node.scrollHeight - node.scrollTop - node.clientHeight < 48) node.scrollTop = node.scrollHeight;
  }, [tail]);
  const stop = async () => {
    setStopping(true);
    try {
      await post(`/api/chats/${currentChatId()}/tools/${encodeURIComponent(id)}/stop`);
    } catch (error) {
      // 404 - команда закончилась сама, пока человек нажимал
      if (!(error instanceof ApiError && error.status === 404)) {
        setStopping(false);
        notify((error as Error).message || 'Не удалось остановить команду', true);
      }
    }
  };
  if (!live) return null;
  return (
    <div className="command-live">
      {tail && <pre ref={screen} className="command-screen" aria-live="off">{tail}</pre>}
      <button type="button" className="command-stop" disabled={stopping} onClick={() => void stop()} title="Остановить эту команду, агент продолжит работу">
        <span className="command-stop-mark" aria-hidden="true" />{stopping ? 'Останавливаю…' : 'Остановить'}
      </button>
    </div>
  );
}

/** Идущий сабагент: его текущее действие одной тихой строкой, как у Claude Code. Свои шаги он ведёт в своём контексте. */
export function SubagentLive({ id }: { id: string }) {
  const run = useSubagentRun(id);
  const live = useChat((state) => state.running && !state.turnEnded);
  if (!live) return null;
  const steps = run?.actions ?? 0;
  return (
    <p className="subagent-live">
      {run?.last || 'Начинаю'}
      {steps > 0 && <span> · шагов: {steps}</span>}
    </p>
  );
}

interface ComputerState { app: string; steps: number; current: string; image: string }

/** Сводка работы с приложением в этапе: какое приложение, что делается сейчас, последний снимок окна. */
export function computerState(entries: JournalEntry[]): ComputerState | null {
  let state: ComputerState | null = null;
  for (const entry of [...entries].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
    const event = entry.event as ActionEvent | undefined;
    if (entry.type !== 'action' || event?.data?.name !== 'computer.use') continue;
    const args = (event.data.arguments ?? event.data.args ?? {}) as { app?: unknown };
    const result = event.data.result as { data?: { image_url?: unknown } } | undefined;
    state ??= { app: '', steps: 0, current: '', image: '' };
    state.steps += 1;
    if (typeof args.app === 'string' && args.app.trim()) state.app = args.app.trim();
    state.current = event.event === 'tool.call' ? journalLiveLabel(event) : actionText(event);
    const image = result?.data?.image_url;
    // снимок только из своих вложений: внешний адрес в ленту не попадает
    if (typeof image === 'string' && image.startsWith('/api/attachments/')) state.image = image;
  }
  return state;
}

/** Идёт работа с приложением: тихая карточка, как у Codex и Claude, с остановкой хода. */
export function ComputerLive({ state }: { state: ComputerState }) {
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    setStopping(true);
    try {
      const { stopRun } = await import('../../state/chat');
      await stopRun();
    } catch (error) {
      setStopping(false);
      notify((error as Error).message || 'Не удалось остановить работу', true);
    }
  };
  return (
    <div className="computer-live" role="status" aria-live="polite">
      {state.image && <img className="computer-live-shot" src={state.image} alt={state.app ? `Окно ${state.app}` : 'Окно приложения'} />}
      <div className="computer-live-copy">
        <b><MousePointer2 size={13} aria-hidden="true" />{state.app ? `Докки работает в ${state.app}` : 'Докки работает с приложением'}</b>
        <span title={state.current}>{state.current}{state.steps > 1 ? ` · шагов: ${state.steps}` : ''}</span>
      </div>
      <button type="button" className="command-stop" disabled={stopping} onClick={() => void stop()} title="Остановить работу агента">
        <span className="command-stop-mark" aria-hidden="true" />{stopping ? 'Останавливаю…' : 'Остановить'}
      </button>
    </div>
  );
}

/** Подпись строки лога: действие приглушённо, предмет (файл, команда, запрос) обычным цветом. */
function rowLabel(event: ActionEvent): [string, string] {
  const text = actionText(event);
  const failed = text.startsWith('Не выполнено: ');
  const [, verb = text, target = ''] = /^([^:]{2,40}): ([\s\S]+)$/.exec(failed ? text.slice(14) : text) ?? [];
  return failed ? ['Не выполнено', target || verb] : [verb, target];
}

/** Строка лога в одну строку; вывод команды, отчёт, ошибка и правки раскрываются нажатием на неё. */
function ActionRow({ entry, canOpen }: { entry: JournalEntry; canOpen: boolean }) {
  const event = entry.event as ActionEvent;
  const result = event.data?.result;
  const change = useChat((state) => result?.change_set_id == null ? undefined : state.changes.find((item) => String(item.id) === String(result.change_set_id)));
  const [expanded, setExpanded] = useState(false);
  const changed = useMemo(() => change ? changeDiffModel(change) : [], [change]);
  const args = event.data?.arguments as { path?: string; command?: unknown } | undefined;
  const pending = event.event === 'tool.call';
  const failed = result?.ok === false && !result.scope_check;
  const command = COMMAND_TOOLS.has(String(event.data?.name ?? ''));
  const delegated = event.data?.name === 'task.delegate';
  const report = delegated && !pending && typeof result?.summary === 'string' ? result.summary.trim() : '';
  const error = String(result?.error || result?.reason || '');
  const printed = command && !pending ? terminalTail([result?.stdout, result?.stderr].filter((part) => typeof part === 'string' && part.trim()).join('\n'), 400) : '';
  const full = command && !pending && typeof args?.command === 'string' ? args.command.trim() : '';
  const [verb, target] = rowLabel(event);
  const expandable = Boolean(report || error || printed || full || changed.length);
  const openable = Boolean(args?.path && canOpen && !expandable);
  const line = (
    <>
      <span className="action-state">{pending ? <Clock aria-hidden="true" /> : failed ? <X aria-hidden="true" /> : <Check aria-hidden="true" />}</span>
      <span className="action-copy" title={target || verb}>{verb}{target && <b>{target}</b>}</span>
      {expandable && <ChevronRight className="action-chevron" aria-hidden="true" />}
    </>
  );
  if (!expandable) {
    const open = () => guarded(() => openFile(args?.path as string))();
    return (
      <div className="journal-action">
        {openable
          ? <button type="button" className="activity-line" onClick={open}>{line}</button>
          : <div className={`activity-line${pending ? ' pending' : ''}`}>{line}</div>}
        {command && pending && <CommandLive id={String(event.data?.id ?? '')} />}
        {delegated && pending && <SubagentLive id={String(event.data?.id ?? '')} />}
      </div>
    );
  }
  return (
    <details className={`journal-action${changed.length ? ' journal-change' : ''}`} data-failed={failed || undefined} open={expanded} onToggle={(toggle) => setExpanded(toggle.currentTarget.open)}>
      <summary className="activity-line">{line}</summary>
      {expanded && (
        <div className="action-body">
          {error && <p className="error-detail">{error}</p>}
          {(full || printed) && <pre className="command-screen">{full && <b>{`$ ${full}\n`}</b>}{printed}</pre>}
          {report && <Markdown text={report} className="message-body subagent-report" highlight={false} />}
          {changed.length > 0 && <div className="journal-change-body"><DiffView files={changed} id={`change-${change?.id}`} inline /></div>}
        </div>
      )}
    </details>
  );
}

/** Лог листается внутри своего блока; обрезанный край плавно тает, полосы прокрутки нет. */
function History({ children, follow = false, onEnd }: { children: ReactNode; follow?: boolean; onEnd?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const end = useRef(onEnd);
  end.current = onEnd;
  useLayoutEffect(() => {
    const node = ref.current!;
    // идущий этап открывается на последнем действии и держится его, пока человек не отлистал выше
    let stick = follow;
    const update = () => {
      if (markEdges(node) < 600) end.current?.();
    };
    const scrolled = () => { stick = follow && node.scrollHeight - node.clientHeight - node.scrollTop < 24; update(); };
    const resized = () => { if (stick) node.scrollTop = node.scrollHeight; update(); };
    const observer = new ResizeObserver(resized);
    observer.observe(node);
    observer.observe(node.firstElementChild!);
    node.addEventListener('scroll', scrolled, { passive: true });
    resized();
    return () => { observer.disconnect(); node.removeEventListener('scroll', scrolled); };
  }, [follow]);
  return <div ref={ref} className="log-scroll fade-scroll" tabIndex={0} role="group" aria-label="Ход работы"><div className="activity-content journal-history">{children}</div></div>;
}

function Segment({ block, live, status, canOpen, open, onToggle }: {
  block: JournalBlock; live: boolean; status: string; canOpen: boolean; open: boolean; onToggle: (open: boolean) => void;
}) {
  const running = Boolean(block.running);
  const rows = useMemo(() => block.entries.filter((entry) => entry.type !== 'status' || !/^(Думаю|Подготавливаю|Выполняю команду)/.test(entry.text ?? '')), [block.entries]);
  const summary = useMemo(() => journalSummary(block.entries), [block.entries]);
  const actionCount = block.entries.filter((entry) => entry.type === 'action').length;
  const lastEntry = [...block.entries].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).at(-1) as JournalEntry;
  let copy: string;
  if (running) copy = conciseStatus((live && status) || (lastEntry.type === 'action' ? journalLiveLabel(lastEntry.event as ActionEvent) : lastEntry.text ?? ''));
  else if (actionCount > 1) copy = summary.text;
  else if (lastEntry.type === 'action') copy = actionText(lastEntry.event as ActionEvent);
  else copy = (lastEntry.text ?? '').startsWith('Думаю') ? 'Думал' : 'Работал';
  const showBadge = !running && summary.edits > 0 && (summary.added > 0 || summary.removed > 0);
  const computer = useMemo(() => (running && live ? computerState(block.entries) : null), [block.entries, running, live]);
  const elapsed = useElapsed(journalTime(block.created_at), running);
  const time = running ? elapsed : (journalDuration({ created_at: block.created_at, completed_at: block.end }) ?? '');
  // подпись меняется на другую по длине: счётчик и стрелка плавно переезжают, а не прыгают
  const details = useRef<HTMLDetailsElement>(null);
  const shown = useRef({ copy, before: null as Map<Element, number> | null });
  if (shown.current.copy !== copy && details.current) {
    shown.current.before = snapshotX(details.current.querySelectorAll(':scope > summary > :not(.journal-summary-copy)'));
  }
  useLayoutEffect(() => {
    const before = shown.current.before;
    shown.current = { copy, before: null };
    if (before && !matchMedia('(prefers-reduced-motion: reduce)').matches) playX(before, 240, 'cubic-bezier(0.22, 1, 0.36, 1)');
  }, [copy]);
  return (
    <>
    <Disclosure
      innerRef={details}
      className={`activity turn-journal journal-segment${running ? ' is-running' : ''}`}
      data-journal-active={String(running)}
      open={open}
      onOpenChange={onToggle}
      summary={(
        <>
          <Dots />
          <span key={copy} className="journal-summary-copy swap" title={copy}>{copy}</span>
          {showBadge && <span className="journal-badge"><b className="positive">+{summary.added}</b><b className="danger">−{summary.removed}</b></span>}
          <span className="journal-duration">{time}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </>
      )}
    >
      <div className="activity-body">
        <History follow={running}>
          {rows.map((entry) => (
            entry.type === 'action'
              ? <ActionRow key={entry.key} entry={entry} canOpen={canOpen} />
              : <div key={entry.key} className="journal-stage">{entry.text}</div>
          ))}
        </History>
      </div>
    </Disclosure>
    {computer && <ComputerLive state={computer} />}
    </>
  );
}

const messageIdOf = (key: string): string => /^message:(.+):text$/.exec(key)?.[1] ?? key;

export const Journal = memo(function Journal({ message, turnId }: { message: Message; turnId: string }) {
  const metadata = (message.metadata ?? {}) as MessageMeta;
  const turnEnded = useChat((state) => state.turnEnded);
  const liveStatus = useChat((state) => state.liveStatus);
  const project = useView((state) => state.project);
  const running = metadata.status === 'running' && !turnEnded;
  const entries = useMemo(() => orderedJournalEntries(metadata), [metadata]);
  const completed = metadata.status === 'completed' && entries.some((entry) => entry.type === 'final' && entry.complete);
  const blocks = useMemo(() => journalSegments(entries, { ...metadata, status: running ? 'running' : metadata.status === 'running' ? 'completed' : metadata.status }), [entries, metadata, running]);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [group, setGroup] = useState(false);
  const [shown, setShown] = useState(CHUNK);
  // законченный ход читают с начала, идущий - с конца
  const visible = completed ? blocks.slice(0, shown) : blocks.slice(-shown);
  const earlier = completed ? 0 : blocks.length - visible.length;
  const finished = metadata.status === 'failed' || metadata.status === 'cancelled';
  const reason = metadata.status === 'failed' && typeof metadata.turn?.summary === 'string' ? metadata.turn.summary.trim() : '';
  const total = journalDuration(metadata.turn);
  // модель ответила сразу, без действий и пояснений: раскрывать нечего, и строка «Работал N секунд» не нужна
  const hidden = !(visible.length || finished || reason);
  const activeKey = [...blocks].reverse().find((block) => block.type === 'segment')?.key;

  const timeline: ReactNode = (
    <div className="journal-window">
      <div className="journal-timeline">
        {earlier > 0 && <button type="button" className="journal-earlier" onClick={() => setShown(blocks.length)}>Показать более ранние этапы · {earlier}</button>}
        {visible.map((block) => {
          if (block.type === 'compaction') return <div key={block.key} className="journal-stage">{block.text}</div>;
          if (block.type === 'commentary') {
            const entry = block.entries[0] as JournalEntry;
            return (
              <AssistantBody
                key={block.key}
                id={messageIdOf(block.key)}
                content={entry.text ?? ''}
                running={Boolean(running && entry.running && !matchMedia('(prefers-reduced-motion: reduce)').matches)}
                highlight={false}
                variant="commentary"
              />
            );
          }
          return (
            <Segment
              key={block.key}
              block={block}
              live={running && block.key === activeKey}
              status={liveStatus}
              canOpen={Boolean(project)}
              open={opened[block.key] ?? false}
              onToggle={(open) => setOpened((state) => (state[block.key] === open ? state : { ...state, [block.key]: open }))}
            />
          );
        })}
      </div>
    </div>
  );

  if (hidden) return null;
  return (
    <section className="turn-message assistant local-work" data-journal-running={String(running)} data-turn-id={turnId}>
      {completed ? (
        <Disclosure
          className="activity turn-journal journal-completed"
          open={group}
          onOpenChange={setGroup}
          summary={(
            <>
              <Dots />
              <span className="journal-summary-copy">{total ? `Работал ${total}` : 'Работа завершена · время не сохранено'}</span>
              <span className="journal-badge" hidden />
              <span className="journal-duration" />
              <ChevronDown size={14} aria-hidden="true" />
            </>
          )}
        >
          <div className="activity-body"><History onEnd={shown < blocks.length ? () => setShown((value) => value + CHUNK) : undefined}>{timeline}</History></div>
        </Disclosure>
      ) : timeline}
      {finished && (
        <p className={metadata.status === 'failed' ? 'error-detail journal-error' : 'journal-stage journal-outcome'}>
          {(metadata.status === 'failed' ? 'Работа завершилась с ошибкой' : 'Работа остановлена') + (total ? ` · ${total}` : '')}
        </p>
      )}
      {reason && <p className="error-detail journal-error-reason">{reason}</p>}
    </section>
  );
});
