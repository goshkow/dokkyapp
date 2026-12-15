import { TurnResult } from './TurnResult';
import {
  ChevronDown, ChevronRight, ExternalLink, Eye, FileCode2, Folder, FolderGit2, Files, Gauge, GitCompare, Globe, History, ListChecks, Code2, Network, ShieldCheck, Save, SlidersHorizontal, Undo2, X, type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { changeDiffModel, diffStats, pruneDiffCache, type DiffFile } from '../../lib/diff';
import { compactPath } from '../../lib/format';
import { permissionLabel } from '../../lib/permissions';
import { restoreTurn, rollbackChange, rollbackHunk, selectChange } from '../../state/remote';
import { useChat } from '../../state/chatCore';
import { data, useData } from '../../state/data';
import { guarded } from '../../state/overlay';
import { setPanel } from '../../state/panels';
import { useUi } from '../../state/ui';
import { useView } from '../../state/view';
import {
  collapseFocus, editFile, loadFiles, openFile, openInEditor, previewFile, saveFile, selectInspector, showAllFiles, toggleOverview, useWorkspace, type Focus,
} from '../../state/workspace';
import { DiffView } from '../chat/DiffView';
import { GitCommit } from './GitCommit';
import { GitHubPr } from './GitHubPr';
import { MissingFolder, useFolderMissing } from './MissingFolder';
import { Markdown } from '../chat/Markdown';
import { PlanList } from '../chat/Plan';
import { PanelSetup, cardShow, cardVisible } from './PanelSetup';
import { PlanTimeline } from './PlanTimeline';
import { BackgroundAgents } from './BackgroundAgents';
import { currentReasoningMode } from '../../state/codingSession';
import { useBrowser } from '../../state/browser';
import { BrowserView } from './BrowserCard';
import { ContextBreakdown, contextUsage, useContextBreakdown } from './ContextCard';
import { ProjectMapView } from './ProjectMap';
import { useProjectMap } from '../../state/projectMap';
import { RemoteAccess } from './RemoteAccess';
import { sharedOnPhone, useRemote } from '../../state/remoteControl';
import { QualityView } from './QualityCard';
import { latestByGate, useQuality } from '../../state/quality';
import { useCardOrder, type CardName } from './cardOrder';
import { usePanelFold } from './panelFold';

function Card({ id, name, icon: Icon, title, meta, focus, open: wanted, dragging = false, children }: {
  id: string; name: string; icon: LucideIcon; title: string; meta?: ReactNode; focus: boolean; open: boolean; dragging?: boolean; children: ReactNode;
}) {
  // раскрытый блок занимает высоту панели: «Среда» и «Контекст» на это время сворачиваются до заголовков, но не пропадают
  const yielded = useWorkspace((s) => !focus && Boolean(s.focus));
  const open = wanted && !yielded;
  const onHead = () => {
    if (yielded) {
      collapseFocus();
      if (!wanted) toggleOverview(name as 'environment' | 'context');
    } else if (focus) {
      if (open) collapseFocus();
      else void guarded(() => selectInspector(name as Focus))();
    } else toggleOverview(name as 'environment' | 'context');
  };
  return (
    <section className={`inspector-card ${focus ? 'focus-card' : 'overview-card'}${open ? ' open' : ''}${dragging ? ' dragging' : ''}`} id={id} data-card={name} data-glass={`card-${name}`}>
      <button className="card-head" type="button" aria-expanded={open} aria-controls={`${id}-body`} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title="Перетащите, чтобы переставить блок" onClick={onHead}>
        <Icon aria-hidden="true" />
        <span>{title}</span>
        {meta !== undefined && <small className="card-meta">{meta}</small>}
        <ChevronDown className="card-chevron" aria-hidden="true" />
      </button>
      <div className="card-body" id={`${id}-body`} inert={!open}>
        <div className="card-inner" data-overlay-scroll={focus ? "" : undefined}>{children}</div>
      </div>
    </section>
  );
}

function Environment() {
  const project = useView((s) => s.project);
  const chatModel = useView((s) => s.chat?.model);
  const models = useData((s) => s.models);
  const settings = useData((s) => s.settings);
  const model = models.find((item) => item.tag === (chatModel || settings.selected_model));
  return (
    <dl className="environment-list">
      {project?.path && (<><dt>Папка</dt><dd className="path-value" title={project.path}>{compactPath(project.path)}</dd></>)}
      <dt>Проект</dt><dd>{project?.name || 'Не выбран'}</dd>
      <dt>Модель</dt><dd>{model?.name || chatModel || 'Не выбрана'}</dd>
      <dt>Подтверждения</dt><dd>{permissionLabel(settings.permission_profile)}</dd>
    </dl>
  );
}

function Changes() {
  const changes = useChat((s) => s.changes);
  const selection = useChat((s) => s.changeSelection);
  const entries = useMemo(() => {
    pruneDiffCache(new Set(changes.map((change) => change.id)));
    return changes.flatMap((change) => {
      const files: DiffFile[] = [...changeDiffModel(change)];
      if (!files.length) files.push({ path: change.description, hunks: [], added: 0, removed: 0 });
      return files.map((file) => ({ change, file, key: `${change.id}:${file.path}`, fileCount: files.length }));
    });
  }, [changes]);
  const totals = useMemo(() => diffStats(entries.map((entry) => entry.file)), [entries]);
  const [opened, setOpened] = useState<Set<string>>(() => new Set(selection ? [selection] : []));
  const toggle = (key: string) => setOpened((value) => {
    const next = new Set(value);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  if (!entries.length) return <section id="turn"><div id="change-summary" className="change-summary">Изменений пока нет</div><GitCommit /><GitHubPr /></section>;
  const current = entries.find((entry) => entry.key === selection) ?? (entries[0] as (typeof entries)[number]);
  const rolled = current.change.status === 'rolled_back';
  const turnId = current.change.turn_id ?? null;
  const turnSets = turnId == null ? 0 : changes.filter((change) => change.turn_id === turnId && change.status !== 'rolled_back').length;
  // редактор открывается на первой изменённой строке; удалённый файл открыть нельзя
  const firstLine = current.file.hunks.flatMap((hunk) => hunk.rows).find((row) => row.kind === 'added')?.fresh ?? null;
  const editable = current.file.hunks.length > 0 && current.file.newPath !== '/dev/null';
  return (
    <section id="turn">
      <div id="change-summary" className="change-summary">
        <span>Изменения чата</span><span className="positive">+{totals.add}</span><span className="danger">−{totals.remove}</span>
      </div>
      <div id="change-files" className="change-list">
        {entries.map((entry) => {
          const open = opened.has(entry.key);
          const slash = entry.file.path.lastIndexOf('/');
          const name = slash >= 0 ? entry.file.path.slice(slash + 1) : entry.file.path;
          const folder = slash >= 0 ? entry.file.path.slice(0, slash) : '';
          return (
            <div key={entry.key} className={`change-item${open ? ' open' : ''}${entry.key === current.key ? ' active' : ''}`}>
              <button
                type="button"
                className="change-file"
                title={entry.file.path}
                aria-expanded={open}
                onClick={() => { selectChange(entry.key); toggle(entry.key); }}
              >
                <ChevronRight className="change-chevron" size={13} aria-hidden="true" />
                <FileCode2 size={15} aria-hidden="true" />
                <span className="change-name">{name}</span>
                {folder && <span className="change-folder">{folder}</span>}
                <small className="positive">+{entry.file.added}</small>
                <small className="danger">−{entry.file.removed}</small>
              </button>
              {open && <DiffView files={[entry.file]} id={entry.key} bare onRevert={entry.change.status === 'rolled_back' ? undefined : guarded((file: DiffFile, hunk: string) => rollbackHunk(entry.change.id, file.path, hunk))} />}
            </div>
          );
        })}
      </div>
      <div className="actions">
        <button
          id="rollback"
          type="button"
          className="secondary"
          disabled={rolled}
          title={current.fileCount > 1 ? `Откатить весь набор (файлов: ${current.fileCount})` : 'Откатить изменение файла'}
          onClick={guarded(() => rollbackChange(current.change.id, current.fileCount))}
        >
          <Undo2 aria-hidden="true" /><span>Откатить изменения</span>
        </button>
        {turnId != null && turnSets > 1 && (
          <button
            type="button"
            className="secondary"
            title={`Вернуть все файлы хода к состоянию до него (наборов изменений: ${turnSets})`}
            onClick={guarded(() => restoreTurn(turnId))}
          >
            <History aria-hidden="true" /><span>Откатить весь ход</span>
          </button>
        )}
        {editable && !rolled && (
          <button type="button" className="secondary" title={`Открыть ${current.file.path} в редакторе`} onClick={guarded(() => openInEditor(current.file.path, firstLine))}>
            <ExternalLink aria-hidden="true" /><span>В редакторе</span>
          </button>
        )}
      </div>
      <GitCommit />
      <GitHubPr />
    </section>
  );
}

function FilesCard() {
  const project = useView((s) => s.project);
  const missing = useFolderMissing(project);
  const tree = useWorkspace((s) => s.tree);
  const editor = useWorkspace((s) => s.editor);
  const folder = useWorkspace((s) => s.folder);
  const files = folder ? tree.files.filter((path) => path.startsWith(`${folder}/`)) : tree.files;
  const body = !project ? (
    <div className="empty-list"><FolderGit2 size={24} aria-hidden="true" /><h3>Проект не выбран</h3></div>
  ) : missing ? (
    <MissingFolder project={project} />
  ) : tree.state === 'loading' ? (
    <div className="skeleton file-skeleton" />
  ) : tree.state === 'failed' ? (
    <div className="empty-list">
      <FolderGit2 size={24} aria-hidden="true" /><h3>Не удалось загрузить файлы</h3><p>{tree.error}</p>
      <button type="button" className="secondary" onClick={guarded(loadFiles)}><span>Повторить</span></button>
    </div>
  ) : tree.state === 'ready' && !files.length ? (
    <div className="empty-list"><FolderGit2 size={24} aria-hidden="true" /><h3>Папка пуста</h3></div>
  ) : (
    files.map((path) => (
      <button key={path} type="button" className="file-row" title={path} onClick={guarded(() => openFile(path))}>
        <FileCode2 size={15} aria-hidden="true" /><span>{folder ? path.slice(folder.length + 1) : path}</span>
      </button>
    ))
  );
  return (
    <>
      {folder && project && (
        <div className="file-folder">
          <Folder size={14} aria-hidden="true" /><span title={folder}>{folder}</span>
          <button type="button" className="icon-button" title="Показать все файлы" aria-label="Показать все файлы" onClick={showAllFiles}><X aria-hidden="true" /></button>
        </div>
      )}
      <nav id="file-tree" className="file-tree" aria-label={folder ? `Файлы папки ${folder}` : 'Файлы проекта'}>{body}</nav>
      {editor && (
        <div id="editor-view" className="editor-view" aria-label="Содержимое файла">
          <div className="editor-header">
            <span>{editor.path}</span>
            {/\.(md|markdown|mdown|mkd)$/i.test(editor.path) && (
              <div className="editor-modes" role="group" aria-label="Вид Markdown">
                <button type="button" className="icon-button" title="Код" aria-label="Код" aria-pressed={!editor.preview} onClick={() => previewFile(false)}><Code2 aria-hidden="true" /></button>
                <button type="button" className="icon-button" title="Предпросмотр" aria-label="Предпросмотр" aria-pressed={editor.preview} onClick={() => previewFile(true)}><Eye aria-hidden="true" /></button>
              </div>
            )}
            <button type="button" className="icon-button" title="Открыть в редакторе" aria-label="Открыть в редакторе" onClick={guarded(() => openInEditor(editor.path))}><ExternalLink aria-hidden="true" /></button>
            <button type="button" className="icon-button" title="Сохранить файл" aria-label="Сохранить файл" disabled={editor.readOnly || editor.saving} onClick={guarded(saveFile)}><Save aria-hidden="true" /></button>
          </div>
          <textarea className="file-editor" spellCheck={false} aria-label="Содержимое файла" value={editor.content} readOnly={editor.readOnly} hidden={editor.preview} onChange={(event) => editFile(event.target.value)} />
          {editor.preview && <div className="file-preview message-body" tabIndex={0} aria-label="Предпросмотр Markdown"><Markdown text={editor.content} className="" /></div>}
        </div>
      )}
    </>
  );
}

const CARDS: Record<CardName, { title: string; icon: LucideIcon }> = {
  environment: { title: 'Среда', icon: FolderGit2 },
  context: { title: 'Контекст', icon: Gauge },
  diff: { title: 'Изменения', icon: GitCompare },
  files: { title: 'Файлы', icon: Files },
  map: { title: 'Карта проекта', icon: Network },
  quality: { title: 'Качество', icon: ShieldCheck },
  browser: { title: 'Браузер', icon: Globe },
  plan: { title: 'План', icon: ListChecks },
};

/** За сколько пикселей до «Настроить панель» она показывается: кнопка стоит сразу под последним блоком. */
const SETUP_ZONE = 90;

export function Inspector() {
  const focus = useWorkspace((s) => s.focus);
  const overview = useWorkspace((s) => s.overview);
  const tree = useWorkspace((s) => s.tree);
  const rightOpen = useUi((s) => s.rightOpen);
  const project = useView((s) => s.project);
  const plan = useChat((s) => s.plan);
  const latestUser = useChat((s) => s.messages.findLast((message) => message.role === 'user')?.id ?? (s.running ? 'running' : null));
  const chatId = useView((s) => typeof s.chat?.id === 'number' ? s.chat.id : null);
  const changes = useChat((s) => s.changes);
  const context = useContextBreakdown(rightOpen, overview.context);
  const contextPercent = contextUsage(context.value)?.percent;
  const browserCount = useBrowser((state) => state.sessions.length);
  const mapFiles = useProjectMap((state) => state.tree?.totals.files);
  const gateRuns = useQuality((state) => state.runs);
  const failedGates = useMemo(() => latestByGate(gateRuns).filter((run) => run.status === 'failed' || run.status === 'error').length, [gateRuns]);
  const steps = plan?.tracking_steps ?? plan?.steps ?? [];
  const done = steps.filter((step) => step.status === 'completed').length;
  const stats = useMemo(() => diffStats(changes.flatMap((change) => changeDiffModel(change))), [changes]);
  const count = useMemo(() => changes.flatMap((change) => changeDiffModel(change)).length || changes.length, [changes]);
  const shown = useData((s) => s.settings.inspector_cards);
  const editing = useWorkspace((s) => Boolean(s.editor || s.folder));
  const onPhone = useRemote((s) => s.status);
  // карта полезна, когда по ней ходит агент: событие остаётся в ленте чата
  const mapped = useChat((s) => s.messages.some((message) => message.metadata?.events?.some((item) => String(item.data?.name ?? '').startsWith('project.map'))));
  const used: Record<CardName, boolean> = {
    environment: chatId != null && sharedOnPhone(onPhone, chatId),
    context: (contextPercent ?? 0) >= 50,
    diff: changes.length > 0,
    files: editing,
    map: mapped,
    quality: failedGates > 0,
    browser: browserCount > 0,
    plan: steps.length > 0 || Boolean(plan?.document),
  };
  const visible = (name: CardName) => cardVisible(cardShow(shown, name), used[name], focus === name);
  const reorder = useCardOrder((name) => !visible(name));
  const listed = reorder.order.filter(visible);
  const { setup, toggle: setSetup } = usePanelFold(reorder.box);
  // кнопка настройки нужна редко: она видна, только пока курсор у последнего блока или ниже
  const [nearEnd, setNearEnd] = useState(false);

  // у другого проекта свой набор файлов
  useEffect(() => {
    if (focus === 'files' && rightOpen && tree.state !== 'loading' && tree.projectId !== (project?.id ?? null)) void loadFiles();
  }, [focus, rightOpen, project?.id, tree.projectId, tree.state]);
  void currentReasoningMode;
  void data;

  const cards: Record<CardName, ReactNode> = {
    environment: (
      <Card key="environment" dragging={reorder.dragging === 'environment'} id="card-environment" name="environment" {...CARDS.environment} focus={false} open={overview.environment}>
        <Environment />
        <RemoteAccess />
      </Card>
    ),
    context: (
      <Card key="context" dragging={reorder.dragging === 'context'} id="card-context" name="context" {...CARDS.context} meta={contextPercent == null ? '—' : `${contextPercent}%`} focus={false} open={overview.context}>
        <ContextBreakdown state={context} />
      </Card>
    ),
    diff: (
      <Card
        key="diff"
        dragging={reorder.dragging === 'diff'}
        id="inspector-diff"
        name="diff"
        {...CARDS.diff}
        meta={changes.length ? (<>{count} · <span className="positive">+{stats.add}</span> <span className="danger">−{stats.remove}</span></>) : ''}
        focus
        open={focus === 'diff'}
      >
        <Changes />
      </Card>
    ),
    files: (
      <Card key="files" dragging={reorder.dragging === 'files'} id="inspector-files" name="files" {...CARDS.files} focus open={focus === 'files'}>
        <FilesCard />
      </Card>
    ),
    map: (
      <Card key="map" dragging={reorder.dragging === 'map'} id="inspector-map" name="map" {...CARDS.map} meta={mapFiles ? String(mapFiles) : ''} focus open={focus === 'map'}>
        <ProjectMapView active={focus === 'map' && rightOpen} />
      </Card>
    ),
    quality: (
      <Card key="quality" dragging={reorder.dragging === 'quality'} id="inspector-quality" name="quality" {...CARDS.quality} meta={failedGates ? <span className="danger">{failedGates}</span> : ''} focus open={focus === 'quality'}>
        <QualityView active={focus === 'quality' && rightOpen} />
      </Card>
    ),
    browser: (
      <Card key="browser" dragging={reorder.dragging === 'browser'} id="inspector-browser" name="browser" {...CARDS.browser} meta={browserCount ? String(browserCount) : ''} focus open={focus === 'browser'}>
        <BrowserView active={focus === 'browser' && rightOpen} />
      </Card>
    ),
    plan: (
      <Card key="plan" dragging={reorder.dragging === 'plan'} id="card-plan" name="plan" {...CARDS.plan} meta={steps.length ? `${done}/${steps.length}` : ''} focus open={focus === 'plan'}>
        <section id="task-plan" className="task-plan">
          {plan?.document ? <div className="plan-document-body message-body"><Markdown text={plan.document} className="" highlight={false} /></div> : null}
          {steps.length ? <PlanList steps={steps} status={plan?.tracking_status} /> : null}
          {!plan?.document && !steps.length && <p className="plan-empty">Плана пока нет</p>}
          {focus === 'plan' && rightOpen && chatId != null && <BackgroundAgents key={chatId} chatId={chatId} />}
          <PlanTimeline key={chatId} chatId={focus === 'plan' && rightOpen ? chatId : null} latestUser={latestUser} />
        </section>
      </Card>
    ),
  };

  return (
    <>
      <div className="inspector-heading">
        <h2>Рабочая область</h2>
        <button id="close-inspector" className="icon-button" type="button" title="Закрыть инспектор" aria-label="Закрыть инспектор" onClick={() => setPanel('right', false)}><X aria-hidden="true" /></button>
      </div>
      <div
        id="inspector-content"
        ref={reorder.box}
        className={`inspector-cards${reorder.dragging ? ' reordering' : ''}`}
        data-focus={focus}
        {...reorder.handlers}
        onPointerMove={(event) => {
          reorder.handlers.onPointerMove(event);
          const button = event.currentTarget.querySelector('.panel-setup-open');
          setNearEnd(Boolean(button && event.clientY > button.getBoundingClientRect().top - SETUP_ZONE));
        }}
        onPointerLeave={() => setNearEnd(false)}
      >
        {!focus && !setup && rightOpen && chatId != null && project && <TurnResult key={chatId} chatId={chatId} />}
        {setup ? <PanelSetup order={reorder.order} titles={CARDS} onDone={() => setSetup(false)} /> : listed.map((name) => cards[name])}
        {!setup && !listed.length && <p className="panel-empty">Блоки появятся здесь, когда понадобятся</p>}
        {!setup && !focus && (
          <button type="button" className="panel-setup-open" data-near={nearEnd || undefined} onClick={() => setSetup(true)}><SlidersHorizontal aria-hidden="true" /><span>Настроить панель</span></button>
        )}
      </div>
    </>
  );
}
