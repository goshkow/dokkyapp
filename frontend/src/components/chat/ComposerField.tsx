import { ArrowUp, ListPlus, Maximize2, Mic, Plus, Search, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { announceComposerFocus } from '../../lib/bridge';
import { isMirror } from '../../lib/mirror';
import { reducedMotion } from '../../lib/motion';
import { mod } from '../../lib/platform';
import { useChat } from '../../state/chatCore';
import { useData } from '../../state/data';
import { fieldActions, uploadFromField, useField, useFieldHost, voiceMeter } from '../../state/field';
import { pressOutsideSurface, surface, useSurface } from '../../state/surface';
import { useUi } from '../../state/ui';
import { StopGlyph } from '../ui/DokkyIcons';
import { CodeLive, LiveButton } from './CodeLive';
import { warmVoice } from '../../state/voice';
import { DictationLine } from './DictationLine';
import { VoiceWave } from './VoiceWave';
import { appendPastedText, pastedTextFile } from '../../lib/pastedText';
import { promptHistory, rememberPrompt, stepHistory, type PromptScope } from '../../lib/promptHistory';
import { CHAT_LIMIT, CODE_LIMIT, lengthState } from '../../lib/messageLimit';
import { findToken } from '../../lib/suggestToken';
import { suggestActions } from '../../state/suggest';
import { notify } from '../../state/overlay';

const levelFromMeter = () => voiceMeter.get().levels[0] ?? 0;

const draftLength = (busy: boolean, text: string, development: boolean) => (busy ? null : lengthState(text.trim().length, development ? CODE_LIMIT : CHAT_LIMIT));

/** Класс обёртки: на нём держатся стили записи и распознавания (#composer.recording и т. д.). */
export function fieldClasses(expanded: boolean, dragging: boolean, recording: boolean, transcribing: boolean): string {
  return `${expanded ? 'expanded' : ''}${dragging ? ' file-drop' : ''}${recording ? ' recording' : ''}${transcribing ? ' transcribing' : ''}`;
}

/**
 * Само поле ввода. В главном виде стоит внутри обычного блока #composer; на macOS со стеклом живёт в отдельном виде
 * поверх ленты (роль composer), чтобы нативное стекло под ним размывало ленту, а не пустой фон. Состояние ввода приходит
 * через fieldMirror, действия выполняет главный вид (state/field.ts).
 */
export function ComposerField({ attach, menuOpen, onExpanded }: { attach?: RefObject<HTMLButtonElement | null>; menuOpen?: boolean; onExpanded?: (expanded: boolean) => void }) {
  const scope = useUi((s) => s.scope);
  // поле стоит на месте поля страницы сайта (режим чата со стеклом): отправку, остановку и вложения ведёт страница
  const site = useSurface((s) => s.field);
  const siteBusy = useSurface((s) => s.siteField?.busy ?? false);
  const siteReady = useSurface((s) => s.siteField?.ready ?? false);
  const siteClosed = useSurface((s) => Boolean(s.siteField?.disabled && !s.siteField.busy));
  const sitePlaceholder = useSurface((s) => s.siteField?.placeholder ?? '');
  const siteSearch = useSurface((s) => s.siteField?.search ?? false);
  const siteFiles = useSurface((s) => s.siteField?.files ?? true);
  const development = !site && scope === 'development';
  const search = !site && scope === 'search';
  const settings = useData((s) => s.settings);
  const baseSize = useUi((s) => s.baseSize);
  const uiFont = useUi((s) => s.uiFont);
  const running = useChat((s) => s.running);
  const stopping = useChat((s) => s.stopping);
  const cleared = useField((s) => s.cleared);
  const mirrored = useField((s) => s.text);
  const hasFiles = useField((s) => s.hasFiles);
  const [live, setLive] = useState<(() => boolean) | null>(null);
  const preview = useField((s) => s.voicePreview);
  const recording = useField((s) => s.recording);
  const transcribing = useField((s) => s.transcribing);
  const focus = useField((s) => s.focus);
  const menu = useFieldHost((s) => s.menu);
  const suggestShown = useFieldHost((s) => s.suggest !== null);
  const suggesting = useFieldHost((s) => s.suggest !== null && s.suggestCount > 0);
  const suggestClosed = useFieldHost((s) => s.suggest === null);
  const place = useFieldHost((s) => s.place);
  const placeAt = useFieldHost((s) => s.placeAt);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [text, setLocal] = useState(mirrored);
  const [tall, setTall] = useState(false);
  const [multiline, setMultiline] = useState(false);
  // свои правки уходят главному виду асинхронно: эхо собственного ввода не должно перезаписывать поле и сбивать курсор
  const inflight = useRef<string[]>([]);
  const [narrow, setNarrow] = useState(false);

  const lastClear = useRef(cleared);
  useLayoutEffect(() => {
    if (lastClear.current !== cleared) {
      lastClear.current = cleared;
      inflight.current = [];
      setLocal(mirrored);
      return;
    }
    const echo = inflight.current.lastIndexOf(mirrored);
    if (echo >= 0) { inflight.current.splice(0, echo + 1); return; }
    inflight.current = [];
    setLocal(mirrored);
  }, [mirrored, cleared]);

  // высота поля растёт вместе с текстом, но не больше 180 px; главный вид получает нужную высоту подложки
  const measuredWidth = useRef(-1);
  const lastReport = useRef<{ height: number; expanded: boolean } | null>(null);
  const measure = useCallback(() => {
    const node = prompt.current;
    if (!node) return;
    const field = node.parentElement!;
    const style = getComputedStyle(node);
    const single = parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    // сброс нужен только для сжатия выросшего поля. на одной строке он удваивает число раскладок
    if (parseFloat(node.style.height) > single + 1) node.style.height = 'auto';
    const natural = node.value ? Math.max(single, node.scrollHeight) : single;
    const height = Math.min(180, natural);
    const expanded = !recording && natural > single + 1;
    // Читаем размеры до записи высоты, чтобы не вызывать ещё одну раскладку.
    measuredWidth.current = node.getBoundingClientRect().width;
    const narrow = node.clientWidth > 0 && node.clientWidth < 27 * parseFloat(style.fontSize);
    const surface = getComputedStyle(field);
    const insets = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']
      .reduce((sum, key) => sum + (parseFloat(surface[key as keyof CSSStyleDeclaration] as string) || 0), 0);
    const controls = [...field.children].filter((child) => child !== node)
      .map((child) => child.getBoundingClientRect().height);
    const outerHeight = Math.ceil(Math.max(54, Math.max(recording ? 0 : height, ...controls) + insets));
    node.style.height = `${height}px`;
    if (!node.value) { node.scrollTop = 0; node.scrollLeft = 0; }
    setMultiline(expanded);
    setTall(!recording && natural > 100);
    setNarrow(narrow);
    onExpanded?.(expanded);
    if (lastReport.current?.height !== outerHeight || lastReport.current.expanded !== expanded) {
      lastReport.current = { height: outerHeight, expanded };
      void fieldActions.report(outerHeight, expanded);
    }
  }, [recording, onExpanded]);

  useLayoutEffect(measure, [measure, text, scope, baseSize, uiFont, multiline]);
  useLayoutEffect(() => {
    const node = prompt.current;
    if (!node) return;
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    // переносы меняются и без ввода: при ресайзе окна, плитки, панелей и загрузке шрифта
    const resize = new ResizeObserver(() => {
      const next = node.getBoundingClientRect().width;
      if (Math.abs(next - measuredWidth.current) > 0.5) schedule();
    });
    resize.observe(node);
    window.addEventListener('resize', schedule);
    document.fonts?.addEventListener('loadingdone', schedule);
    return () => { resize.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', schedule); document.fonts?.removeEventListener('loadingdone', schedule); };
  }, [measure]);

  useEffect(() => {
    if (!focus) return;
    prompt.current?.focus({ preventScroll: true });
    if (isMirror) announceComposerFocus();
  }, [focus]);

  // смена режима на новом экране сайта: своё поле страницы невидимо, вспыхивает поле приложения
  const flash = useSurface((state) => state.siteField?.flash ?? 0);
  const flashed = useRef(flash);
  useEffect(() => {
    if (flash === flashed.current) return;
    flashed.current = flash;
    if (flash === 0 || reducedMotion()) return;
    document.getElementById('composer')?.querySelector('.composer-field')?.animate(
      [{ boxShadow: 'inset 0 0 0 1.5px color-mix(in srgb, var(--accent) 60%, transparent)' }, { boxShadow: 'inset 0 0 0 1.5px transparent' }],
      { duration: 560, easing: 'ease-out' },
    );
  }, [flash]);

  // в виде поля файлы тоже можно бросить сверху; в главном виде этим занят Composer
  useEffect(() => {
    if (!isMirror) return undefined;
    const over = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); };
    const drop = (event: DragEvent) => {
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault();
      void uploadFromField([...event.dataTransfer.files], !development);
    };
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => { document.removeEventListener('dragover', over); document.removeEventListener('drop', drop); };
  }, [development]);

  const length = draftLength(recording || transcribing, text, development);
  const ready = !(site && siteClosed) && Boolean(text.trim() || hasFiles || (site && siteReady));
  const queueable = development && running && ready;
  const showStop = (development && running) || (site && siteBusy);
  // с набранным текстом кнопка остановки становится отправкой, остановить работу можно по Esc
  const steering = queueable && !recording && !transcribing && !stopping;
  const stopShown = showStop && !steering;
  // как на сайте: пока отправлять нечего, кнопки нет и строка доходит до микрофона
  const sendShown = ready || stopShown || stopping || recording || transcribing;
  const enterSends = settings.enter_sends !== false;
  const placeholder = transcribing ? 'Распознаю речь…' : site ? (sitePlaceholder || 'Спросить Докки') : running ? 'Докки работает' : search ? 'Что найти в интернете?' : development ? (narrow ? 'Опишите задачу' : 'Опишите задачу для проекта') : 'Спросить Докки';
  const open = menuOpen ?? menu;
  const voiceBusy = recording || transcribing;
  const sendTitle = stopping ? 'Останавливаю…'
    : recording ? 'Распознать и отправить'
      : steering ? `Отправить сейчас${enterSends ? ' (Enter)' : ` (${mod()}Enter)`}`
        : stopShown ? (site ? 'Остановить генерацию (Esc)' : 'Остановить выполнение (Esc)') : 'Отправить';
  const cancelLabel = transcribing ? 'Отменить распознавание' : 'Отменить запись';

  const change = (value: string) => {
    setLocal(value);
    inflight.current.push(value);
    if (inflight.current.length > 64) inflight.current.shift();
    void fieldActions.setText(value);
  };
  // номер запроса истории, который сейчас в поле; любой ввод с клавиатуры выходит из истории
  const recall = useRef<number | null>(null);
  const historyScope: PromptScope = site ? 'chat' : search ? 'search' : 'development';
  // в историю идёт только то, что действительно уходит: пустое поле или закрытая страница сайта ничего не отправят
  const remember = () => { recall.current = null; if (ready) rememberPrompt(historyScope, prompt.current?.value ?? text); };

  // «/» и «@»: поле только сообщает набираемый токен, список и вставку ведёт главный вид (state/suggest.ts)
  const announced = useRef('');
  const dismissed = useRef('');
  const announce = (value: string, caret: number | null) => {
    const token = development && caret !== null ? findToken(value, caret) : null;
    const key = token ? `${token.kind}${token.start}` : '';
    // закрытое по Esc меню не открывается снова, пока человек не начнёт другой токен
    if (dismissed.current !== key) dismissed.current = '';
    const shown = token && !dismissed.current ? token : null;
    const signature = shown ? JSON.stringify(shown) : '';
    if (signature === announced.current) return;
    announced.current = signature;
    void suggestActions.set(shown);
  };
  useEffect(() => { if (suggestClosed) announced.current = ''; }, [suggestClosed]);
  // после вставки из списка курсор встаёт сразу за вставленным, а не в конец поля
  const placed = useRef(0);
  useEffect(() => {
    const field = prompt.current;
    if (!place || place === placed.current || !field) return;
    placed.current = place;
    const at = Math.min(placeAt, field.value.length);
    requestAnimationFrame(() => field.setSelectionRange(at, at));
  }, [place, placeAt, text]);

  return (
    <div
      className="composer-field"
      data-field="live"
      data-live-call={Boolean(live) || undefined}
      data-dictating={Boolean((recording || transcribing) && preview) || undefined}
      data-multiline={String(multiline)}
      // меню режимов сайта закрывается нажатием мимо него, а нажатие в поле приложения странице не видно
      onPointerDownCapture={() => { if (surface.get().siteField?.tabs?.items.some((tab) => tab.open)) void pressOutsideSurface(); }}
    >
      {live && development && <CodeLive current={live} close={() => setLive(null)} />}
      {voiceBusy && preview && <DictationLine text={[mirrored, preview].filter(Boolean).join(' ')} />}
      {site && siteSearch && !voiceBusy && <span className="composer-icon composer-search-mark" aria-hidden="true"><Search /></span>}
      <button
        id="attach"
        ref={attach}
        type="button"
        className="composer-icon"
        title={voiceBusy ? cancelLabel : 'Добавить'}
        aria-label={voiceBusy ? cancelLabel : 'Добавить'}
        aria-haspopup={voiceBusy || site ? undefined : 'menu'}
        aria-expanded={voiceBusy || site ? undefined : open}
        hidden={(search || (site && (siteSearch || !siteFiles))) && !voiceBusy}
        // у страницы сайта своё меню вложений нет смысла повторять: «+» сразу открывает выбор файлов этого вида
        onClick={() => void (voiceBusy ? fieldActions.cancelVoice() : site ? picker.current?.click() : fieldActions.menu(!menu))}
      >
        {voiceBusy ? <X aria-hidden="true" /> : <Plus aria-hidden="true" />}
      </button>
      {site && (
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-label="Выбрать файлы"
          onChange={(event) => { const picked = [...(event.target.files ?? [])]; event.target.value = ''; void uploadFromField(picked, true); }}
        />
      )}
      <textarea
        id="prompt"
        ref={prompt}
        rows={1}
        autoFocus
        placeholder={placeholder}
        aria-label="Сообщение Докки"
        data-auto-attach-paste={!search ? 'true' : undefined}
        value={text}
        disabled={transcribing}
        onChange={(event) => { recall.current = null; change(event.target.value); announce(event.target.value, event.target.selectionStart); }}
        onSelect={(event) => announce(event.currentTarget.value, event.currentTarget.selectionStart)}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          if (pasted.length) { event.preventDefault(); void uploadFromField(pasted, !development); return; }
          const source = event.clipboardData.getData('text/plain');
          const file = !search && pastedTextFile(source);
          if (file) {
            event.preventDefault();
            // превращение во вложение не удаляет уже набранный текст и его выделение
            void uploadFromField([file], !development, source).catch(() => {
              change(appendPastedText(prompt.current?.value ?? text, source));
              notify('Не удалось прикрепить вставку. Текст возвращён в поле', true);
            });
          }
        }}
        onKeyDown={(event) => {
          // открытый список подсказок забирает стрелки, Enter, Tab и Esc
          if (suggestShown && !event.nativeEvent.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey) {
            if (suggesting && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              return void suggestActions.move(event.key === 'ArrowDown' ? 1 : -1);
            }
            if (suggesting && ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab')) {
              event.preventDefault();
              if (!event.repeat) void suggestActions.pick();
              return;
            }
            if (event.key === 'Escape' && !event.shiftKey) {
              event.preventDefault();
              const token = findToken(event.currentTarget.value, event.currentTarget.selectionStart);
              dismissed.current = token ? `${token.kind}${token.start}` : '';
              announced.current = '';
              return void suggestActions.set(null);
            }
          }
          // как в Claude Code: Esc останавливает работу агента или запись; без них - прежний уход в меню (keyNav)
          if (event.key === 'Escape' && !menu && !event.nativeEvent.isComposing && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
            if (recording) {
              event.preventDefault();
              return void fieldActions.cancelVoice();
            }
            if (showStop) {
              event.preventDefault();
              // удержание Esc не шлёт остановку десятки раз; сама остановка в главном виде ничего не отправит
              if (!event.repeat && !stopping) void fieldActions.stop();
              return;
            }
          }
          // стрелка вверх в пустом поле - прошлые запросы, вниз - обратно; внутри многострочного текста стрелки двигают курсор
          if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing) {
            const field = event.currentTarget;
            const up = event.key === 'ArrowUp';
            const edge = up ? !field.value.slice(0, field.selectionStart).includes('\n') : !field.value.slice(field.selectionEnd).includes('\n');
            const step = edge && (field.value === '' || recall.current !== null) ? stepHistory(promptHistory(historyScope), recall.current, up ? -1 : 1) : null;
            if (step) {
              event.preventDefault();
              change(step.text);
              recall.current = step.index;
              requestAnimationFrame(() => field.setSelectionRange(step.text.length, step.text.length));
              return;
            }
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && (enterSends || event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            if (event.repeat) return;
            if (recording) return void fieldActions.stopVoice();
            remember();
            // пока агент работает: Enter сразу отправляет уточнение в чат, Ctrl/Cmd+Enter ставит в очередь
            if (queueable) {
              if (enterSends && (event.ctrlKey || event.metaKey)) return void fieldActions.queue();
              return void fieldActions.interrupt();
            }
            void fieldActions.send();
          }
        }}
      />
      {recording && <VoiceWave level={isMirror ? levelFromMeter : undefined} />}

      {length && <span className="composer-length" role="status" data-over={length.over || undefined} title={length.over ? 'Сократите текст или прикрепите его файлом' : 'Длина сообщения'}>{length.label}</span>}
      {tall && !site && (
        <button id="expand-composer" type="button" className="composer-icon expand-composer" title="Развернуть поле ввода" aria-label="Развернуть поле ввода" onClick={() => void fieldActions.expand()}>
          <Maximize2 aria-hidden="true" />
        </button>
      )}
      {development && !isMirror && !voiceBusy && !ready && !live && !stopping && (
        <LiveButton start={(current) => setLive(() => current)} />
      )}
      <button onMouseEnter={warmVoice} onFocus={warmVoice} id="voice" type="button" className={`composer-icon${recording ? ' recording' : ''}`} hidden={transcribing || Boolean(live)} title={recording ? 'Завершить запись и распознать' : 'Голосовой ввод'} aria-label={recording ? 'Завершить запись и распознать' : 'Голосовой ввод'} onClick={() => void fieldActions.toggleVoice()}>
        {recording ? <StopGlyph /> : <Mic aria-hidden="true" />}
      </button>
      <button id="queue-draft" type="button" className="composer-icon" title={enterSends ? `Добавить в очередь (${mod()}Enter)` : 'Добавить в очередь'} aria-label="Добавить в очередь" hidden={!steering} onClick={() => { remember(); void fieldActions.queue(); }}>
        <ListPlus aria-hidden="true" />
      </button>
      <button
        id="send"
        type="button"
        className={`composer-icon${ready ? ' ready' : ''}${stopShown ? ' is-running' : ''}`}
        data-icon={stopShown ? 'stop' : 'send'}
        data-shown={sendShown || undefined}
        inert={!sendShown}
        title={sendTitle}
        aria-label={sendTitle.replace(/ \(.+\)$/, '')}
        disabled={stopping || transcribing || (site && siteClosed && !recording)}
        onClick={() => {
          if (recording) return void fieldActions.stopVoice();
          if (steering) { remember(); return void fieldActions.interrupt(); }
          if (!stopShown) remember();
          void fieldActions.sendOrStop();
        }}
      >
        {stopShown && !recording ? <StopGlyph /> : <ArrowUp aria-hidden="true" />}
      </button>
    </div>
  );
}

/** Вид поля целиком: блок #composer без остального содержимого, на который опираются стили записи. */
export function TileComposer() {
  const mirror = useField((s) => s);
  const [expanded, setExpanded] = useState(false);
  const running = useChat((s) => s.running);
  useEffect(() => { document.body.classList.toggle('agent-working', running); }, [running]);
  return (
    <section id="composer" className={fieldClasses(expanded, mirror.dragging, mirror.recording, mirror.transcribing)}>
      <ComposerField onExpanded={setExpanded} />
    </section>
  );
}
